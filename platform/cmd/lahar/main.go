// Command lahar serves the lahar and rain watch: rivers and their gauges and detectors, rain against thresholds,
// flow detections, the alarm state of each river and the lahar log.
//
//	lahar                    serve (with the detection job)
//	lahar migrate up|status|check
//	lahar seed               write the sample rivers, gauges, detectors and history, and simulated readings, when
//	                         nothing is configured yet
//
//	LAHAR_ADDR                 default :8116
//	LAHAR_DATABASE_URL         required in production; without it, everything is kept in memory
//	LAHAR_MIGRATE              auto (default) or check
//	LAHAR_SEASON_START_MONTH   the month (1–12) a rainy season starts in; default 1, a calendar year
//	LAHAR_DETECT_EVERY         how often detectors are checked for flow; default 30s
//	LAHAR_DATA_URL             the data API, to copy the telemetry of gauges and detectors that name a station
//	LAHAR_SERVICE_TOKEN_FILE   the service's own token (service:lahar), read on every use
//	LAHAR_SIMULATE             true keeps writing the sample's simulated readings (refused in production)
//	TOKENS_FILE, SIGNING_PUBLIC_KEYS_FILE, AUTH_REVOCATIONS_URL
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE, AUTHZ_APPS_URL, AUTHZ_APPS_TOKEN_FILE
package main

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/lahar"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

func main() {
	server.SetupLogging("lahar")
	ctx := context.Background()
	dsn := os.Getenv("LAHAR_DATABASE_URL")
	if len(os.Args) > 1 {
		switch {
		case os.Args[1] == "migrate" && len(os.Args) == 3 && dsn != "":
			os.Exit(lahar.MigrateCommand(ctx, dsn, os.Args[2], os.Stdout))
		case os.Args[1] == "seed" && len(os.Args) == 2 && dsn != "":
			os.Exit(seed(ctx, dsn))
		}
		fmt.Fprintln(os.Stderr, "usage: LAHAR_DATABASE_URL=... lahar [migrate up|status|check | seed]")
		os.Exit(2)
	}
	prod := server.Production()
	if prod && dsn == "" {
		fail("LAHAR_DATABASE_URL is required in production")
	}
	simulate := os.Getenv("LAHAR_SIMULATE") == "true"
	if prod && simulate {
		fail("LAHAR_SIMULATE is refused in production")
	}
	must(server.RefuseDevSecret("LAHAR_DATABASE_URL", dsn))
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)

	svc := &lahar.Service{Auth: authStore, Authz: az, SeasonStartMonth: seasonStart()}
	ready := []server.Check{{Name: "authz", Func: az.Ready}}
	if dsn != "" {
		pg, err := lahar.OpenPG(ctx, dsn, os.Getenv("LAHAR_MIGRATE"))
		must(err)
		svc.Store = pg
		ready = append(ready, server.Check{Name: "postgres", Func: pg.Ping})
	} else {
		slog.Warn("lahar: no LAHAR_DATABASE_URL; rivers, readings and detections are kept in memory and lost on restart")
		svc.Store = lahar.NewMemoryStore()
	}
	var pull *lahar.Puller
	if u := os.Getenv("LAHAR_DATA_URL"); u != "" {
		pull = &lahar.Puller{URL: u, TokenFile: os.Getenv("LAHAR_SERVICE_TOKEN_FILE")}
	} else {
		slog.Warn("lahar: no LAHAR_DATA_URL; gauges and detectors get readings only through POST /v1/readings")
	}
	every := 30 * time.Second
	if v := os.Getenv("LAHAR_DETECT_EVERY"); v != "" {
		if every, err = time.ParseDuration(v); err != nil || every < 5*time.Second {
			fail("LAHAR_DETECT_EVERY must be a duration of at least 5s")
		}
	}
	jobs, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if simulate {
		slog.Warn("lahar: simulating the sample's rain and flow readings")
		go svc.Simulate(jobs, time.Minute)
	}
	go svc.RunJobs(jobs, every, pull)

	mux := http.NewServeMux()
	svc.Routes(mux)
	must(server.RunWith(server.Options{Name: "lahar", Addr: server.Addr("LAHAR_ADDR", ":8116"), Ready: ready}, mux))
}

func seasonStart() int {
	v := os.Getenv("LAHAR_SEASON_START_MONTH")
	if v == "" {
		return 1
	}
	m, err := strconv.Atoi(v)
	if err != nil || m < 1 || m > 12 {
		fail("LAHAR_SEASON_START_MONTH must be a month from 1 to 12")
	}
	return m
}

func seed(ctx context.Context, dsn string) int {
	pg, err := lahar.OpenPG(ctx, dsn, "auto")
	if err != nil {
		fmt.Fprintln(os.Stderr, "lahar seed:", err)
		return 1
	}
	defer pg.Close()
	n, err := (&lahar.Service{Store: pg}).Seed(ctx)
	if err != nil {
		fmt.Fprintln(os.Stderr, "lahar seed:", err)
		return 1
	}
	fmt.Printf("lahar seed: %d object(s) added\n", n)
	return 0
}

func fail(msg string) {
	slog.Error(msg)
	os.Exit(2)
}

func must(err error) {
	if err != nil {
		slog.Error("lahar", "err", err)
		os.Exit(1)
	}
}
