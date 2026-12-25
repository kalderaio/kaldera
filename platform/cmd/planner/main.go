// Command planner serves the work plan: tasks, survey plans, maintenance, people, pages, views and notifications.
//
//	planner                    serve
//	planner migrate up|status|check
//	planner seed               write the demo's work plan (idempotent)
//
//	PLANNER_ADDR               default :8112
//	PLANNER_DATABASE_URL       required in production; without it, everything is kept in memory
//	PLANNER_MIGRATE            auto (default) or check
//	PLANNER_TIMEZONE           the time zone calendar days are counted in (IANA name); default the host's
//	PLANNER_REGISTRY_URL       the registry, to check stations, places and equipment and to record visits there
//	PLANNER_IAM_URL            IAM, to find the people who hold roles on the platform
//	PLANNER_SERVICE_TOKEN_FILE the planner's own token (service:planner), read on every use
//	PLANNER_JOBS_EVERY         how often due maintenance tasks are opened and people synced; default 15m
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
	"syscall"
	"time"
	_ "time/tzdata"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/planner"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

func main() {
	server.SetupLogging("planner")
	ctx := context.Background()
	dsn := os.Getenv("PLANNER_DATABASE_URL")
	if len(os.Args) > 1 {
		switch {
		case os.Args[1] == "migrate" && len(os.Args) == 3 && dsn != "":
			os.Exit(planner.MigrateCommand(ctx, dsn, os.Args[2], os.Stdout))
		case os.Args[1] == "seed" && len(os.Args) == 2 && dsn != "":
			os.Exit(seed(ctx, dsn))
		}
		fmt.Fprintln(os.Stderr, "usage: PLANNER_DATABASE_URL=... planner [migrate up|status|check | seed]")
		os.Exit(2)
	}
	prod := server.Production()
	if prod && dsn == "" {
		fail("PLANNER_DATABASE_URL is required in production")
	}
	if prod && os.Getenv("PLANNER_REGISTRY_URL") == "" {
		fail("PLANNER_REGISTRY_URL is required in production: references to stations and equipment must be checked")
	}
	must(server.RefuseDevSecret("PLANNER_DATABASE_URL", dsn))
	loc, err := location()
	must(err)
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)

	svc := &planner.Service{Auth: authStore, Authz: az, Location: loc}
	ready := []server.Check{{Name: "authz", Func: az.Ready}}
	if dsn != "" {
		pg, err := planner.OpenPG(ctx, dsn, os.Getenv("PLANNER_MIGRATE"))
		must(err)
		svc.Store = pg
		ready = append(ready, server.Check{Name: "postgres", Func: pg.Ping})
	} else {
		slog.Warn("planner: no PLANNER_DATABASE_URL; the work plan is kept in memory and lost on restart")
		svc.Store = planner.NewMemoryStore()
	}
	tokenFile := os.Getenv("PLANNER_SERVICE_TOKEN_FILE")
	if u := os.Getenv("PLANNER_REGISTRY_URL"); u != "" {
		svc.Registry = &planner.HTTPRegistry{URL: u, TokenFile: tokenFile}
	} else {
		slog.Warn("planner: no PLANNER_REGISTRY_URL; stations, places and equipment are not checked and visits are not recorded in the registry")
	}
	if u := os.Getenv("PLANNER_IAM_URL"); u != "" {
		svc.Directory = &planner.IAMDirectory{URL: u, TokenFile: tokenFile}
	}
	every := 15 * time.Minute
	if v := os.Getenv("PLANNER_JOBS_EVERY"); v != "" {
		if every, err = time.ParseDuration(v); err != nil || every < time.Minute {
			fail("PLANNER_JOBS_EVERY must be a duration of at least 1m")
		}
	}
	jobs, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go svc.RunJobs(jobs, every)
	go svc.RunPeopleSync(jobs, every)

	mux := http.NewServeMux()
	svc.Routes(mux)
	must(server.RunWith(server.Options{Name: "planner", Addr: server.Addr("PLANNER_ADDR", ":8112"), Ready: ready}, mux))
}

func seed(ctx context.Context, dsn string) int {
	loc, err := location()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	pg, err := planner.OpenPG(ctx, dsn, "auto")
	if err != nil {
		fmt.Fprintln(os.Stderr, "planner seed:", err)
		return 1
	}
	defer pg.Close()
	n, err := (&planner.Service{Store: pg, Location: loc}).Seed(ctx)
	if err != nil {
		fmt.Fprintln(os.Stderr, "planner seed:", err)
		return 1
	}
	fmt.Printf("planner seed: %d object(s) added\n", n)
	return 0
}

func location() (*time.Location, error) {
	if tz := os.Getenv("PLANNER_TIMEZONE"); tz != "" {
		loc, err := time.LoadLocation(tz)
		if err != nil {
			return nil, fmt.Errorf("PLANNER_TIMEZONE: %w", err)
		}
		return loc, nil
	}
	return time.Local, nil
}

func fail(msg string) {
	slog.Error(msg)
	os.Exit(2)
}

func must(err error) {
	if err != nil {
		slog.Error("planner", "err", err)
		os.Exit(1)
	}
}
