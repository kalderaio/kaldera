// Command registry serves the core object model and its operational records: change log, attachments,
// datasets and manual readings. Access is decided by the authorization model; writes go into a hash-chained change
// log. The registry writes the containment relationships of what it holds (stations in volcanoes, places in
// stations, equipment in places) on every change, and rewrites them all at start.
//
// Environment:
//
//	REGISTRY_ADDR                       default :8082
//	REGISTRY_SEED                       default deploy/local/config/network.json (used on first start)
//	REGISTRY_INVENTORY_SEED             default deploy/local/config/inventory.json: the stream inventory written on
//	                                    first start, when the registry holds none; afterwards the registry's is used
//	REGISTRY_DATA_DIR                   default .state/registry (state file, blobs)
//	TOKENS_FILE                         default deploy/local/config/tokens.json, development only
//	SIGNING_PUBLIC_KEYS_FILE                    optional; verifies IAM-issued tokens
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE  OpenFGA (see internal/authz); required
//	REGISTRY_ALLOW_UNSANITISED_VIDEO    default false; video metadata is not removed yet
//	REGISTRY_DATABASE_URL               PostgreSQL; required in production. Without it: a file, one replica
//	REGISTRY_MIGRATE                    auto (default) or check, as for IAM
//	REGISTRY_BLOBS                      dir (default) or s3; s3 is required with KALDERA_ENV=production
//	S3_ENDPOINT, S3_BUCKET (default kaldera-registry), S3_ACCESS_KEY, S3_SECRET_KEY, S3_REGION, S3_TLS, S3_CA_FILE
//	REGISTRY_REGION                     this region's ID, e.g. id-obs1 (required to publish events)
//	REGISTRY_EVENTS_KAFKA               brokers: publish every change as a CloudEvent to resource.events.registry
//	REGISTRY_REPLICATE_KAFKA            brokers: follow mirrored <region>.resource.events.registry topics and serve
//	                                    read-only copies at /v1/regions (the national region)
//
// "registry migrate up|status|check" manages the PostgreSQL schema and exits (the Kubernetes migration Job).
package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/objectstore"
	"github.com/openkaldera/kaldera/platform/internal/registry"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

func main() {
	server.SetupLogging("registry")
	ctx := context.Background()
	dsn := os.Getenv("REGISTRY_DATABASE_URL")

	if len(os.Args) > 1 {
		if os.Args[1] != "migrate" || len(os.Args) != 3 || dsn == "" {
			fmt.Fprintln(os.Stderr, "usage: REGISTRY_DATABASE_URL=... registry migrate up|status|check")
			os.Exit(2)
		}
		must(server.RefuseDevSecret("REGISTRY_DATABASE_URL", dsn))
		mctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
		code := registry.MigrateCommand(mctx, dsn, os.Args[2], os.Stdout)
		cancel()
		os.Exit(code)
	}

	seed := env("REGISTRY_SEED", "deploy/local/config/network.json")
	dataDir := env("REGISTRY_DATA_DIR", ".state/registry")
	if server.Production() && (dsn == "" || env("REGISTRY_BLOBS", "dir") != "s3") {
		slog.Error("REGISTRY_DATABASE_URL and REGISTRY_BLOBS=s3 are required with KALDERA_ENV=production")
		os.Exit(2)
	}

	var backend registry.Backend = &registry.FileBackend{Path: filepath.Join(dataDir, "network.json")}
	var invBackend settingsdoc.Backend = &settingsdoc.File{Path: filepath.Join(dataDir, "inventory.json")}
	if dsn != "" {
		must(server.RefuseDevSecret("REGISTRY_DATABASE_URL", dsn))
		octx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		pg, err := registry.OpenPG(octx, dsn, env("REGISTRY_MIGRATE", "auto"))
		cancel()
		must(err)
		backend, invBackend = pg, pg.Inventory()
	} else {
		must(os.MkdirAll(dataDir, 0o750))
	}

	var blobs registry.Blobs = registry.DirBlobs{Dir: filepath.Join(dataDir, "blobs")}
	switch b := env("REGISTRY_BLOBS", "dir"); b {
	case "dir":
	case "s3":
		cfg, err := objectstore.ConfigFromEnv("kaldera-registry")
		must(err)
		bucket, err := objectstore.New(ctx, cfg)
		must(err)
		blobs = registry.S3Blobs{Bucket: bucket}
	default:
		slog.Error("REGISTRY_BLOBS must be dir or s3", "value", b)
		os.Exit(2)
	}

	store, err := registry.Open(ctx, seed, backend, blobs)
	must(err)
	defer store.Close()

	if brokers := os.Getenv("REGISTRY_EVENTS_KAFKA"); brokers != "" {
		region := os.Getenv("REGISTRY_REGION")
		if region == "" {
			slog.Error("REGISTRY_REGION is required to publish events")
			os.Exit(2)
		}
		sink, err := newKafkaSink(strings.Split(brokers, ","))
		must(err)
		pub := &registry.Publisher{Store: store, Sink: sink, Region: region}
		if pg, ok := backend.(*registry.PGBackend); ok {
			pub.Leader = pg.Leader // two replicas: one publishes
		}
		pctx, stopPub := context.WithCancel(ctx)
		defer stopPub()
		go pub.Run(pctx, slog.Warn)
		slog.Info("publishing registry events", "topic", EventsTopic, "region", region)
	}
	slog.Info("registry state", "database", dsn != "", "blobs", env("REGISTRY_BLOBS", "dir"))

	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)

	var replicas registry.ReplicaStore
	if brokers := os.Getenv("REGISTRY_REPLICATE_KAFKA"); brokers != "" {
		rp := &replicator{brokers: strings.Split(brokers, ",")}
		if pg, ok := backend.(*registry.PGBackend); ok {
			replicas, rp.leader = pg, pg.ReplicatorLeader
		} else {
			replicas = &registry.FileReplicas{Path: filepath.Join(dataDir, "replicas.json")}
		}
		rp.store = replicas
		rctx, stopRep := context.WithCancel(ctx)
		defer stopRep()
		go rp.run(rctx)
	}

	inv := registry.NewInventory(settingsdoc.New(invBackend))
	seedInventory(inv, env("REGISTRY_INVENTORY_SEED", "deploy/local/config/inventory.json"))

	api := &registry.API{
		Inventory:             inv,
		Replicas:              replicas,
		Store:                 store,
		Auth:                  authStore,
		Authz:                 az,
		AllowUnsanitisedVideo: env("REGISTRY_ALLOW_UNSANITISED_VIDEO", "") == "true",
	}
	store.OnCommit(api.SyncStructure)
	rctx, stopReconcile := context.WithCancel(ctx)
	defer stopReconcile()
	go api.ReconcileUntilDone(rctx)
	must(server.RunWith(server.Options{Name: "registry", Addr: server.Addr("REGISTRY_ADDR", ":8082"),
		Ready: []server.Check{{Name: "state", Func: store.Ping}, {Name: "authz", Func: az.Ready}}}, api.Handler()))
}

func seedInventory(inv *registry.Inventory, path string) {
	f, err := os.Open(path)
	if err != nil {
		if _, rerr := inv.Store.Refresh(context.Background()); rerr == nil && len(inv.Store.Scopes()) == 0 {
			slog.Warn("no stream inventory yet and no seed file; import one in the console", "file", path, "err", err)
		}
		return
	}
	defer f.Close()
	seeded, err := inv.Seed(f)
	must(err)
	if seeded {
		slog.Info("stream inventory seeded", "file", path, "networks", len(inv.Store.Scopes()))
	}
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func must(err error) {
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}
