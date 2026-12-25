// Command fleet keeps signed station agent builds and program bundles, assigns programs to stations, and rolls
// both out ring by ring through the device service. "fleet migrate up|status|check" manages the schema;
// "fleet release keygen|sign|upload" and "fleet program pack|sign|upload" are the offline release tooling (no
// server needed; the private key never goes to the platform).
//
//	FLEET_ADDR            default :8100
//	FLEET_DATABASE_URL    required in production; without it, FLEET_DATA_DIR/fleet.json
//	FLEET_MIGRATE         auto (default) or check
//	FLEET_DATA_DIR        default .state/fleet
//	FLEET_RELEASE_KEYS    required; file of trusted release public keys, one per line
//	FLEET_DEVICE_URL      default http://localhost:8084
//	FLEET_DEVICE_TOKEN    required; the fleet service's own token (service:fleet), which may read station status
//	                      and set desired states
//	FLEET_BLOB_BACKEND    dir (default; FLEET_BLOB_DIR, default FLEET_DATA_DIR/releases) or s3 (S3_*, bucket
//	                      default kaldera-releases); s3 is required in production
//	TOKENS_FILE, SIGNING_PUBLIC_KEYS_FILE, AUTH_REVOCATIONS_URL
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE
package main

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/fleet"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/shared/release"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "release" {
		os.Exit(releaseCommand(os.Args[2:], os.Stdout, os.Stderr))
	}
	if len(os.Args) > 1 && os.Args[1] == "program" {
		os.Exit(programCommand(os.Args[2:], os.Stdout, os.Stderr))
	}
	server.SetupLogging("fleet")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	dsn := os.Getenv("FLEET_DATABASE_URL")
	if len(os.Args) > 1 {
		if os.Args[1] != "migrate" || len(os.Args) != 3 || dsn == "" {
			fmt.Fprintln(os.Stderr, "usage: FLEET_DATABASE_URL=... fleet [migrate up|status|check]\n       fleet release keygen|sign|upload ...\n       fleet program pack|sign|upload ...")
			os.Exit(2)
		}
		must(server.RefuseDevSecret("FLEET_DATABASE_URL", dsn))
		os.Exit(fleet.MigrateCommand(ctx, dsn, os.Args[2], os.Stdout))
	}
	prod := server.Production()
	deviceToken := os.Getenv("FLEET_DEVICE_TOKEN")
	if deviceToken == "" {
		slog.Error("FLEET_DEVICE_TOKEN is required: the fleet service's token for the device service")
		os.Exit(2)
	}
	if prod && (dsn == "" || os.Getenv("FLEET_BLOB_BACKEND") != "s3") {
		slog.Error("FLEET_DATABASE_URL and FLEET_BLOB_BACKEND=s3 are required in production")
		os.Exit(2)
	}
	must(server.RefuseDevSecret("FLEET_DEVICE_TOKEN", deviceToken))
	must(server.RefuseDevSecret("FLEET_DATABASE_URL", dsn))
	keysFile := os.Getenv("FLEET_RELEASE_KEYS")
	if keysFile == "" {
		slog.Error("FLEET_RELEASE_KEYS is required: the trusted release public keys")
		os.Exit(2)
	}
	b, err := os.ReadFile(keysFile)
	must(err)
	keys, err := release.ParsePublicKeys(string(b))
	must(err)
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)

	dataDir := server.Addr("FLEET_DATA_DIR", ".state/fleet")
	var store fleet.Store
	ready := []server.Check{{Name: "authz", Func: az.Ready}}
	if dsn != "" {
		pg, err := fleet.OpenPG(ctx, dsn, os.Getenv("FLEET_MIGRATE"))
		must(err)
		defer pg.Close()
		store = pg
		ready = append(ready, server.Check{Name: "postgres", Func: pg.Ping})
	} else {
		store = &fleet.FileStore{Path: filepath.Join(dataDir, "fleet.json")}
		slog.Info("state in a file; run one replica only")
	}
	blobs, where, err := fleet.BlobsFromEnv(ctx, filepath.Join(dataDir, "releases"))
	must(err)
	slog.Info("builds stored", "in", where)

	svc := &fleet.Service{
		Store: store,
		Blobs: blobs,
		Auth:  authStore,
		Authz: az,
		Device: &fleet.DeviceClient{URL: server.Addr("FLEET_DEVICE_URL", "http://localhost:8084"), Token: deviceToken,
			HTTP: &http.Client{Timeout: 10 * time.Second}},
		Keys: keys,
	}
	go reconcile(ctx, svc.Reconcile)
	svc.EnableKick()
	go svc.Run(ctx, 15*time.Second)

	mux := http.NewServeMux()
	svc.Routes(mux)
	must(server.RunWith(server.Options{Name: "fleet", Addr: server.Addr("FLEET_ADDR", ":8100"), Ready: ready}, mux))
}

// reconcile retries until the relationships are written, so the service can start before OpenFGA does.
func reconcile(ctx context.Context, fn func(context.Context) error) {
	for {
		err := fn(ctx)
		if err == nil {
			slog.Info("fleet: relationships reconciled")
			return
		}
		slog.Warn("fleet: relationships not reconciled; retrying", "err", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(15 * time.Second):
		}
	}
}

func must(err error) {
	if err != nil {
		slog.Error("fleet", "err", err)
		os.Exit(1)
	}
}
