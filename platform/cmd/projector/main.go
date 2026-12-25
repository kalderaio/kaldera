// Command projector reads telemetry from Kafka and writes it to ClickHouse.
//
//	projector                  run
//	projector migrate up       apply pending ClickHouse migrations and exit (the Kubernetes migration Job)
//	projector migrate status   print applied and pending migrations
//	projector migrate check    exit 1 if migrations are pending or an applied one changed
//
// Replicas share the consumer groups projector and projector-segments, so Kafka divides the partitions among them.
//
// Delivery is at-least-once: offsets are committed only after ClickHouse accepts the rows, and the observations
// table (ReplacingMergeTree keyed on station, channel and seq) removes replayed duplicates.
//
// Environment:
//
//	KAFKA_BROKERS     default localhost:9092
//	CLICKHOUSE_URL    default http://localhost:18123
//	CLICKHOUSE_USER   default kaldera
//	CLICKHOUSE_PASSWORD (dev only)
//	CLICKHOUSE_MIGRATE auto (default: apply migrations at start) or check (wait until the migration Job applied them)
//	PROJECTOR_ADDR    health endpoint, default :8086
//	FLUSH_MAX         rows per insert, default 2000
//	FLUSH_INTERVAL    default 500ms
//
// "projector retention" brings the ClickHouse tables' TTLs (cold volume, deletion) to the retention policy and exits:
// the defaults in internal/clickhouse, overridden by RETENTION_COLD_DAYS and RETENTION_DELETE_DAYS (table=days,...).
package main

import (
	"context"
	"encoding/json"
	"errors"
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

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
	"github.com/openkaldera/kaldera/platform/internal/kafkaconn"
	"github.com/openkaldera/kaldera/platform/internal/segments"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/telemetry"
)

const group = "projector"

type projector struct {
	ch       *clickhouse.Client
	migrate  string
	flushMax int
	interval time.Duration
}

func main() {
	server.SetupLogging("projector")
	if len(os.Args) > 1 && os.Args[1] == "retention" {
		os.Exit(retention())
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	ch := clickhouse.New(env("CLICKHOUSE_URL", "http://localhost:18123"),
		env("CLICKHOUSE_USER", "kaldera"), chPassword())
	if len(os.Args) > 1 {
		if os.Args[1] != "migrate" || len(os.Args) != 3 {
			fmt.Fprintln(os.Stderr, "usage: projector [migrate up|status|check | retention]")
			os.Exit(2)
		}
		os.Exit(ch.MigrateCommand(ctx, os.Args[2], os.Stdout))
	}
	p := &projector{
		ch:       ch,
		migrate:  os.Getenv("CLICKHOUSE_MIGRATE"),
		flushMax: envInt("FLUSH_MAX", 2000),
		interval: envDuration("FLUSH_INTERVAL", 500*time.Millisecond),
	}

	brokers := strings.Split(env("KAFKA_BROKERS", "localhost:9092"), ",")
	dialer, err := kafkaconn.Dialer()
	if err != nil {
		slog.Error("kafka", "err", err)
		os.Exit(2)
	}
	reader := kafka.NewReader(kafka.ReaderConfig{
		Dialer:      dialer,
		Brokers:     brokers,
		GroupID:     group,
		Topic:       telemetry.TopicTelemetry,
		MinBytes:    1,
		MaxBytes:    10 << 20,
		StartOffset: kafka.FirstOffset,
	})
	defer reader.Close()

	loopDone := make(chan error, 1)
	go func() { loopDone <- p.run(ctx, reader) }()

	// Segment records into segment_index, as their own consumer group.
	segReader := kafka.NewReader(kafka.ReaderConfig{Dialer: dialer, Brokers: brokers, GroupID: group + "-segments",
		Topic: segments.Topic, MinBytes: 1, MaxBytes: 10 << 20, StartOffset: kafka.FirstOffset})
	defer segReader.Close()
	go func() {
		if err := indexSegments(ctx, ch, segReader); err != nil {
			slog.Error("segment indexing stopped", "err", err)
		}
	}()

	// Health server. It returns when the process gets SIGTERM, and the loop stops at the same time.
	srvErr := server.Run("projector", server.Addr("PROJECTOR_ADDR", ":8086"), http.NewServeMux())
	stop()
	loopErr := <-loopDone
	if srvErr != nil {
		slog.Error("health server", "err", srvErr)
	}
	if loopErr != nil && !errors.Is(loopErr, context.Canceled) {
		slog.Error("projector stopped with error", "err", loopErr)
		os.Exit(1)
	}
	slog.Info("projector stopped cleanly")
}

func (p *projector) run(ctx context.Context, r *kafka.Reader) error {
	if err := p.ensureSchema(ctx); err != nil {
		return err
	}
	var pending []kafka.Message
	var rows []byte
	var nRows int

	flush := func() error {
		if nRows == 0 {
			return nil
		}
		if err := p.insertWithRetry(ctx, rows); err != nil {
			return err
		}
		// Rows are in ClickHouse; a failed commit is retried (a crash here would only replay rows the table
		// collapses, but stopping the projector for a dropped connection is worse).
		for attempt := 0; ; attempt++ {
			err := r.CommitMessages(ctx, pending...)
			if err == nil {
				break
			}
			if ctx.Err() != nil {
				return err
			}
			slog.Warn("projector: commit failed; retrying", "err", err)
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(backoff(attempt)):
			}
		}
		slog.Debug("flushed", "rows", nRows)
		pending, rows, nRows = pending[:0], rows[:0], 0
		return nil
	}

	for {
		fetchCtx, cancel := context.WithTimeout(ctx, p.interval)
		msg, err := r.FetchMessage(fetchCtx)
		cancel()

		switch {
		case err == nil:
			var o wire.Observation
			if jerr := json.Unmarshal(msg.Value, &o); jerr != nil {
				// Ingest validated the JSON before publishing, so this is not expected. Log it and move on.
				slog.Error("skipping undecodable message", "offset", msg.Offset, "err", jerr)
				pending = append(pending, msg)
				continue
			}
			row, _ := telemetry.MarshalRow(o)
			rows = append(append(rows, row...), '\n')
			nRows++
			pending = append(pending, msg)
			if nRows >= p.flushMax {
				if err := flush(); err != nil {
					return err
				}
			}
		case errors.Is(err, context.DeadlineExceeded):
			if err := flush(); err != nil {
				return err
			}
		case ctx.Err() != nil:
			// Shutting down: flush what was fetched, using a fresh context so the insert can finish.
			var ferr error
			if nRows > 0 {
				drainCtx, cancelDrain := context.WithTimeout(context.Background(), 30*time.Second)
				ferr = p.insertWithRetry(drainCtx, rows)
				if ferr == nil {
					ferr = r.CommitMessages(drainCtx, pending...)
				}
				cancelDrain()
			}
			return errors.Join(ctx.Err(), ferr)
		default:
			slog.Warn("projector: fetch failed; retrying", "err", err) // the reader reconnects by itself
			select {
			case <-ctx.Done():
			case <-time.After(time.Second):
			}
		}
	}
}

func (p *projector) ensureSchema(ctx context.Context) error {
	for attempt := 1; ; attempt++ {
		err := p.ch.PrepareSchema(ctx, p.migrate)
		if err == nil {
			return nil
		}
		slog.Warn("clickhouse schema not ready; retrying", "attempt", attempt, "err", err)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(backoff(attempt)):
		}
	}
}

// insertWithRetry retries until the insert succeeds or ctx ends.
func (p *projector) insertWithRetry(ctx context.Context, rows []byte) error {
	for attempt := 1; ; attempt++ {
		err := p.ch.InsertJSONEachRow(ctx, "observations", rows)
		if err == nil {
			return nil
		}
		slog.Warn("insert failed; retrying", "attempt", attempt, "err", err)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(backoff(attempt)):
		}
	}
}

func backoff(attempt int) time.Duration {
	d := time.Duration(attempt) * 500 * time.Millisecond
	if d > 10*time.Second {
		d = 10 * time.Second
	}
	return d
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func envInt(key string, def int) int {
	v := os.Getenv(key)
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		slog.Error("bad integer", "key", key)
		os.Exit(2)
	}
	return n
}

func envDuration(key string, def time.Duration) time.Duration {
	v := os.Getenv(key)
	if v == "" {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		slog.Error("bad duration", "key", key)
		os.Exit(2)
	}
	return d
}

// chPassword returns CLICKHOUSE_PASSWORD, defaulting to the local development password outside production.
func retention() int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	rs, err := clickhouse.RetentionFromEnv(os.Getenv("RETENTION_COLD_DAYS"), os.Getenv("RETENTION_DELETE_DAYS"))
	if err != nil {
		slog.Error("retention policy", "err", err)
		return 2
	}
	ch := clickhouse.New(env("CLICKHOUSE_URL", "http://localhost:18123"), env("CLICKHOUSE_USER", "kaldera"), chPassword())
	if err := ch.CheckSchema(ctx); err != nil {
		slog.Error("retention needs the current schema; apply the migrations first", "err", err)
		return 1
	}
	changed, err := clickhouse.ApplyRetention(ctx, ch, rs)
	if err != nil {
		slog.Error("retention failed", "err", err)
		return 1
	}
	slog.Info("retention up to date", "changed", changed)
	return 0
}

func chPassword() string {
	pw := env("CLICKHOUSE_PASSWORD", "kaldera-dev")
	if err := server.RefuseDevSecret("CLICKHOUSE_PASSWORD", pw); err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(2)
	}
	return pw
}
