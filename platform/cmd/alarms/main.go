// Command alarms serves the platform's alarm system and on-call rota: alarms from the platform's services, routed to
// the team on duty, escalated through Broadcast pages when nobody acknowledges them, and closed with a timeline.
//
//	alarms                    serve (with the escalation tick, the source polls and the events consumer)
//	alarms migrate up|status|check
//	alarms seed               read an IAM user list on stdin and write sample teams and routing rules from its people,
//	                          when there are no teams yet
//
//	ALARMS_ADDR                default :8119
//	ALARMS_DATABASE_URL        required in production; without it, everything is kept in memory
//	ALARMS_MIGRATE             auto (default) or check
//	ALARMS_TICK                how often shelving and escalation are brought up to date; default 15s
//	ALARMS_POLL_EVERY          how often the sources are polled; default 30s
//	ALARMS_FLAP_WINDOW         an alarm that clears and returns within it is reopened; default 10m
//	ALARMS_SERVICE_TOKEN_FILE  the service's own token (service:alarms), read on every use
//	ALARMS_HEALTH_URL          health incidents, consumer-group lag among them
//	ALARMS_LAHAR_URL           river alarm states
//	ALARMS_GAS_URL             gas conditions above their thresholds
//	ALARMS_SIMILARITY_URL      repeating-event families whose rate jumped
//	ALARMS_ASL_URL             volcanoes whose reduced displacement stayed above its threshold
//	ALARMS_THERMAL_URL         thermal ROIs over threshold or anomalous, new satellite hotspots
//	ALARMS_INFRASOUND_URL      explosions from the vent above the reduced pressure levels
//	ALARMS_AVIATION_URL        VONA re-issue due states
//	ALARMS_TWIN_URL            station forecasts (predictions)
//	ALARMS_EVENTS_URL          activity alerts, polled to reconcile (the alerts that fired before the consumer started)
//	ALARMS_FDSNWS_URL, ALARMS_REGISTRY_URL, ALARMS_DEFORMATION_URL, ALARMS_FORECAST_URL
//	                           more inputs of the multi-parameter criteria (RSAM and DR, stations, tilt, dv/v)
//	ALARMS_CRITERIA_SEED       criteria written when the database holds none (an alarms.criteria export)
//	KAFKA_BROKERS              follow activity-alert transitions on alert.activity.v1 as they happen (KAFKA_TLS_* as
//	                           in kafkaconn)
//	ALARMS_KAFKA_GROUP         the consumer group; default alarms
//	ALARMS_BROADCAST_URL       Broadcast, for escalation pages; without it pages are recorded as not sent
//	ALARMS_CONSOLE_URL         the console address pages link to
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
	"strings"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/alarms"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

func main() {
	server.SetupLogging("alarms")
	ctx := context.Background()
	dsn := os.Getenv("ALARMS_DATABASE_URL")
	if len(os.Args) > 1 {
		switch {
		case os.Args[1] == "migrate" && len(os.Args) == 3 && dsn != "":
			os.Exit(alarms.MigrateCommand(ctx, dsn, os.Args[2], os.Stdout))
		case os.Args[1] == "seed" && len(os.Args) == 2 && dsn != "":
			os.Exit(seed(ctx, dsn))
		}
		fmt.Fprintln(os.Stderr, "usage: ALARMS_DATABASE_URL=... alarms [migrate up|status|check | seed < users.json]")
		os.Exit(2)
	}
	prod := server.Production()
	if prod && dsn == "" {
		fail("ALARMS_DATABASE_URL is required in production")
	}
	must(server.RefuseDevSecret("ALARMS_DATABASE_URL", dsn))
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)

	svc := &alarms.Service{Auth: authStore, Authz: az, ConsoleURL: os.Getenv("ALARMS_CONSOLE_URL"), FlapWindow: duration("ALARMS_FLAP_WINDOW", 10*time.Minute, time.Minute)}
	ready := []server.Check{{Name: "authz", Func: az.Ready}}
	var criteriaDocs settingsdoc.Backend = &settingsdoc.File{}
	if dsn != "" {
		pg, err := alarms.OpenPG(ctx, dsn, os.Getenv("ALARMS_MIGRATE"))
		must(err)
		svc.Store = pg
		criteriaDocs = &settingsdoc.PG{Pool: pg.Pool(), Table: alarms.CriteriaTable}
		ready = append(ready, server.Check{Name: "postgres", Func: pg.Ping})
	} else {
		slog.Warn("alarms: no ALARMS_DATABASE_URL; alarms, teams and rules are kept in memory and lost on restart")
		svc.Store = alarms.NewMemoryStore()
	}
	tokenFile := os.Getenv("ALARMS_SERVICE_TOKEN_FILE")
	if u := os.Getenv("ALARMS_BROADCAST_URL"); u != "" {
		svc.Pager = &alarms.HTTPPager{URL: u, TokenFile: tokenFile}
	} else {
		slog.Warn("alarms: no ALARMS_BROADCAST_URL; escalation pages are recorded as not sent")
	}
	client := &alarms.Client{TokenFile: tokenFile}
	var cols []alarms.Collector
	for env, mk := range map[string]func(*alarms.Client, string) alarms.Collector{
		"ALARMS_HEALTH_URL": alarms.HealthCollector, "ALARMS_LAHAR_URL": alarms.LaharCollector,
		"ALARMS_AVIATION_URL": alarms.AviationCollector, "ALARMS_TWIN_URL": alarms.TwinCollector, "ALARMS_GAS_URL": alarms.GasCollector,
		"ALARMS_SIMILARITY_URL": alarms.SimilarityCollector,
		"ALARMS_ASL_URL":        alarms.ASLCollector,
		"ALARMS_THERMAL_URL":    alarms.ThermalCollector,
		"ALARMS_INFRASOUND_URL": alarms.InfrasoundCollector,
	} {
		if u := os.Getenv(env); u != "" {
			cols = append(cols, mk(client, u))
		}
	}
	brokers := os.Getenv("KAFKA_BROKERS")
	if u := os.Getenv("ALARMS_EVENTS_URL"); u != "" {
		cols = append(cols, alarms.EventsCollector(client, u))
	}

	criteria := settingsdoc.New(criteriaDocs)
	_, err = criteria.SeedFile(ctx, os.Getenv("ALARMS_CRITERIA_SEED"), alarms.CriteriaKind, alarms.ValidateCriteria)
	must(err)
	svc.Criteria = alarms.NewCriteria(criteria, &alarms.HTTPInputs{Client: client, Events: os.Getenv("ALARMS_EVENTS_URL"),
		FDSNWS: os.Getenv("ALARMS_FDSNWS_URL"), Registry: os.Getenv("ALARMS_REGISTRY_URL"), Gas: os.Getenv("ALARMS_GAS_URL"),
		Deformation: os.Getenv("ALARMS_DEFORMATION_URL"), Similarity: os.Getenv("ALARMS_SIMILARITY_URL"), Forecast: os.Getenv("ALARMS_FORECAST_URL")})
	cols = append(cols, svc.CriteriaCollector())

	jobs, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go svc.Criteria.Watch(jobs, 10*time.Second)
	go svc.RunJobs(jobs, duration("ALARMS_TICK", 15*time.Second, 2*time.Second))
	if len(cols) > 0 {
		go svc.RunCollectors(jobs, duration("ALARMS_POLL_EVERY", 30*time.Second, 5*time.Second), cols)
	}
	if brokers != "" {
		group := os.Getenv("ALARMS_KAFKA_GROUP")
		if group == "" {
			group = "alarms"
		}
		go consumeAlerts(jobs, svc, strings.Split(brokers, ","), group)
	}

	mux := http.NewServeMux()
	svc.Routes(mux)
	must(server.RunWith(server.Options{Name: "alarms", Addr: server.Addr("ALARMS_ADDR", ":8119"), Ready: ready}, mux))
}

func duration(env string, def, least time.Duration) time.Duration {
	v := os.Getenv(env)
	if v == "" {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil || d < least {
		fail(fmt.Sprintf("%s must be a duration of at least %s", env, least))
	}
	return d
}

func seed(ctx context.Context, dsn string) int {
	people, err := alarms.SeedPeople(os.Stdin)
	if err != nil {
		fmt.Fprintln(os.Stderr, "alarms seed: stdin must be an IAM user list:", err)
		return 1
	}
	pg, err := alarms.OpenPG(ctx, dsn, "auto")
	if err != nil {
		fmt.Fprintln(os.Stderr, "alarms seed:", err)
		return 1
	}
	defer pg.Close()
	n, err := (&alarms.Service{Store: pg}).Seed(ctx, people)
	if err != nil {
		fmt.Fprintln(os.Stderr, "alarms seed:", err)
		return 1
	}
	fmt.Printf("alarms seed: %d object(s) added\n", n)
	return 0
}

func fail(msg string) {
	slog.Error(msg)
	os.Exit(2)
}

func must(err error) {
	if err != nil {
		slog.Error("alarms", "err", err)
		os.Exit(1)
	}
}
