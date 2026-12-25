// Command qc measures the quality of every waveform stream, minute by minute, and raises flags.
//
// Every replica reads all of waveform.mseed.v1 (every partition, no consumer group) and treats each message's Kafka
// time as the record's arrival. Every 10 s it closes the minutes that ended more than the grace period ago and updates
// the flags; the leader (internal/lease) stores the minutes in ClickHouse (qc_minute).
//
// Endpoints (streams and stations are those the caller reads: qc.streams.read, qc.stations.read; the report needs
// qc.reports.read on the platform):
//
//	GET /v1/qc/streams                          latest minute, baseline and flags per stream, GPS per station
//	GET /v1/qc/minutes?sid=&from=&to=           one stream's minutes (RFC 3339 times), for charts; clipped=true: only those with clipped samples
//	GET /v1/qc/report?from=&to=                 acceptance figures per stream for the period: realtime share,
//	                                            completeness within 1 hour (object-store archive), latency p95 and p99
//
// Environment:
//
//	QC_ADDR             default :8098
//	KAFKA_BROKERS       default localhost:9092
//	CLICKHOUSE_URL, CLICKHOUSE_USER, CLICKHOUSE_PASSWORD
//	CLICKHOUSE_MIGRATE  auto (default: apply migrations) or check (a migration Job applies them)
//	LEADER_LEASE, POD_NAME   leader election (internal/lease); unset: this process stores
//	INVENTORY_REGISTRY_URL, INVENTORY_REGISTRY_TOKEN   the registry's stream inventory: expected sample rates, for
//	                    the report (required)
//	TOKENS_FILE, SIGNING_PUBLIC_KEYS_FILE
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE   OpenFGA (internal/authz)
//	QC_DATABASE_URL     the tuning's database; without it the tuning is kept in QC_SETTINGS_FILE (development)
//	QC_MIGRATE          auto (default) or check (production, with the migration Job)
//	QC_SETTINGS_FILE    default .state/qc/settings.json
//	QC_SEED             default deploy/local/config/qc.json: an export written on first start, when the store is empty
//	SETTINGS_INTERVAL   how often the tuning is re-read; default 5s
//
// The tuning (thresholds, the GPS and state-of-health patterns, the limits) is a settings document in the service's
// database, changed through /v1/settings (qc.settings.read, qc.settings.update) and applied within seconds:
//
//	GET  /v1/settings                    the current document; GET /v1/settings/{scope}/history its versions
//	PUT  /v1/settings/{scope}            {version, doc, note}; POST .../rollback {to, version}
//	GET  /v1/settings/export             as JSON; POST /v1/settings/import[?dry_run=true] reads one
//	qc migrate up|status|check           apply or check the database migrations and exit
//
// /v1/qc/streams also returns "soh" per station (battery, temperature, mass positions, flags);
// GET /v1/qc/soh?station=NET_STA&from=&to= returns its readings.
//
// Seismic channels also get a noise PSD every half hour (internal/ppsd: hour segments, corrected with the registry's
// response), stored in ClickHouse (qc_psd); /v1/qc/streams carries each one's "noise" state and psd-dead and psd-noisy
// flags. GET /v1/qc/noise?hours= is every channel's median against the noise models; GET /v1/qc/noise/ppsd?sid=&from=&to=
// is one channel's PPSD (histogram, percentiles, time of day, band levels).
//
// An operator can backfill the noise PSDs of the last days from the archive (qc.noise.backfill): only the leader runs
// it, capped and resumable (backfill.go). GET /v1/qc/noise/backfill lists the jobs; POST {days} starts one; POST
// /v1/qc/noise/backfill/{id}/cancel stops it.
//
//	QC_FDSNWS_URL, QC_SERVICE_TOKEN_FILE   FDSN dataselect and the service's own token (service:qc); unset: no backfill
//	QC_BACKFILL_MAX_DAYS   the most days one backfill may cover; default 30
//	QC_BACKFILL_PAUSE      the pause between archive reads; default 500ms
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
	"sync/atomic"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	kafka "github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/platform/internal/kafkaconn"
	"github.com/openkaldera/kaldera/platform/internal/lease"
	"github.com/openkaldera/kaldera/platform/internal/ppsd"
	"github.com/openkaldera/kaldera/platform/internal/qc"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
	"github.com/openkaldera/kaldera/platform/internal/waveform"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

func main() {
	server.SetupLogging("qc")
	dsn := os.Getenv("QC_DATABASE_URL")
	if len(os.Args) > 1 {
		if os.Args[1] != "migrate" || len(os.Args) != 3 || dsn == "" {
			fmt.Fprintln(os.Stderr, "usage: QC_DATABASE_URL=... qc migrate up|status|check")
			os.Exit(2)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
		code := qc.Schema().Command(ctx, dsn, os.Args[2], os.Stdout)
		cancel()
		os.Exit(code)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	settings, pool := openSettings(ctx, dsn)
	engine := qc.New(qc.ConfigFrom(settings.Current()))
	noise := ppsd.NewTracker(qc.ConfigFrom(settings.Current()).Noise)
	go settings.Watch(ctx, settingsInterval(), func(cur map[string]settingsdoc.Entry) {
		cfg := qc.ConfigFrom(cur)
		engine.SetConfig(cfg)
		noise.SetConfig(cfg.Noise)
		slog.Info("qc tuning applied", "version", settings.Stamp())
	})

	pw := server.Addr("CLICKHOUSE_PASSWORD", "kaldera-dev")
	must(server.RefuseDevSecret("CLICKHOUSE_PASSWORD", pw))
	ch := clickhouse.New(server.Addr("CLICKHOUSE_URL", "http://localhost:18123"), server.Addr("CLICKHOUSE_USER", "kaldera"), pw)
	mctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	must(ch.PrepareSchema(mctx, os.Getenv("CLICKHOUSE_MIGRATE")))
	cancel()
	store := &qc.Store{DB: ch}
	if hist, err := store.History(ctx, time.Now().Add(-7*24*time.Hour)); err != nil {
		slog.Warn("no QC history; baselines start empty", "err", err)
	} else {
		for sid, rms := range hist {
			engine.SeedHistory(sid, rms)
		}
		slog.Info("baselines loaded", "streams", len(hist))
	}

	var inv atomic.Pointer[inventory.Inventory]
	must(inventory.FollowFromEnv(ctx, func(i *inventory.Inventory) { inv.Store(i); noise.SetInventory(i) }))
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)
	acc := &access{az: az, lists: dataaccess.New(az), store: authStore}

	dialer, err := kafkaconn.Dialer()
	must(err)
	elector, err := lease.FromEnv()
	must(err)
	released := elector.Start(ctx)
	qw := &writer{engine: engine, store: store, leader: elector.Leader}
	nw := &noiseWriter{tracker: noise, store: &ppsd.Store{DB: ch}, leader: elector.Leader}
	nw.seed(ctx, time.Now())
	var jobs qc.BackfillStore = &qc.MemoryBackfills{}
	if pool != nil {
		jobs = &qc.PGBackfills{Pool: pool}
	}
	bf := backfillFromEnv(jobs, inv.Load, noise.Config, &ppsd.Store{DB: ch}, elector.Leader)
	go bf.loop(ctx, 15*time.Second)

	var consumed atomic.Int64
	// Start a little before the oldest minute still open, so a new replica's open minutes are complete.
	from := time.Now().Add(-engine.Grace() - 2*time.Minute)
	go func() {
		err := consumeAll(ctx, dialer, strings.Split(server.Addr("KAFKA_BROKERS", "localhost:9092"), ","), waveform.Topic, from, func(m kafka.Message) {
			rec, _, err := mseed3.Decode(m.Value)
			if err != nil {
				return // ingest validated it; the archive's DLQ accounting covers damage
			}
			engine.Add(rec, m.Time)
			noise.Add(rec)
			consumed.Add(1)
		})
		if err != nil && ctx.Err() == nil {
			must(err)
		}
	}()
	go func() {
		t := time.NewTicker(10 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-t.C:
				qw.tick(ctx, now)
				nw.tick(ctx, now)
			}
		}
	}()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/qc/streams", func(w http.ResponseWriter, r *http.Request) {
		streamOK, ok := acc.readable(w, r, "qc.streams.read")
		if !ok {
			return
		}
		stationOK, ok := acc.readable(w, r, "qc.stations.read")
		if !ok {
			return
		}
		states, gps := engine.State(time.Now())
		annotate(states, noise.States())
		visible, gv, sv := visibleQC(states, gps, engine.SOH(time.Now()), streamOK, stationOK)
		writeJSON(w, map[string]any{"at": time.Now().UTC(), "grace_s": engine.Grace().Seconds(), "tuning": engine.Tuning(), "streams": visible, "gps": gv, "soh": sv, "limits": engine.Limits(),
			"consumed_records": consumed.Load(), "stored_minutes": qw.stored.Load(), "leader": elector.Leader()})
	})
	mux.HandleFunc("GET /v1/qc/minutes", func(w http.ResponseWriter, r *http.Request) {
		sid := r.URL.Query().Get("sid")
		if _, err := mseed3.ParseSID(sid); err != nil {
			http.Error(w, "sid is required", http.StatusBadRequest)
			return
		}
		if !acc.may(w, r, "qc.streams.read", dataaccess.StreamID(sid)) {
			return
		}
		from, to, ok := period(w, r, 24*time.Hour, 31*24*time.Hour)
		if !ok {
			return
		}
		out, err := store.Minutes(r.Context(), sid, from, to, r.URL.Query().Get("clipped") == "true")
		if err != nil {
			http.Error(w, "QC store unavailable", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/x-ndjson")
		_, _ = w.Write(out)
	})
	mux.HandleFunc("GET /v1/qc/noise", noiseOverview(acc, nw))
	mux.HandleFunc("GET /v1/qc/noise/ppsd", noisePPSD(acc, nw))
	platformPerm := func(perm string, h func(http.ResponseWriter, *http.Request, string)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if t, ok := az.Require(w, r, authStore, perm, resname.Platform); ok {
				h(w, r, t.Subject)
			}
		}
	}
	mux.HandleFunc("GET /v1/qc/noise/backfill", platformPerm("qc.settings.read", func(w http.ResponseWriter, r *http.Request, _ string) { bf.status(w, r) }))
	mux.HandleFunc("POST /v1/qc/noise/backfill", platformPerm("qc.noise.backfill", bf.start))
	mux.HandleFunc("POST /v1/qc/noise/backfill/{id}/cancel", platformPerm("qc.noise.backfill", bf.cancel))
	mux.HandleFunc("GET /v1/qc/soh", func(w http.ResponseWriter, r *http.Request) {
		station := r.URL.Query().Get("station") // NET_STA
		_, sta, found := strings.Cut(station, "_")
		if !found || sta == "" {
			http.Error(w, "station=NET_STA is required", http.StatusBadRequest)
			return
		}
		if !acc.may(w, r, "qc.stations.read", sta) {
			return
		}
		from, to, ok := period(w, r, 7*24*time.Hour, 400*24*time.Hour)
		if !ok {
			return
		}
		out, err := store.SOHHistory(r.Context(), station, from, to)
		if err != nil {
			http.Error(w, "QC store unavailable", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/x-ndjson")
		_, _ = w.Write(out)
	})
	mux.HandleFunc("GET /v1/qc/report", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := az.Require(w, r, authStore, "qc.reports.read", resname.Platform); !ok {
			return
		}
		from, to, ok := period(w, r, 24*time.Hour, 62*24*time.Hour)
		if !ok {
			return
		}
		totals, err := store.Totals(r.Context(), from, to)
		if err != nil {
			http.Error(w, "QC store unavailable", http.StatusServiceUnavailable)
			return
		}
		archived, err := store.ArchivedWithin(r.Context(), from, to, time.Hour)
		if err != nil || len(archived) == 0 {
			archived = nil // no object-store index here (the SDS archive keeps none)
		}
		writeJSON(w, qc.BuildReport(from, to, totals, archived, expectedSamples(inv.Load(), from, to)))
	})
	docs := &settingsdoc.Handlers{Store: settings, Kind: qc.SettingsKind, Validate: qc.ValidateSettings,
		Audit: settingsdoc.AuditLog("qc", "settings")}
	docs.Mount(mux, "/v1/settings", "qc.settings.read", "qc.settings.update", func(w http.ResponseWriter, r *http.Request, perm string) (string, bool) {
		t, ok := az.Require(w, r, authStore, perm, resname.Platform)
		return t.Subject, ok
	})
	err = server.RunWith(server.Options{Name: "qc", Addr: server.Addr("QC_ADDR", ":8098"), Stop: ctx,
		Ready: []server.Check{{Name: "clickhouse", Func: qw.ready}, {Name: "authz", Func: az.Ready}}}, mux)
	stop()
	<-released
	must(err)
}

// visibleQC keeps the streams and stations the caller may read. Stations are NET_STA; objects are named by code.
func visibleQC(states []qc.StreamState, gps []qc.GPSState, soh []qc.SOHState, streamOK, stationOK func(string) bool) ([]qc.StreamState, []qc.GPSState, []qc.SOHState) {
	sv := []qc.StreamState{}
	for _, s := range states {
		if streamOK(dataaccess.StreamID(s.SID)) {
			sv = append(sv, s)
		}
	}
	stationCode := func(netSta string) string {
		_, sta, _ := strings.Cut(netSta, "_")
		return sta
	}
	gv := []qc.GPSState{}
	for _, g := range gps {
		if stationOK(stationCode(g.Station)) {
			gv = append(gv, g)
		}
	}
	hv := []qc.SOHState{}
	for _, h := range soh {
		if stationOK(stationCode(h.Station)) {
			hv = append(hv, h)
		}
	}
	return sv, gv, hv
}

// expectedSamples is, per data stream in the inventory, the samples its epochs should produce in [from, to).
func expectedSamples(inv *inventory.Inventory, from, to time.Time) map[string]int64 {
	out := map[string]int64{}
	if inv == nil {
		return out
	}
	for _, n := range inv.Networks {
		for _, s := range n.Stations {
			for _, st := range s.Streams {
				if st.SampleRate <= 0 {
					continue
				}
				a, b := from, to
				if st.Start != nil && st.Start.After(a) {
					a = *st.Start
				}
				if st.End != nil && st.End.Before(b) {
					b = *st.End
				}
				if b.After(a) {
					out[st.SID] += int64(b.Sub(a).Seconds() * st.SampleRate)
				}
			}
		}
	}
	return out
}

func period(w http.ResponseWriter, r *http.Request, def, maxSpan time.Duration) (time.Time, time.Time, bool) {
	q := r.URL.Query()
	to := time.Now().UTC().Truncate(time.Minute)
	from := to.Add(-def)
	var err error
	if v := q.Get("to"); v != "" {
		if to, err = time.Parse(time.RFC3339, v); err != nil {
			http.Error(w, "to must be RFC 3339", http.StatusBadRequest)
			return from, to, false
		}
	}
	if v := q.Get("from"); v != "" {
		if from, err = time.Parse(time.RFC3339, v); err != nil {
			http.Error(w, "from must be RFC 3339", http.StatusBadRequest)
			return from, to, false
		}
	}
	if !to.After(from) || to.Sub(from) > maxSpan {
		http.Error(w, "from must be before to, within "+maxSpan.String(), http.StatusBadRequest)
		return from, to, false
	}
	return from, to, true
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

// openSettings opens the tuning's store and seeds it from QC_SEED when it holds none.
func openSettings(ctx context.Context, dsn string) (*settingsdoc.Store, *pgxpool.Pool) {
	file := server.Addr("QC_SETTINGS_FILE", ".state/qc/settings.json")
	var b settingsdoc.Backend = &settingsdoc.File{Path: file}
	var pool *pgxpool.Pool
	if dsn != "" {
		must(server.RefuseDevSecret("QC_DATABASE_URL", dsn))
		octx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		var err error
		pool, err = qc.Schema().Open(octx, dsn, server.Addr("QC_MIGRATE", "auto"))
		cancel()
		must(err)
		b = &settingsdoc.PG{Pool: pool, Table: qc.SettingsTable}
	} else {
		must(os.MkdirAll(filepath.Dir(file), 0o750))
	}
	s := settingsdoc.New(b)
	seed := server.Addr("QC_SEED", "deploy/local/config/qc.json")
	seeded, err := s.SeedFile(ctx, seed, qc.SettingsKind, qc.ValidateSettings)
	must(err)
	if seeded {
		slog.Info("qc tuning seeded", "file", seed)
	}
	return s, pool
}

func settingsInterval() time.Duration {
	d, err := time.ParseDuration(server.Addr("SETTINGS_INTERVAL", "5s"))
	if err != nil || d < time.Second {
		return 5 * time.Second
	}
	return d
}

func must(err error) {
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}
