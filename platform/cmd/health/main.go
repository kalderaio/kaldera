// Command health locates faults by layer: physical, connectivity, acquisition, streams, data services, applications.
// Every POLL_INTERVAL it collects the platform's signals, applies the rules in internal/health, and serves the latest
// report.
//
//	GET /v1/health              {at, healthy, incidents:[...], incidents_by_layer, streams:[hops],
//	                             open:[{...incident, key, owner, opened_at, last_seen}]}
//	GET /v1/incidents/history   resolved incidents, newest first
//	GET /v1/streams             Kafka as a whole: topics with write rates, consumer groups with lag
//	GET /v1/storage             where data is kept: size, growth and capacity per store
//	GET /v1/health/versions     every service's build against the platform release
//	POST /v1/health/heartbeats  a worker's build {instance, release, commit, inputs, started_at}, every 30 s, as
//	                            service:<name> (health.heartbeats.report); for workers health has no address for
//
// Opened and resolved incidents are posted to the owning team's webhook (rules "owners", by layer), by the leader
// only when several replicas run (LEADER_LEASE, POD_NAME: internal/lease).
//
// The rules (gateway canaries, staleness, owners, Kafka lag limits, derived-product freshness) are settings
// documents in the service's database, changed through /v1/settings (health.settings.read, health.settings.update)
// and picked up by every replica within SETTINGS_INTERVAL:
//
//	GET  /v1/settings                    every scope's current document
//	GET  /v1/settings/{scope}/history    a scope's versions; POST .../rollback {to, version} writes one again
//	PUT  /v1/settings/{scope}            {version, doc, note}; a null doc removes the scope
//	GET  /v1/settings/export             every document as JSON; POST /v1/settings/import[?dry_run=true] reads one
//
//	health migrate up|status|check       apply or check the database migrations and exit
//
// Environment:
//
//	HEALTH_ADDR       default :8095
//	HEALTH_DATABASE_URL  the rules' database; without it they are kept in HEALTH_SETTINGS_FILE (development)
//	HEALTH_MIGRATE    auto (default) or check (production, with the migration Job)
//	HEALTH_SETTINGS_FILE  default .state/health/settings.json
//	HEALTH_SEED       default deploy/local/config/health.json: an export written on first start, when the database
//	                  holds no rules; afterwards the database's are used
//	SETTINGS_INTERVAL default 5s
//	HEALTH_SERVICES   name=url,... probed at /readyz
//	HEALTH_VERSION_SERVICES  name=url,... whose /version is read too; services on different platform releases for
//	                  longer than HEALTH_SKEW_GRACE (default 15m) are an incident
//	HEALTH_VERSION_SERVICES_FILE  name=url lines added to those, re-read every pass
//	HEALTH_INGEST_URL, HEALTH_ARCHIVE_URL   watermarks
//	HEALTH_FLEET_URL  gateway status (optional); HEALTH_GATEWAY_URLS id=url,... is the fallback on the office LAN
//	HEALTH_QC_URL, HEALTH_DATA_URL, HEALTH_REGISTRY_URL   optional: QC flags, segment completeness, topology
//	HEALTH_LIVE_URL   optional: the live service, whose always-on camera feeds without a picture are incidents
//	HEALTH_TOKEN      the service's own token (service:health), for the services it reads; it needs viewer on the
//	                  platform
//	INVENTORY_REGISTRY_URL, INVENTORY_REGISTRY_TOKEN   the registry's stream inventory (required)
//	TOKENS_FILE       default deploy/local/config/tokens.json, development only
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE   OpenFGA (internal/authz); the reports need health.platform.read
//	SIGNING_PUBLIC_KEYS_FILE  optional
//	POLL_INTERVAL     default 15s
//	KAFKA_BROKERS     optional; enables /v1/streams, refreshed every STREAMS_INTERVAL (default 15s); KAFKA_TLS_* as
//	                  in internal/kafkaconn. Kafka being down does not make this service unready: it reports it.
//	                  Consumer groups too far behind (rules "kafka_lag") become incidents in the streams layer.
//	HEALTH_BACKUP_JOBS  optional: the label selector of the backup CronJobs in POD_NAMESPACE; one that failed or has
//	                  not succeeded for its openkaldera.org/max-age is an incident
//	HEALTH_IAM_URL    optional: IAM's address; an audit trail that was changed outside IAM is an incident
//	STORAGE_INTERVAL  default 5m; CLICKHOUSE_* and STORAGE_POSTGRES_URL are optional (cmd/health/storage.go)
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/health"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/platform/internal/kafkastats"
	"github.com/openkaldera/kaldera/platform/internal/lease"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

func main() {
	server.SetupLogging("health")
	dsn := os.Getenv("HEALTH_DATABASE_URL")
	if len(os.Args) > 1 {
		if os.Args[1] != "migrate" || len(os.Args) != 3 || dsn == "" {
			fmt.Fprintln(os.Stderr, "usage: HEALTH_DATABASE_URL=... health migrate up|status|check")
			os.Exit(2)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
		code := health.Schema().Command(ctx, dsn, os.Args[2], os.Stdout)
		cancel()
		os.Exit(code)
	}
	wiring := wiringFromEnv()
	store, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)
	interval, err := time.ParseDuration(server.Addr("POLL_INTERVAL", "15s"))
	if err != nil || interval < time.Second {
		interval = 15 * time.Second
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	settings, beats := openSettings(ctx, dsn)
	col := &health.Collector{Wiring: wiring, Token: os.Getenv("HEALTH_TOKEN"), HTTP: &http.Client{Timeout: 5 * time.Second}, Heartbeats: beats}
	tracker := &health.Tracker{}
	skew := &health.Skew{Grace: skewGrace()}
	var lagRules atomic.Pointer[health.LagRules]
	apply := func(cur map[string]settingsdoc.Entry) {
		r := health.RulesFrom(cur)
		col.SetRules(r)
		tracker.SetOwners(r.Owners)
		lagRules.Store(&r.KafkaLag)
		slog.Info("health rules loaded", "apps", len(r.Apps), "version", settings.Stamp())
	}
	apply(settings.Current())
	go settings.Watch(ctx, settingsInterval(), func(cur map[string]settingsdoc.Entry) { apply(cur) })

	type response struct {
		health.Report
		Open []health.Tracked `json:"open"`
	}
	var mu sync.RWMutex
	var latest *response
	var versions *health.VersionsView
	must(inventory.FollowFromEnv(ctx, col.SetInventory))
	// Every replica evaluates and serves the same report; only the leader posts to the owners' webhooks.
	elector, err := lease.FromEnv()
	must(err)
	released := elector.Start(ctx)
	streams := startStreams(ctx)
	backups, err := health.BackupsFromEnv()
	must(err)
	trail := health.AuditTrailFromEnv(col)
	go func() {
		for {
			cctx, ccancel := context.WithTimeout(ctx, interval)
			snap := col.Collect(cctx, time.Now().UTC())
			ccancel()
			r := health.Evaluate(snap).With(skew.Incidents(snap.Now, snap.Versions))
			if streams != nil {
				r = r.With(health.LagIncidents(streams.View(), *lagRules.Load()))
			}
			bctx, bcancel := context.WithTimeout(ctx, interval)
			r = r.With(backups.Incidents(bctx, snap.Now)).With(trail.Incidents(bctx, snap.Now))
			bcancel()
			notes := tracker.Update(r)
			resp := &response{Report: r, Open: tracker.Open()}
			vs := health.Versions(snap.Now, snap.Builds, snap.Layers)
			mu.Lock()
			latest = resp
			versions = &vs
			mu.Unlock()
			if len(notes) > 0 && elector.Leader() {
				go tracker.Notify(ctx, notes)
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(interval):
			}
		}
	}()

	storage := startStorage(ctx, wiring, os.Getenv("HEALTH_TOKEN"))

	mux := routes(az, store, beats, wiring.Registered, views{
		storage: func() any { return storage.View() },
		streams: func() any {
			if streams == nil {
				return kafkastats.View{Brokers: []kafkastats.Broker{}, Topics: []kafkastats.TopicView{}, Groups: []kafkastats.GroupView{}}
			}
			return streams.View()
		},
		health: func() any {
			mu.RLock()
			defer mu.RUnlock()
			if latest == nil {
				return nil
			}
			return latest
		},
		history: func() any { return map[string]any{"incidents": tracker.History()} },
		versions: func() any {
			mu.RLock()
			defer mu.RUnlock()
			if versions == nil {
				return nil
			}
			return versions
		},
	})
	docs := &settingsdoc.Handlers{Store: settings, Kind: health.SettingsKind, Validate: health.ValidateSettings,
		Audit: settingsdoc.AuditLog("health", "settings")}
	docs.Mount(mux, "/v1/settings", "health.settings.read", "health.settings.update", func(w http.ResponseWriter, r *http.Request, perm string) (string, bool) {
		t, ok := az.Require(w, r, store, perm, resname.Platform)
		return t.Subject, ok
	})
	err = server.RunWith(server.Options{Name: "health", Addr: server.Addr("HEALTH_ADDR", ":8095"), Stop: ctx,
		Ready: []server.Check{{Name: "evaluated", Func: func(context.Context) error {
			mu.RLock()
			defer mu.RUnlock()
			if latest == nil {
				return context.DeadlineExceeded
			}
			return nil
		}}, {Name: "authz", Func: az.Ready}}}, mux)
	stop()
	<-released
	must(err)
}

// openSettings opens the rules' store, seeding it from HEALTH_SEED when it holds none, and the workers' heartbeats:
// in the database, else in memory.
func openSettings(ctx context.Context, dsn string) (*settingsdoc.Store, health.Heartbeats) {
	var b settingsdoc.Backend = &settingsdoc.File{Path: server.Addr("HEALTH_SETTINGS_FILE", ".state/health/settings.json")}
	var beats health.Heartbeats = &health.MemoryHeartbeats{}
	if dsn != "" {
		must(server.RefuseDevSecret("HEALTH_DATABASE_URL", dsn))
		octx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		pool, err := health.Schema().Open(octx, dsn, server.Addr("HEALTH_MIGRATE", "auto"))
		cancel()
		must(err)
		b = &settingsdoc.PG{Pool: pool, Table: health.SettingsTable}
		beats = &health.PGHeartbeats{Pool: pool}
	} else {
		must(os.MkdirAll(filepath.Dir(server.Addr("HEALTH_SETTINGS_FILE", ".state/health/settings.json")), 0o750))
	}
	s := settingsdoc.New(b)
	seed := server.Addr("HEALTH_SEED", "deploy/local/config/health.json")
	seeded, err := s.SeedFile(ctx, seed, health.SettingsKind, health.ValidateSettings)
	must(err)
	if seeded {
		slog.Info("health rules seeded", "file", seed, "scopes", len(s.Scopes()))
	}
	return s, beats
}

func settingsInterval() time.Duration {
	d, err := time.ParseDuration(server.Addr("SETTINGS_INTERVAL", "5s"))
	if err != nil || d < time.Second {
		return 5 * time.Second
	}
	return d
}

func skewGrace() time.Duration {
	d, err := time.ParseDuration(server.Addr("HEALTH_SKEW_GRACE", "15m"))
	if err != nil || d < 0 {
		return 15 * time.Minute
	}
	return d
}

// wiringFromEnv reads where the services are.
func wiringFromEnv() health.Wiring {
	return health.Wiring{
		Services:    pairs(os.Getenv("HEALTH_SERVICES")),
		IngestURL:   os.Getenv("HEALTH_INGEST_URL"),
		ArchiveURL:  os.Getenv("HEALTH_ARCHIVE_URL"),
		RegistryURL: os.Getenv("HEALTH_REGISTRY_URL"),
		FleetURL:    os.Getenv("HEALTH_FLEET_URL"),
		QCURL:       os.Getenv("HEALTH_QC_URL"),
		DataURL:     os.Getenv("HEALTH_DATA_URL"),
		LiveURL:     os.Getenv("HEALTH_LIVE_URL"),
		GatewayURLs: pairs(os.Getenv("HEALTH_GATEWAY_URLS")),
		Versions:    pairs(os.Getenv("HEALTH_VERSION_SERVICES")),
		// Services that announce themselves, one name=URL per line (the local demo writes it as it starts them).
		VersionsFile: os.Getenv("HEALTH_VERSION_SERVICES_FILE"),
		Registered:   registered(),
	}
}

// registered are the tenant services the app registry compiled into this binary declares, with their layer.
func registered() map[string]string {
	out := map[string]string{}
	for name, a := range authz.Apps.Services {
		layer := ""
		if a.Manifest != nil {
			layer = a.Manifest.Layer
		}
		out[name] = layer
	}
	return out
}

// pairs reads "a=x,b=y".
func pairs(s string) map[string]string {
	out := map[string]string{}
	for _, p := range strings.Split(s, ",") {
		if k, v, ok := strings.Cut(strings.TrimSpace(p), "="); ok && k != "" && v != "" {
			out[k] = v
		}
	}
	return out
}

// views serve the latest measurements; health is nil until the first evaluation finishes.
type views struct{ storage, streams, health, history, versions func() any }

// routes serves the reports, and takes the workers' heartbeats. The reports cover the whole platform, so each needs
// health.platform.read on it.
func routes(az *authz.Authorizer, store *auth.Store, beats health.Heartbeats, registered map[string]string, v views) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/health/heartbeats", func(w http.ResponseWriter, r *http.Request) {
		t, ok := az.Require(w, r, store, "health.heartbeats.report", resname.Platform)
		if !ok {
			return
		}
		name, svc := strings.CutPrefix(t.Principal, "service:")
		if _, known := registered[name]; !svc || !known {
			http.Error(w, "only a service the app registry declares reports a heartbeat", http.StatusForbidden)
			return
		}
		var body struct {
			Instance  string    `json:"instance"`
			Release   string    `json:"release"`
			Commit    string    `json:"commit"`
			Inputs    string    `json:"inputs"`
			StartedAt time.Time `json:"started_at"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&body); err != nil {
			http.Error(w, "bad heartbeat: "+err.Error(), http.StatusBadRequest)
			return
		}
		if body.Instance == "" || body.Release == "" || body.StartedAt.IsZero() || len(body.Instance) > 253 {
			http.Error(w, "instance, release and started_at are required", http.StatusBadRequest)
			return
		}
		h := health.Heartbeat{Service: name, Instance: body.Instance, Release: body.Release, Commit: body.Commit,
			Inputs: body.Inputs, StartedAt: body.StartedAt, HeardAt: time.Now().UTC()}
		if err := beats.Put(r.Context(), h); err != nil {
			slog.Warn("heartbeat not kept", "service", name, "err", err)
			http.Error(w, "heartbeat not kept", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	for path, view := range map[string]func() any{"/v1/storage": v.storage, "/v1/streams": v.streams, "/v1/health": v.health, "/v1/incidents/history": v.history, "/v1/health/versions": v.versions} {
		mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
			if _, ok := az.Require(w, r, store, "health.platform.read", resname.Platform); !ok {
				return
			}
			out := view()
			if out == nil {
				http.Error(w, "first evaluation not finished", http.StatusServiceUnavailable)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(out)
		})
	}
	return mux
}

func must(err error) {
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}
