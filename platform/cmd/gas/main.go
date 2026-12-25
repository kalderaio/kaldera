// Command gas serves gas geochemistry: DOAS SO2 flux, MultiGAS ratios, fumarole campaigns, trends and the gas alarm
// conditions.
//
//	gas                    serve (with the alarm evaluation)
//	gas migrate up|status|check
//	gas seed               write the development sample when no instrument exists
//
//	GAS_ADDR                default :8120
//	GAS_DATABASE_URL        required in production; without it everything is kept in memory
//	GAS_MIGRATE             auto (default) or check
//	GAS_EVALUATE_EVERY      how often the alarm conditions are evaluated; default 30s
//	GAS_SIMULATE            true keeps generating the sample instruments' data (refused in production)
//	GAS_EVENTS_URL, GAS_FDSNWS_URL, GAS_REGISTRY_URL, GAS_DEFORMATION_URL   sources of the trends
//	GAS_SERVICE_TOKEN_FILE  the service's own token (service:gas), read on every use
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

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/gas"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

func main() {
	server.SetupLogging("gas")
	ctx := context.Background()
	dsn := os.Getenv("GAS_DATABASE_URL")
	if len(os.Args) > 1 {
		switch {
		case os.Args[1] == "migrate" && len(os.Args) == 3 && dsn != "":
			os.Exit(gas.MigrateCommand(ctx, dsn, os.Args[2], os.Stdout))
		case os.Args[1] == "seed" && len(os.Args) == 2 && dsn != "":
			os.Exit(seed(ctx, dsn))
		}
		fmt.Fprintln(os.Stderr, "usage: GAS_DATABASE_URL=... gas [migrate up|status|check | seed]")
		os.Exit(2)
	}
	prod := server.Production()
	if prod && dsn == "" {
		fail("GAS_DATABASE_URL is required in production")
	}
	simulate := os.Getenv("GAS_SIMULATE") == "true"
	if prod && simulate {
		fail("GAS_SIMULATE is refused in production")
	}
	must(server.RefuseDevSecret("GAS_DATABASE_URL", dsn))
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)

	svc := &gas.Service{Auth: authStore, Authz: az, Sources: &gas.HTTPSources{
		Events: os.Getenv("GAS_EVENTS_URL"), FDSNWS: os.Getenv("GAS_FDSNWS_URL"), Registry: os.Getenv("GAS_REGISTRY_URL"),
		Deformation: os.Getenv("GAS_DEFORMATION_URL"), TokenFile: os.Getenv("GAS_SERVICE_TOKEN_FILE"),
	}}
	ready := []server.Check{{Name: "authz", Func: az.Ready}}
	if dsn != "" {
		pg, err := gas.OpenPG(ctx, dsn, os.Getenv("GAS_MIGRATE"))
		must(err)
		svc.Store = pg
		ready = append(ready, server.Check{Name: "postgres", Func: pg.Ping})
	} else {
		slog.Warn("gas: no GAS_DATABASE_URL; everything is kept in memory and lost on restart")
		svc.Store = gas.NewMemoryStore()
	}
	every := 30 * time.Second
	if v := os.Getenv("GAS_EVALUATE_EVERY"); v != "" {
		if every, err = time.ParseDuration(v); err != nil || every < 5*time.Second {
			fail("GAS_EVALUATE_EVERY must be a duration of at least 5s")
		}
	}
	jobs, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if simulate {
		slog.Warn("gas: generating the sample instruments' data")
		go svc.Simulate(jobs, time.Minute)
	}
	go svc.RunJobs(jobs, every)

	mux := http.NewServeMux()
	svc.Routes(mux)
	must(server.RunWith(server.Options{Name: "gas", Addr: server.Addr("GAS_ADDR", ":8120"), Ready: ready}, mux))
}

func seed(ctx context.Context, dsn string) int {
	pg, err := gas.OpenPG(ctx, dsn, "auto")
	if err != nil {
		fmt.Fprintln(os.Stderr, "gas seed:", err)
		return 1
	}
	defer pg.Close()
	n, err := (&gas.Service{Store: pg}).Seed(ctx)
	if err != nil {
		fmt.Fprintln(os.Stderr, "gas seed:", err)
		return 1
	}
	fmt.Printf("gas seed: %d sample object(s) added\n", n)
	return 0
}

func fail(msg string) {
	slog.Error(msg)
	os.Exit(2)
}

func must(err error) {
	if err != nil {
		slog.Error("gas", "err", err)
		os.Exit(1)
	}
}
