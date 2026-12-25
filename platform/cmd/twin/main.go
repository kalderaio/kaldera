// Command twin serves the digital twin of the monitoring network.
//
//	twin                       serve
//	twin migrate up|status|check
//
//	TWIN_ADDR                  default :8115
//	TWIN_DATABASE_URL          required in production; without it, history is kept in memory
//	TWIN_MIGRATE               auto (default) or check
//	TWIN_REGISTRY_URL          the registry (structure and its change log); required in production
//	TWIN_DEVICE_URL            the device service (station status, desired state, gateway reports)
//	TWIN_QC_URL                quality control (stream flags, state of health and its history)
//	TWIN_HEALTH_URL            the health service (incidents)
//	TWIN_PLANNER_URL           the Planner (maintenance visits, task status)
//	TWIN_EVENTS_URL            the events service (the catalogue, seismicity and activity levels)
//	TWIN_DEFORMATION_URL       the deformation service (GNSS and tilt, source models), for the volcano twin
//	TWIN_FDSNWS_URL            the waveform archive's series (RSAM and spectral streams), for the volcano twin
//	TWIN_THERMAL_URL           the thermal service (camera regions of interest, satellite hotspots), for the volcano twin
//	TWIN_DEM_DIR               SRTM-style elevation tiles for the volcano scene's terrain; without it the scene has none
//	TWIN_CATALOGUE             that catalogue; default main
//	TWIN_SERVICE_TOKEN_FILE    the twin's own token (service:twin), read on every use; or TWIN_TOKEN
//	TWIN_POLL_EVERY            how often the sources are read; default 30s
//	TWIN_FORECAST_EVERY        how often forecasts are refitted; default 15m
//	TWIN_RETENTION_DAYS        how long history is kept; default 30
//	LEADER_LEASE, POD_NAME     with several replicas, only the Lease holder records history and forecasts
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
	"github.com/openkaldera/kaldera/platform/internal/lease"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/twin"
)

func main() {
	server.SetupLogging("twin")
	ctx := context.Background()
	dsn := os.Getenv("TWIN_DATABASE_URL")
	if len(os.Args) > 1 {
		if os.Args[1] == "migrate" && len(os.Args) == 3 && dsn != "" {
			os.Exit(twin.MigrateCommand(ctx, dsn, os.Args[2], os.Stdout))
		}
		fmt.Fprintln(os.Stderr, "usage: TWIN_DATABASE_URL=... twin [migrate up|status|check]")
		os.Exit(2)
	}
	prod := server.Production()
	if prod && dsn == "" {
		fail("TWIN_DATABASE_URL is required in production")
	}
	if prod && os.Getenv("TWIN_REGISTRY_URL") == "" {
		fail("TWIN_REGISTRY_URL is required in production: the twin is built from the registry")
	}
	must(server.RefuseDevSecret("TWIN_DATABASE_URL", dsn))
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)

	poll := duration("TWIN_POLL_EVERY", 30*time.Second, 5*time.Second)
	refit := duration("TWIN_FORECAST_EVERY", 15*time.Minute, time.Minute)
	retention := 30
	if v := os.Getenv("TWIN_RETENTION_DAYS"); v != "" {
		if retention, err = strconv.Atoi(v); err != nil || retention < 1 {
			fail("TWIN_RETENTION_DAYS must be a whole number of days, at least 1")
		}
	}
	svc := &twin.Service{Auth: authStore, Authz: az, Retention: time.Duration(retention) * 24 * time.Hour, Catalogue: os.Getenv("TWIN_CATALOGUE"),
		Sources: &twin.HTTPSources{
			Registry: os.Getenv("TWIN_REGISTRY_URL"), Device: os.Getenv("TWIN_DEVICE_URL"), QCURL: os.Getenv("TWIN_QC_URL"),
			Health: os.Getenv("TWIN_HEALTH_URL"), Planner: os.Getenv("TWIN_PLANNER_URL"), EventsURL: os.Getenv("TWIN_EVENTS_URL"),
			Deformation: os.Getenv("TWIN_DEFORMATION_URL"), FDSNWS: os.Getenv("TWIN_FDSNWS_URL"), Thermal: os.Getenv("TWIN_THERMAL_URL"),
			TokenFile: os.Getenv("TWIN_SERVICE_TOKEN_FILE"), Token: os.Getenv("TWIN_TOKEN"),
		}}
	if dir := os.Getenv("TWIN_DEM_DIR"); dir != "" {
		svc.DEM, err = twin.NewDEM(dir)
		must(err)
	}
	ready := []server.Check{{Name: "authz", Func: az.Ready}, {Name: "registry read", Func: svc.Ready}}
	if dsn != "" {
		pg, err := twin.OpenPG(ctx, dsn, os.Getenv("TWIN_MIGRATE"))
		must(err)
		defer pg.Close()
		svc.Store = pg
		ready = append(ready, server.Check{Name: "postgres", Func: pg.Ping})
	} else {
		slog.Warn("twin: no TWIN_DATABASE_URL; history, scenarios and predictions are kept in memory and lost on restart")
		svc.Store = twin.NewMemoryStore()
	}

	jobs, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	elector, err := lease.FromEnv()
	must(err)
	released := elector.Start(jobs)
	svc.Leader = elector.Leader
	go svc.RunPolls(jobs, poll)
	go func() {
		// The first fit waits for a poll, so it has a graph to fit against.
		select {
		case <-jobs.Done():
			return
		case <-time.After(poll + 5*time.Second):
		}
		svc.RunForecastJobs(jobs, refit)
	}()

	mux := http.NewServeMux()
	svc.Routes(mux)
	err = server.RunWith(server.Options{Name: "twin", Addr: server.Addr("TWIN_ADDR", ":8115"), Ready: ready, Stop: jobs}, mux)
	stop()
	<-released
	must(err)
}

func duration(key string, def, least time.Duration) time.Duration {
	v := os.Getenv(key)
	if v == "" {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil || d < least {
		fail(fmt.Sprintf("%s must be a duration of at least %s", key, least))
	}
	return d
}

func fail(msg string) {
	slog.Error(msg)
	os.Exit(2)
}

func must(err error) {
	if err != nil {
		slog.Error("twin", "err", err)
		os.Exit(1)
	}
}
