// Command fdsnws serves FDSN web services (dataselect and station) over the SDS archive and the stream
// registry. ObsPy, SeisComP and other FDSN clients read from it directly.
//
// Environment:
//
//	FDSNWS_ADDR       default :8088
//	INVENTORY_REGISTRY_URL, INVENTORY_REGISTRY_TOKEN   the registry's stream inventory (required)
//	ARCHIVE_BACKEND   sds (default, ARCHIVE_DIR) or s3 (S3_*, CLICKHOUSE_*): see internal/archive
//	TOKENS_FILE       default deploy/local/config/tokens.json, development only
//	SIGNING_PUBLIC_KEYS_FILE  optional; verifies IAM-issued tokens
//	FDSNWS_REGION     this region's ID (federation)
//	FDSNWS_REMOTES    optional JSON {"<region>": {"url", "token"}}: forward dataselect for another region's streams
//	                  when this archive holds nothing for the window
//	FDSNWS_REMOTE_CA  CA for the remotes' TLS certificates
//	FDSNWS_CHART_CACHE_MB  memory for settled chart responses, default 256; 0 disables
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE  the authorization service (internal/authz)
//	EVENTS_URL        the events service; when set, /fdsnws/event/1/ is forwarded to it
//
// The inventory is followed from the registry. The service writes the inventory's containment (each stream in its
// station) to the authorization service once it is read and on every change.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/archive"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/fdsnws"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

func main() {
	server.SetupLogging("fdsnws")
	store, err := auth.FromEnv()
	must(err)
	arc, where, err := archive.FromEnv(context.Background())
	must(err)
	slog.Info("archive", "backend", where)

	az, err := authz.FromEnv()
	must(err)

	svc := &fdsnws.Service{Inventory: &inventory.Inventory{}, Store: arc, Auth: store, Access: dataaccess.New(az), Source: "kaldera",
		Now: time.Now, Region: os.Getenv("FDSNWS_REGION"), ChartCacheBytes: chartCacheBytes()}
	if p := os.Getenv("FDSNWS_REMOTES"); p != "" {
		rem, err := fdsnws.LoadRemotes(p, os.Getenv("FDSNWS_REMOTE_CA"))
		must(err)
		svc.Remote = rem
		slog.Info("federated query: forwarding to home regions", "regions", len(rem.Regions))
	}
	changed := make(chan *inventory.Inventory, 1)
	var loaded atomic.Bool
	must(inventory.FollowFromEnv(context.Background(), func(inv *inventory.Inventory) {
		svc.SetInventory(inv)
		loaded.Store(true)
		select {
		case <-changed:
		default:
		}
		changed <- inv
	}))
	go reconcile(az, changed)
	mux := http.NewServeMux()
	svc.Handler(mux)
	if e := os.Getenv("EVENTS_URL"); e != "" {
		u, err := url.Parse(e)
		must(err)
		mux.Handle("/fdsnws/event/1/", fdsnws.EventProxy(u))
	}
	must(server.RunWith(server.Options{Name: "fdsnws", Addr: server.Addr("FDSNWS_ADDR", ":8088"),
		Ready: []server.Check{{Name: "authz", Func: az.Ready}, {Name: "inventory", Func: func(context.Context) error {
			if !loaded.Load() {
				return errors.New("the registry's inventory is not read yet")
			}
			return nil
		}}}}, mux))
}

// reconcile writes each inventory's containment, retrying until it succeeds or a newer inventory arrives.
func reconcile(az *authz.Authorizer, changed chan *inventory.Inventory) {
	for inv := range changed {
		for wait := time.Second; ; wait = min(2*wait, time.Minute) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
			w, d, err := fdsnws.ReconcileStreams(ctx, az, inv)
			cancel()
			if err == nil {
				slog.Info("stream containment reconciled", "written", w, "deleted", d)
				break
			}
			slog.Warn("stream containment not reconciled; retrying", "err", err, "in", wait)
			select {
			case next := <-changed:
				inv = next
			case <-time.After(wait):
			}
		}
	}
}

func must(err error) {
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func chartCacheBytes() int {
	v := os.Getenv("FDSNWS_CHART_CACHE_MB")
	if v == "" {
		return 0 // the default
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 {
		slog.Error("FDSNWS_CHART_CACHE_MB must be a whole number of MiB")
		os.Exit(2)
	}
	if n == 0 {
		return -1
	}
	return n << 20
}
