// Command obslog serves the observation log (posts, shifts and visual observations) and the periodic reports drafted
// from the platform's data, their two-person signature and their publication through Broadcast.
//
//	obslog                    serve
//	obslog migrate up|status|check
//	obslog seed               write sample posts, observations and reports for the registry's first volcano (once)
//
//	OBSLOG_ADDR               default :8118
//	OBSLOG_DATABASE_URL       required in production; without it, everything is kept in memory
//	OBSLOG_MIGRATE            auto (default) or check
//	OBSLOG_EVENTS_URL, OBSLOG_FDSNWS_URL, OBSLOG_REGISTRY_URL, OBSLOG_DEFORMATION_URL, OBSLOG_LAHAR_URL,
//	OBSLOG_AVIATION_URL       the services a report's data is read from; a source left out is reported as not configured
//	OBSLOG_BROADCAST_URL      the Broadcast service, which publishes signed reports
//	OBSLOG_TOKEN              the service's own token (service:obslog), or OBSLOG_TOKEN_FILE, read on every use
//	TOKENS_FILE, SIGNING_PUBLIC_KEYS_FILE, AUTH_REVOCATIONS_URL
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE, AUTHZ_APPS_URL, AUTHZ_APPS_TOKEN_FILE
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/obslog"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

func main() {
	server.SetupLogging("obslog")
	ctx := context.Background()
	dsn := os.Getenv("OBSLOG_DATABASE_URL")
	if len(os.Args) > 1 {
		switch {
		case os.Args[1] == "migrate" && len(os.Args) == 3 && dsn != "":
			os.Exit(obslog.MigrateCommand(ctx, dsn, os.Args[2], os.Stdout))
		case os.Args[1] == "seed" && len(os.Args) == 2 && dsn != "":
			os.Exit(seed(ctx, dsn))
		}
		fmt.Fprintln(os.Stderr, "usage: OBSLOG_DATABASE_URL=... obslog [migrate up|status|check | seed]")
		os.Exit(2)
	}
	prod := server.Production()
	if prod && dsn == "" {
		fail("OBSLOG_DATABASE_URL is required in production")
	}
	if prod && os.Getenv("OBSLOG_BROADCAST_URL") == "" {
		fail("OBSLOG_BROADCAST_URL is required in production: signed reports are published through Broadcast")
	}
	must(server.RefuseDevSecret("OBSLOG_DATABASE_URL", dsn))
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)

	svc := &obslog.Service{Auth: authStore, Authz: az, Sources: sources()}
	ready := []server.Check{{Name: "authz", Func: az.Ready}}
	if dsn != "" {
		pg, err := obslog.OpenPG(ctx, dsn, os.Getenv("OBSLOG_MIGRATE"))
		must(err)
		svc.Store = pg
		ready = append(ready, server.Check{Name: "postgres", Func: pg.Ping})
	} else {
		slog.Warn("obslog: no OBSLOG_DATABASE_URL; the log and reports are kept in memory and lost on restart")
		svc.Store = obslog.NewMemoryStore()
	}
	if u := os.Getenv("OBSLOG_BROADCAST_URL"); u != "" {
		svc.Broadcast = &obslog.HTTPBroadcast{URL: u, Token: os.Getenv("OBSLOG_TOKEN"), TokenFile: os.Getenv("OBSLOG_TOKEN_FILE")}
	} else {
		slog.Warn("obslog: no OBSLOG_BROADCAST_URL; publishing fails until it is set")
	}

	mux := http.NewServeMux()
	svc.Routes(mux)
	must(server.RunWith(server.Options{Name: "obslog", Addr: server.Addr("OBSLOG_ADDR", ":8118"), Ready: ready}, mux))
}

func sources() *obslog.HTTPSources {
	return &obslog.HTTPSources{
		Events: os.Getenv("OBSLOG_EVENTS_URL"), FDSNWS: os.Getenv("OBSLOG_FDSNWS_URL"), Registry: os.Getenv("OBSLOG_REGISTRY_URL"),
		Deformation: os.Getenv("OBSLOG_DEFORMATION_URL"), Lahar: os.Getenv("OBSLOG_LAHAR_URL"), Aviation: os.Getenv("OBSLOG_AVIATION_URL"),
		Token: os.Getenv("OBSLOG_TOKEN"), TokenFile: os.Getenv("OBSLOG_TOKEN_FILE"),
	}
}

func seed(ctx context.Context, dsn string) int {
	src := sources()
	v, err := firstVolcano(ctx, src)
	if err != nil {
		fmt.Fprintln(os.Stderr, "obslog seed: no sample volcano, nothing written:", err)
		return 0
	}
	pg, err := obslog.OpenPG(ctx, dsn, "auto")
	if err != nil {
		fmt.Fprintln(os.Stderr, "obslog seed:", err)
		return 1
	}
	defer pg.Close()
	n, err := (&obslog.Service{Store: pg, Sources: src}).Seed(ctx, v)
	if err != nil {
		fmt.Fprintln(os.Stderr, "obslog seed:", err)
		return 1
	}
	fmt.Printf("obslog seed: %d object(s) added\n", n)
	return 0
}

// firstVolcano is the registry's first placed volcano, which the sample posts are put around.
func firstVolcano(ctx context.Context, src *obslog.HTTPSources) (obslog.SeedVolcano, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	doc, err := src.Network(ctx)
	if err != nil {
		return obslog.SeedVolcano{}, err
	}
	for _, v := range doc.Volcanoes {
		if v.Placement.Kind != wire.PlaceGeo {
			continue
		}
		return obslog.SeedVolcano{ID: v.ID, Name: v.DisplayName, Lat: v.Placement.Lat, Lon: v.Placement.Lon, ElevationM: v.Placement.ElevationM}, nil
	}
	return obslog.SeedVolcano{}, errors.New("the registry has no placed volcano")
}

func fail(msg string) {
	slog.Error(msg)
	os.Exit(2)
}

func must(err error) {
	if err != nil {
		slog.Error("obslog", "err", err)
		os.Exit(1)
	}
}
