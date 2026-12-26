// Command events serves the seismic event catalogue.
//
//	events                     serve
//	events migrate up          apply pending migrations and exit (the Kubernetes migration Job)
//	events migrate status      print applied and pending migrations
//	events migrate check       exit 1 if migrations are pending or an applied one changed
//
// Environment:
//
//	EVENTS_ADDR           default :8099
//	EVENTS_DATABASE_URL   required, e.g. postgres://events:events-dev@localhost:15432/events?sslmode=disable
//	EVENTS_MIGRATE        auto (default) or check (production, with the migration Job)
//	EVENTS_SEED           default deploy/local/config/events.json: the volcanoes' settings (an export) written on
//	                      first start, when the database holds none; afterwards they are changed through
//	                      /v1/settings (events.settings.read, events.settings.update) and the database's are used
//	EVENTS_ROUTING_SEED   default deploy/local/config/events-routing.json: the alert routing (an export: channels
//	                      and routes) written on first start, when the database holds none; afterwards changed
//	                      through /v1/alert-routing/settings (events.routing.read, events.routing.update)
//	EVENTS_HAZARDS_SEED   default deploy/local/config/hazard-zones.json: the hazard zone maps (an export); used once, as above
//	EVENTS_SECRETS_DIR    default /var/run/secrets/events-routing: the files the channels' secrets name
//	SETTINGS_INTERVAL     default 5s: how often every replica checks for changed volcano and routing settings
//	EVENTS_REGION         this region's ID, in published CloudEvents (default dev)
//	KAFKA_BROKERS         when set, publish changes to event.catalog.v1 and alert transitions to alert.activity.v1
//	EVENTS_QUAKEML_AUTHORITY  the authority in QuakeML resource identifiers (default id.kaldera)
//	EVENTS_IMPORT_ALLOW_PRIVATE  true lets a QuakeML import read a source on a private network (development only)
//	TOKENS_FILE, SIGNING_PUBLIC_KEYS_FILE, AUTH_REVOCATIONS_URL   as for every service
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE  OpenFGA (see internal/authz); required
//
// See internal/server for LOG_FORMAT, LOG_LEVEL, SHUTDOWN_* and KALDERA_ENV.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	kafka "github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/events"
	"github.com/openkaldera/kaldera/platform/internal/kafkaconn"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

func main() {
	server.SetupLogging("events")
	dsn := os.Getenv("EVENTS_DATABASE_URL")
	if dsn == "" {
		slog.Error("EVENTS_DATABASE_URL is required")
		os.Exit(2)
	}
	must(server.RefuseDevSecret("EVENTS_DATABASE_URL", dsn))

	if len(os.Args) > 1 {
		if os.Args[1] != "migrate" || len(os.Args) != 3 {
			fmt.Fprintln(os.Stderr, "usage: events [migrate up|status|check]")
			os.Exit(2)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
		code := events.MigrateCommand(ctx, dsn, os.Args[2], os.Stdout)
		cancel()
		os.Exit(code)
	}

	events.SecretsDir = server.Addr("EVENTS_SECRETS_DIR", events.SecretsDir)
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)
	octx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	store, err := events.Open(octx, dsn, server.Addr("EVENTS_MIGRATE", "auto"))
	cancel()
	must(err)
	defer store.Close()
	store.Authz = az

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	settings, err := events.NewSettings(ctx, settingsdoc.New(store.VolcanoSettings()), settingsdoc.New(store.RoutingSettings()))
	must(err)
	routingSeed := server.Addr("EVENTS_ROUTING_SEED", "deploy/local/config/events-routing.json")
	if seeded, err := settings.SeedRouting(ctx, routingSeed); err != nil {
		must(err)
	} else if seeded {
		slog.Info("events: alert routing seeded", "file", routingSeed)
	}
	seed := server.Addr("EVENTS_SEED", "deploy/local/config/events.json")
	if seeded, err := settings.Seed(ctx, seed); err != nil {
		must(err)
	} else if seeded {
		slog.Info("events: volcano settings seeded", "file", seed, "volcanoes", len(settings.Config().Volcanoes))
	}
	hazards := settingsdoc.New(store.HazardZones())
	hazardSeed := server.Addr("EVENTS_HAZARDS_SEED", "deploy/local/config/hazard-zones.json")
	if seeded, err := hazards.SeedFile(ctx, hazardSeed, events.HazardZonesKind, events.ValidateHazardZones); err != nil {
		must(err)
	} else if seeded {
		slog.Info("events: hazard zones seeded", "file", hazardSeed)
	}
	if len(settings.Config().Volcanoes) == 0 {
		slog.Warn("events: no volcano settings yet; add a volcano in the console")
	}
	interval, err := time.ParseDuration(server.Addr("SETTINGS_INTERVAL", "5s"))
	if err != nil || interval < time.Second {
		interval = 5 * time.Second
	}
	go settings.Watch(ctx, interval)
	go settings.WatchRouting(ctx, interval)
	go store.Reconcile(ctx)
	go store.RunUpkeep(ctx, settings.Config)
	hub := events.NewHub(store)
	go hub.Run(ctx)
	if b := os.Getenv("KAFKA_BROKERS"); b != "" {
		sink, err := newKafkaSink(strings.Split(b, ","))
		must(err)
		go store.RunOutbox(ctx, sink, server.Addr("EVENTS_REGION", "dev"), hub.WakeChan())
	} else {
		slog.Info("KAFKA_BROKERS not set: catalogue changes are not published")
	}
	// Activity alerts: one replica evaluates the rules and routes the transitions.
	go store.RunAlerts(ctx, settings.Config, hub.Changed(), func(v events.Volcano, t events.Transition) {
		slog.Info("events: alert "+t.Transition, "volcano", v.ID, "rule", t.Alert.RuleID, "value", t.Alert.Value, "threshold", t.Alert.Threshold)
	})

	mux := http.NewServeMux()
	(&events.API{Store: store, Auth: authStore, Settings: settings, HazardZones: hazards, Hub: hub,
		QuakeMLAuthority: server.Addr("EVENTS_QUAKEML_AUTHORITY", "id.kaldera"),
		FetchPrivate:     os.Getenv("EVENTS_IMPORT_ALLOW_PRIVATE") == "true"}).Mount(mux)
	must(server.RunWith(server.Options{Name: "events", Addr: server.Addr("EVENTS_ADDR", ":8099"), Stop: ctx,
		Ready: []server.Check{{Name: "database", Func: store.Ping}, {Name: "authz", Func: az.Ready}}}, mux))
}

type kafkaSink struct{ w *kafka.Writer }

func newKafkaSink(brokers []string) (*kafkaSink, error) {
	tr, err := kafkaconn.Transport()
	if err != nil {
		return nil, err
	}
	return &kafkaSink{w: &kafka.Writer{Transport: tr, Addr: kafka.TCP(brokers...),
		Balancer: &kafka.Hash{}, RequiredAcks: kafka.RequireAll, BatchTimeout: 10 * time.Millisecond,
		WriteTimeout: 15 * time.Second}}, nil
}

// Publish writes changes keyed by event, so one event's changes stay in order on one partition.
func (k *kafkaSink) Publish(ctx context.Context, topic string, evs []events.CloudEvent) error {
	msgs := make([]kafka.Message, 0, len(evs))
	for _, e := range evs {
		b, err := json.Marshal(e)
		if err != nil {
			return err
		}
		msgs = append(msgs, kafka.Message{Topic: topic, Key: []byte(e.Subject), Value: b, Headers: []kafka.Header{
			{Key: "content-type", Value: []byte("application/cloudevents+json")}, {Key: "ce_type", Value: []byte(e.Type)}}})
	}
	return k.w.WriteMessages(ctx, msgs...)
}

func must(err error) {
	if err != nil {
		slog.Error("events", "err", err)
		os.Exit(1)
	}
}
