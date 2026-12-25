// Command live manages camera feeds in the MediaMTX relay and is its auth hook. "live migrate up|status|check".
//
//	LIVE_ADDR             default :8096
//	LIVE_DATABASE_URL     required in production; without it, LIVE_DATA_DIR/feeds.json
//	LIVE_MIGRATE          auto (default) or check
//	LIVE_DATA_DIR         default .state/live
//	LIVE_SECRET_KEY       base64, 32 bytes; seals camera passwords; required in production
//	LIVE_RELAY_API        default http://127.0.0.1:9997
//	LIVE_RELAY_USER, LIVE_RELAY_PASSWORD
//	LIVE_HOOK_KEY         required; the ?key= in the relay's authHTTPAddress
//	REGISTRY_URL          default http://localhost:8082
//	LIVE_RETENTION_FILE   the site's camera retention defaults (JSON); built-in defaults without it
//	LIVE_SERVICE_TOKEN_FILE  the service's own token (service:live), read on every use; without it no clips are
//	                      requested from stations
//	LIVE_DEVICE_URL       default http://localhost:8084; stations' recording buffers and their clip requests
//	LIVE_EVENTS_URL, LIVE_ALARMS_URL  catalogue events and alarms for the clip trigger rules; either may be empty
//	LIVE_CLIPS_EVERY      default 30s
//	CLICKHOUSE_URL, CLICKHOUSE_USER, CLICKHOUSE_PASSWORD and SEGMENTS_* (as for the data API)  turn on retention
//	LIVE_RETENTION_EVERY  default 1h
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
	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
	"github.com/openkaldera/kaldera/platform/internal/live"
	"github.com/openkaldera/kaldera/platform/internal/recordings"
	"github.com/openkaldera/kaldera/platform/internal/segments"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

func main() {
	server.SetupLogging("live")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	dsn := os.Getenv("LIVE_DATABASE_URL")
	if len(os.Args) > 1 {
		if os.Args[1] != "migrate" || len(os.Args) != 3 || dsn == "" {
			fmt.Fprintln(os.Stderr, "usage: LIVE_DATABASE_URL=... live [migrate up|status|check]")
			os.Exit(2)
		}
		os.Exit(live.MigrateCommand(ctx, dsn, os.Args[2], os.Stdout))
	}
	prod := server.Production()
	if prod && (dsn == "" || os.Getenv("LIVE_RELAY_PASSWORD") == "") {
		slog.Error("LIVE_DATABASE_URL and LIVE_RELAY_PASSWORD are required in production")
		os.Exit(2)
	}
	hookKey := os.Getenv("LIVE_HOOK_KEY")
	if hookKey == "" {
		slog.Error("LIVE_HOOK_KEY is required: the relay must prove it is the one asking")
		os.Exit(2)
	}
	for name, v := range map[string]string{"LIVE_HOOK_KEY": hookKey, "LIVE_RELAY_PASSWORD": os.Getenv("LIVE_RELAY_PASSWORD")} {
		must(server.RefuseDevSecret(name, v))
	}
	sealer, err := live.SealerFromEnv(prod)
	must(err)
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)

	var store live.Store
	var recStore recordings.Store
	ready := []server.Check{{Name: "authz", Func: az.Ready}}
	if dsn != "" {
		pg, err := live.OpenPG(ctx, dsn, os.Getenv("LIVE_MIGRATE"))
		must(err)
		store = pg
		recStore = recordings.PG{DB: pg.Pool()}
		ready = append(ready, server.Check{Name: "postgres", Func: pg.Ping})
	} else {
		store = &live.FileStore{Path: filepath.Join(server.Addr("LIVE_DATA_DIR", ".state/live"), "feeds.json")}
		recStore = recordings.NewMemory()
	}
	svc := &live.Service{
		Store:  store,
		Sealer: sealer,
		Relay: &live.Relay{API: server.Addr("LIVE_RELAY_API", "http://127.0.0.1:9997"), User: os.Getenv("LIVE_RELAY_USER"),
			Password: os.Getenv("LIVE_RELAY_PASSWORD"), HTTP: &http.Client{Timeout: 10 * time.Second}},
		Auth:    authStore,
		Authz:   az,
		Places:  &live.Places{Registry: server.Addr("REGISTRY_URL", "http://localhost:8082"), HTTP: &http.Client{Timeout: 10 * time.Second}},
		HookKey: hookKey,
	}
	go reconcile(ctx, svc.Reconcile)
	go svc.KeepSynced(ctx, time.Minute)
	go svc.KeepSampling(ctx, 10*time.Second)

	mux := http.NewServeMux()
	svc.Routes(mux)
	startRecordings(ctx, mux, recStore, authStore, az)
	must(server.RunWith(server.Options{Name: "live", Addr: server.Addr("LIVE_ADDR", ":8096"), Ready: ready}, mux))
}

func startRecordings(ctx context.Context, mux *http.ServeMux, st recordings.Store, authStore *auth.Store, az *authz.Authorizer) {
	defaults, err := recordings.LoadDefaults(os.Getenv("LIVE_RETENTION_FILE"))
	must(err)
	httpc := &http.Client{Timeout: 30 * time.Second}
	tokenFile := os.Getenv("LIVE_SERVICE_TOKEN_FILE")
	caller := func(url string) recordings.Caller {
		return recordings.Caller{URL: url, TokenFile: tokenFile, HTTP: httpc}
	}
	device := &recordings.DeviceClient{Caller: caller(server.Addr("LIVE_DEVICE_URL", "http://localhost:8084"))}
	(&recordings.API{Store: st, Device: device, Defaults: defaults, Auth: authStore, Authz: az}).Routes(mux)
	if tokenFile == "" {
		slog.Warn("live: LIVE_SERVICE_TOKEN_FILE not set; no camera clips are requested from stations")
	} else {
		ev, al := caller(os.Getenv("LIVE_EVENTS_URL")), caller(os.Getenv("LIVE_ALARMS_URL"))
		eng := &recordings.Engine{Store: st, Device: device, Sources: recordings.SourceClients{EventsAPI: &ev, AlarmsAPI: &al}}
		go eng.Run(ctx, duration("LIVE_CLIPS_EVERY", 30*time.Second))
	}
	chURL := os.Getenv("CLICKHOUSE_URL")
	files, where, err := segments.FromEnv(ctx)
	if chURL == "" || err != nil {
		slog.Warn("live: camera retention is off: it needs CLICKHOUSE_URL and the segment store", "err", err)
		return
	}
	pw := os.Getenv("CLICKHOUSE_PASSWORD")
	must(server.RefuseDevSecret("CLICKHOUSE_PASSWORD", pw))
	ch := clickhouse.New(chURL, server.Addr("CLICKHOUSE_USER", "kaldera"), pw)
	sw := &recordings.Sweeper{Store: st, Index: recordings.CHIndex{CH: ch}, Files: files, Defaults: defaults}
	slog.Info("live: camera retention on", "segments", where)
	go sw.Run(ctx, duration("LIVE_RETENTION_EVERY", time.Hour))
}

func duration(name string, def time.Duration) time.Duration {
	if v := os.Getenv(name); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d < time.Second {
			slog.Error("live: not a duration of a second or more", "var", name, "value", v)
			os.Exit(2)
		}
		return d
	}
	return def
}

// reconcile retries until the relationships are written, so the service can start before OpenFGA does.
func reconcile(ctx context.Context, fn func(context.Context) error) {
	for {
		err := fn(ctx)
		if err == nil {
			slog.Info("live: relationships reconciled")
			return
		}
		slog.Warn("live: relationships not reconciled; retrying", "err", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(15 * time.Second):
		}
	}
}

func must(err error) {
	if err != nil {
		slog.Error("live", "err", err)
		os.Exit(1)
	}
}
