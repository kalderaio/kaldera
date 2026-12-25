// Command wavearchive consumes waveform.mseed.v1 and stores records in the archive.
//
// Offsets are committed only after a batch is durable; a crash replays records the archive already stores once, so
// the replay is harmless. A storage failure stops the archiver; an invalid record is skipped and counted.
//
// With the s3 backend it keeps no local state (the pending batch is replayed from Kafka), so it runs as several
// replicas in one consumer group: each stores the partitions it is assigned, and the status endpoints read the shared
// index.
//
//	wavearchive                        consume and store (the service)
//	wavearchive compact [-days N]      s3 backend: rewrite each stream's closed days (default 3) into one object each
//	wavearchive replicate -remotes F   copy the streams other regions own from those regions (the national archive)
//	wavearchive reindex [-from D] [-to D] [-check]
//	                                   s3 backend: rebuild the index from the objects in the bucket, after losing it
//
// Environment:
//
//	KAFKA_BROKERS     comma-separated, default localhost:9092
//	ARCHIVE_BACKEND   sds (default, ARCHIVE_DIR) or s3 (S3_*, CLICKHOUSE_*): see internal/archive
//	CLICKHOUSE_MIGRATE  s3 backend: auto (default: apply the index migrations at start) or check (wait until the
//	                  migration Job applied them)
//	WAVEARCHIVE_ADDR  status endpoint, default :8087 (GET /v1/watermarks: streams stored in the last day; GET /v1/usage)
//	FLUSH_INTERVAL    how often a batch is stored; default 500ms for sds, 30s for s3 (larger objects)
//	FLUSH_MAX         records per batch, default 5000 for sds, 20000 for s3
//	TOKENS_FILE       default deploy/local/config/tokens.json, development only
//	SIGNING_PUBLIC_KEYS_FILE  optional; verifies IAM-issued tokens
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE  the authorization service: the status endpoints need viewer on the
//	                  platform
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	kafka "github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/archive"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/fdsnws"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/platform/internal/kafkaconn"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/waveform"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

const group = "wavearchive"

type archiver struct {
	arc        archive.Store
	watermarks *waveform.Watermarks
	interval   time.Duration
	flushMax   int
	skipped    int64
}

func main() {
	server.SetupLogging("wavearchive")
	if len(os.Args) > 1 && os.Args[1] == "replicate" {
		os.Exit(replicate(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "reindex" {
		os.Exit(reindex(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "compact" {
		os.Exit(compact(os.Args[2:]))
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	arc, where, err := archive.FromEnv(ctx)
	if err != nil {
		slog.Error("open archive", "err", err)
		os.Exit(1)
	}
	if s3, ok := arc.(*archive.S3); ok {
		if err := prepareIndex(ctx, s3, os.Getenv("CLICKHOUSE_MIGRATE")); err != nil {
			slog.Error("archive index migrations", "err", err)
			os.Exit(1)
		}
	}
	interval, max := 500*time.Millisecond, 5000
	if strings.HasPrefix(where, "s3:") {
		interval, max = 30*time.Second, 20000 // fewer, larger objects
	}
	a := &archiver{arc: arc, watermarks: waveform.NewWatermarks(), interval: envDuration("FLUSH_INTERVAL", interval),
		flushMax: envInt("FLUSH_MAX", max)}
	slog.Info("archive", "backend", where, "flush_interval", a.interval, "flush_max", a.flushMax)

	dialer, err := kafkaconn.Dialer()
	if err != nil {
		slog.Error("kafka", "err", err)
		os.Exit(2)
	}
	reader := kafka.NewReader(kafka.ReaderConfig{
		Dialer:      dialer,
		Brokers:     strings.Split(env("KAFKA_BROKERS", "localhost:9092"), ","),
		GroupID:     group,
		Topic:       waveform.Topic,
		MinBytes:    1,
		MaxBytes:    10 << 20,
		StartOffset: kafka.FirstOffset,
	})
	defer reader.Close()

	loopDone := make(chan error, 1)
	go func() { loopDone <- a.run(ctx, reader) }()

	authStore, err := auth.FromEnv()
	if err != nil {
		slog.Error("load tokens", "err", err)
		os.Exit(1)
	}
	az, err := authz.FromEnv()
	if err != nil {
		slog.Error("authorization", "err", err)
		os.Exit(1)
	}
	// With the s3 backend the watermarks come from the shared index, so any replica answers for every stream.
	var marks *markCache
	if s3, ok := arc.(*archive.S3); ok {
		if _, ok := s3.Idx.(archive.MarkLister); ok {
			marks = &markCache{src: s3}
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/watermarks", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := az.Require(w, r, authStore, "wavearchive.archive.read", resname.Platform); !ok {
			return
		}
		streams := a.watermarks.Snapshot()
		if marks != nil {
			var err error
			if streams, err = marks.get(r.Context()); err != nil {
				http.Error(w, err.Error(), http.StatusServiceUnavailable)
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"hop": "archive", "archive": a.arc.Stats(), "streams": streams})
	})
	usage := &usageCache{arc: arc}
	mux.HandleFunc("GET /v1/usage", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := az.Require(w, r, authStore, "wavearchive.archive.read", resname.Platform); !ok {
			return
		}
		u, err := usage.get(r.Context())
		if err != nil {
			http.Error(w, err.Error(), http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(u)
	})
	srvErr := make(chan error, 1)
	go func() {
		srvErr <- server.RunWith(server.Options{Name: "wavearchive", Addr: server.Addr("WAVEARCHIVE_ADDR", ":8087"),
			Ready: []server.Check{{Name: "authz", Func: az.Ready}}}, mux)
	}()

	var loopErr error
	select {
	case loopErr = <-loopDone:
		// server.Run returns only on a signal, so do not wait for it after the loop fails.
		stop()
	case err := <-srvErr:
		stop()
		loopErr = <-loopDone
		if err != nil {
			slog.Error("status server", "err", err)
		}
	}
	if cerr := arc.Close(); cerr != nil && loopErr == nil {
		loopErr = cerr
	}
	if loopErr != nil && !errors.Is(loopErr, context.Canceled) {
		slog.Error("wavearchive stopped with error", "err", loopErr)
		os.Exit(1)
	}
	slog.Info("wavearchive stopped cleanly", "stats", arc.Stats())
}

// replicate copies the archive of every stream another region owns (home_region in the merged inventory) from that
// region's dataselect into this archive. Run hourly by the national region's CronJob.
func replicate(args []string) int {
	fs := flag.NewFlagSet("replicate", flag.ExitOnError)
	remotesPath := fs.String("remotes", "", `{"<region>": {"url", "token"}}, as for fdsnws`)
	ca := fs.String("ca", "", "CA for the regions' TLS certificates")
	registry := fs.String("registry", os.Getenv("INVENTORY_REGISTRY_URL"), "the registry whose inventory holds the federated regions' stations")
	only := fs.String("region", "", "only this region (default: every region in the remotes file)")
	lookback := fs.Duration("lookback", 7*24*time.Hour, "where a stream with no cursor starts")
	_ = fs.Parse(args)
	if *remotesPath == "" || *registry == "" {
		fs.Usage()
		return 2
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	arc, where, err := archive.FromEnv(ctx)
	if err != nil {
		slog.Error("open archive", "err", err)
		return 1
	}
	defer arc.Close()
	rem, err := fdsnws.LoadRemotes(*remotesPath, *ca)
	if err != nil {
		slog.Error("remotes", "err", err)
		return 1
	}
	inv, err := (&inventory.Client{URL: *registry, Token: os.Getenv("INVENTORY_REGISTRY_TOKEN")}).Fetch(ctx)
	if err != nil {
		slog.Error("inventory", "err", err)
		return 1
	}
	var cursors archive.Cursors = archive.FileCursors{Dir: server.Addr("ARCHIVE_DIR", ".state/archive")}
	if s3, ok := arc.(*archive.S3); ok {
		if objs, ok := s3.Objects.(*archive.S3Objects); ok {
			cursors = archive.ObjectCursors{Objects: objs}
		}
	}
	bySID := map[string][]string{}
	for _, n := range inv.Networks {
		for _, st := range n.Stations {
			if st.HomeRegion == "" || (*only != "" && st.HomeRegion != *only) {
				continue
			}
			for _, x := range st.Streams {
				if inventory.Sampled(x.Kind) || x.Kind == inventory.KindLog {
					bySID[st.HomeRegion] = append(bySID[st.HomeRegion], x.SID)
				}
			}
		}
	}
	code := 0
	for region, sids := range bySID {
		if _, ok := rem.Regions[region]; !ok {
			slog.Warn("no route to region; its streams are not replicated", "region", region)
			continue
		}
		r := &archive.Replicator{Store: arc, Fetch: rem.FetchRaw, Cursors: cursors, Lookback: *lookback}
		res, err := r.Run(ctx, region, dedupe(sids), time.Now().UTC())
		if err != nil {
			slog.Error("replication failed", "region", region, "err", err)
			code = 1
			continue
		}
		slog.Info("replicated", "region", region, "archive", where, "streams", res.Streams, "windows", res.Windows,
			"records", res.Records, "failed", len(res.Failed))
		for sid, why := range res.Failed {
			slog.Warn("stream not replicated this run; it resumes next run", "sid", sid, "reason", why)
		}
	}
	return code
}

func dedupe(xs []string) []string {
	seen := map[string]bool{}
	out := xs[:0]
	for _, x := range xs {
		if !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	return out
}

// compact rewrites closed days into one object per stream per day; run nightly.
func compact(args []string) int {
	fs := flag.NewFlagSet("compact", flag.ExitOnError)
	days := fs.Int("days", 3, "how many closed days to compact")
	_ = fs.Parse(args)
	ctx := context.Background()
	arc, where, err := archive.FromEnv(ctx)
	if err != nil {
		slog.Error("open archive", "err", err)
		return 1
	}
	s3, ok := arc.(*archive.S3)
	if !ok {
		slog.Info("compaction applies to the s3 backend only; nothing to do", "backend", where)
		return 0
	}
	// A day is closed once it ended more than a day ago, so late backfill has had time to arrive.
	last := time.Now().UTC().Truncate(24 * time.Hour).Add(-48 * time.Hour)
	for d := 0; d < *days; d++ {
		day := last.Add(-time.Duration(d) * 24 * time.Hour)
		st, err := s3.CompactDay(ctx, day)
		if err != nil {
			slog.Error("compaction failed", "day", day.Format("2006-01-02"), "err", err)
			return 1
		}
		slog.Info("compacted", "day", day.Format("2006-01-02"), "streams", st.Streams, "rewritten", st.Compacted,
			"objects_before", st.ObjectsBefore, "objects_deleted", st.ObjectsDeleted, "orphans_deleted", st.OrphansDeleted,
			"records", st.Records)
	}
	return 0
}

func reindex(args []string) int {
	fs := flag.NewFlagSet("reindex", flag.ExitOnError)
	from := fs.String("from", "", "first day, YYYY-MM-DD (default: the oldest)")
	to := fs.String("to", "", "last day, YYYY-MM-DD (default: the newest)")
	check := fs.Bool("check", false, "read and count, but write nothing")
	_ = fs.Parse(args)
	var o archive.ReindexOptions
	o.Check = *check
	for _, d := range []struct {
		s string
		t *time.Time
	}{{*from, &o.From}, {*to, &o.To}} {
		if d.s == "" {
			continue
		}
		t, err := time.Parse(time.DateOnly, d.s)
		if err != nil {
			slog.Error("not a day (YYYY-MM-DD)", "value", d.s)
			return 2
		}
		*d.t = t
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	arc, where, err := archive.FromEnv(ctx)
	if err != nil {
		slog.Error("open archive", "err", err)
		return 1
	}
	s3, ok := arc.(*archive.S3)
	if !ok {
		slog.Info("only the s3 backend has an index; nothing to do", "backend", where)
		return 0
	}
	if !o.Check {
		if err := prepareIndex(ctx, s3, os.Getenv("CLICKHOUSE_MIGRATE")); err != nil {
			slog.Error("archive index migrations", "err", err)
			return 1
		}
	}
	o.Progress = func(st archive.ReindexStats) {
		slog.Info("reindexing", "objects", st.Objects, "of", st.Listed, "records", st.Records)
	}
	st, err := s3.Reindex(ctx, o)
	for _, k := range st.Damaged {
		slog.Warn("object not readable to its end; its records up to there are indexed", "object", k)
	}
	if err != nil {
		slog.Error("reindex failed; run it again, it repeats nothing harmful", "objects", st.Objects, "err", err)
		return 1
	}
	slog.Info("reindexed", "archive", where, "objects", st.Objects, "records", st.Records, "damaged", len(st.Damaged),
		"written", !o.Check)
	if len(st.Damaged) > 0 {
		return 1
	}
	return 0
}

type observed struct {
	sid     string
	end     time.Time
	samples int
}

func (a *archiver) run(ctx context.Context, r *kafka.Reader) error {
	var pending []kafka.Message
	var records [][]byte
	var seen []observed
	last := time.Now()
	// flushOnce stores the batch, then commits its offsets. flush retries it, since Kafka connections drop and
	// storage stalls; Add is idempotent and offsets follow durability, so retries neither duplicate nor lose.
	var flushOnce func(fctx context.Context) error
	flush := func(fctx context.Context) error {
		backoff := 500 * time.Millisecond
		for attempt := 1; ; attempt++ {
			err := flushOnce(fctx)
			if err == nil || fctx.Err() != nil {
				return err
			}
			slog.Warn("archive flush failed; retrying", "attempt", attempt, "pending", len(pending), "err", err)
			select {
			case <-fctx.Done():
				return fctx.Err()
			case <-time.After(backoff):
			}
			backoff = min(2*backoff, 30*time.Second)
		}
	}
	flushOnce = func(fctx context.Context) error {
		last = time.Now()
		if len(pending) == 0 {
			return nil
		}
		if len(records) > 0 {
			if err := a.arc.Add(fctx, records); err != nil {
				return err // storage problem: keep the offsets; flush retries
			}
		}
		if err := r.CommitMessages(fctx, pending...); err != nil {
			return err
		}
		now := time.Now().UTC()
		for _, o := range seen {
			a.watermarks.Observe(o.sid, o.end, o.samples, now)
		}
		pending, records, seen = pending[:0], records[:0], seen[:0]
		return nil
	}
	for {
		wait := a.interval - time.Since(last)
		if wait < 10*time.Millisecond {
			wait = 10 * time.Millisecond
		}
		fetchCtx, cancel := context.WithTimeout(ctx, wait)
		msg, err := r.FetchMessage(fetchCtx)
		cancel()
		switch {
		case err == nil:
			pending = append(pending, msg)
			h, herr := mseed3.ParseHeader(msg.Value)
			if herr == nil && h.Length != len(msg.Value) {
				herr = mseed3.ErrInvalid
			}
			if herr == nil {
				_, herr = mseed3.ParseSID(h.SID)
			}
			if herr != nil {
				a.skipped++
				slog.Error("skipping invalid record", "offset", msg.Offset, "partition", msg.Partition, "err", herr)
				continue
			}
			records = append(records, msg.Value)
			n := h.SampleCount
			if h.Encoding == mseed3.EncodingText {
				n = 0
			}
			end := h.Start
			if h.SampleRate > 0 && n > 1 {
				end = h.Start.Add(mseed3.SampleOffset(n-1, h.SampleRate))
			}
			seen = append(seen, observed{h.SID, end, n})
			if len(pending) >= a.flushMax || time.Since(last) >= a.interval {
				if err := flush(ctx); err != nil {
					return err
				}
			}
		case errors.Is(err, context.DeadlineExceeded):
			if err := flush(ctx); err != nil {
				return err
			}
		case ctx.Err() != nil:
			drainCtx, cancelDrain := context.WithTimeout(context.Background(), 60*time.Second)
			ferr := flush(drainCtx)
			cancelDrain()
			return errors.Join(ctx.Err(), ferr)
		default:
			// The reader reconnects by itself; a fetch error is logged and the loop continues after a pause.
			slog.Warn("kafka fetch failed; retrying", "err", err)
			select {
			case <-ctx.Done():
			case <-time.After(time.Second):
			}
		}
	}
}

// prepareIndex retries until the index schema is ready, since in check mode the migration Job may still be running.
func prepareIndex(ctx context.Context, s3 *archive.S3, mode string) error {
	switch mode {
	case "", "auto", "check":
	default:
		return fmt.Errorf("CLICKHOUSE_MIGRATE: %q is not auto or check", mode)
	}
	backoff := 500 * time.Millisecond
	for attempt := 1; ; attempt++ {
		err := s3.PrepareIndex(ctx, mode)
		if err == nil {
			return nil
		}
		slog.Warn("archive index not ready; retrying", "attempt", attempt, "mode", mode, "err", err)
		select {
		case <-ctx.Done():
			return errors.Join(ctx.Err(), err)
		case <-time.After(backoff):
		}
		backoff = min(2*backoff, 10*time.Second)
	}
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func envInt(key string, def int) int {
	if v, err := strconv.Atoi(os.Getenv(key)); err == nil && v > 0 {
		return v
	}
	return def
}

func envDuration(key string, def time.Duration) time.Duration {
	if v, err := time.ParseDuration(os.Getenv(key)); err == nil && v > 0 {
		return v
	}
	return def
}
