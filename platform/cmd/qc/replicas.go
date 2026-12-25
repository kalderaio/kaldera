package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	kafka "github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/platform/internal/qc"
)

// Every replica reads every partition from the same point and so computes the same minutes and flags, and any of
// them can answer /v1/qc/streams for all streams. Only the leader stores minutes: a follower keeps the last few, so
// that on taking over it stores what the old leader may not have (the table keeps one row per stream and minute).

// consumeAll reads every partition of topic, from the records that arrived at from onwards, until ctx ends.
func consumeAll(ctx context.Context, dialer *kafka.Dialer, brokers []string, topic string, from time.Time, handle func(kafka.Message)) error {
	var parts []kafka.Partition
	var err error
	for _, b := range brokers {
		if parts, err = dialer.LookupPartitions(ctx, "tcp", b, topic); err == nil {
			break
		}
	}
	if err != nil {
		return fmt.Errorf("partitions of %s: %w", topic, err)
	}
	if len(parts) == 0 {
		return fmt.Errorf("topic %s has no partitions", topic)
	}
	slog.Info("reading every partition", "topic", topic, "partitions", len(parts), "from", from)
	var wg sync.WaitGroup
	for _, p := range parts {
		wg.Add(1)
		go func(p int) {
			defer wg.Done()
			r := kafka.NewReader(kafka.ReaderConfig{Dialer: dialer, Brokers: brokers, Topic: topic, Partition: p, MinBytes: 1, MaxBytes: 10 << 20})
			defer r.Close()
			for ctx.Err() == nil {
				if err := r.SetOffsetAt(ctx, from); err == nil {
					break
				} else if ctx.Err() == nil {
					slog.Warn("kafka seek failed; retrying", "partition", p, "err", err)
					time.Sleep(time.Second)
				}
			}
			for {
				m, err := r.ReadMessage(ctx)
				if err != nil {
					if ctx.Err() != nil {
						return
					}
					slog.Warn("kafka read failed; retrying", "partition", p, "err", err) // the reader reconnects by itself
					time.Sleep(time.Second)
					continue
				}
				handle(m)
			}
		}(p.ID)
	}
	wg.Wait()
	return nil
}

type minuteStore interface {
	Insert(ctx context.Context, ms []qc.Minute) error
	InsertSOH(ctx context.Context, rs []qc.SOHReading) error
}

// writer stores the engine's finished minutes and state-of-health readings, from the leader only.
type writer struct {
	engine *qc.Engine
	store  minuteStore
	leader func() bool
	// keep is how much a follower holds back for a takeover; zero: the grace period plus 3 minutes.
	keep time.Duration

	pending    []qc.Minute
	pendingSOH []qc.SOHReading
	stored     atomic.Int64
	lastErr    atomic.Value
}

const maxPending = 100000

func (w *writer) tick(ctx context.Context, now time.Time) {
	w.pending = append(w.pending, w.engine.Finalize(now)...)
	w.pendingSOH = append(w.pendingSOH, w.engine.TakeSOHReadings()...)
	if !w.leader() {
		keep := w.keep
		if keep == 0 {
			keep = w.engine.Grace() + 3*time.Minute
		}
		w.pending = trim(w.pending, func(m qc.Minute) bool { return now.Sub(m.Minute) <= keep })
		w.pendingSOH = trim(w.pendingSOH, func(r qc.SOHReading) bool { return now.Sub(r.At) <= keep })
		w.lastErr.Store("")
		return
	}
	ictx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	err := w.store.Insert(ictx, w.pending)
	if err == nil {
		if err = w.store.InsertSOH(ictx, w.pendingSOH); err == nil {
			w.pendingSOH = w.pendingSOH[:0]
		} else if len(w.pendingSOH) > maxPending {
			w.pendingSOH = w.pendingSOH[len(w.pendingSOH)-maxPending:]
		}
	}
	if err != nil {
		w.lastErr.Store(err.Error())
		slog.Warn("store QC minutes; will retry", "pending", len(w.pending), "err", err)
		if len(w.pending) > maxPending {
			w.pending = w.pending[len(w.pending)-maxPending:] // bounded: ClickHouse down for hours loses the oldest
		}
		return
	}
	w.lastErr.Store("")
	w.stored.Add(int64(len(w.pending)))
	w.pending = w.pending[:0]
}

func (w *writer) ready(context.Context) error {
	if v, _ := w.lastErr.Load().(string); v != "" {
		return errors.New(v)
	}
	return nil
}

func trim[T any](xs []T, keep func(T) bool) []T {
	out := xs[:0]
	for _, x := range xs {
		if keep(x) {
			out = append(out, x)
		}
	}
	return out
}
