package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"sort"
	"time"

	kafka "github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/platform/internal/kafkaconn"
	"github.com/openkaldera/kaldera/platform/internal/registry"
)

// replicator follows every "<region>.resource.events.registry" topic MirrorMaker 2 writes here, from the
// offset stored with each region's copy, and applies the events in batches. New regions are found every 5 minutes.
type replicator struct {
	brokers []string
	store   registry.ReplicaStore
	leader  func(ctx context.Context) (func(), error)
}

func (rp *replicator) run(ctx context.Context) {
	for ctx.Err() == nil {
		if err := rp.lead(ctx); err != nil && ctx.Err() == nil {
			slog.Warn("region replication stopped; retrying", "err", err)
		}
		select {
		case <-ctx.Done():
		case <-time.After(10 * time.Second):
		}
	}
}

func (rp *replicator) lead(ctx context.Context) error {
	if rp.leader != nil {
		release, err := rp.leader(ctx)
		if err != nil {
			return err
		}
		defer release()
	}
	running := map[string]context.CancelFunc{}
	defer func() {
		for _, c := range running {
			c()
		}
	}()
	errc := make(chan error, 1)
	t := time.NewTicker(5 * time.Minute)
	defer t.Stop()
	for {
		topics, err := rp.topics(ctx)
		if err != nil {
			return err
		}
		for _, topic := range topics {
			if _, ok := running[topic]; ok {
				continue
			}
			tctx, cancel := context.WithCancel(ctx)
			running[topic] = cancel
			slog.Info("following region", "region", registry.RegionOfTopic(topic), "topic", topic)
			go func(topic string) {
				if err := rp.follow(tctx, topic); err != nil && tctx.Err() == nil {
					select {
					case errc <- err:
					default:
					}
				}
			}(topic)
		}
		select {
		case <-ctx.Done():
			return nil
		case err := <-errc:
			return err
		case <-t.C:
		}
	}
}

func (rp *replicator) topics(ctx context.Context) ([]string, error) {
	dialer, err := kafkaconn.Dialer()
	if err != nil {
		return nil, err
	}
	conn, err := dialer.DialContext(ctx, "tcp", rp.brokers[0])
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	parts, err := conn.ReadPartitions()
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var out []string
	for _, p := range parts {
		if registry.RegionOfTopic(p.Topic) != "" && !seen[p.Topic] {
			seen[p.Topic] = true
			out = append(out, p.Topic)
		}
	}
	sort.Strings(out)
	return out, nil
}

// follow applies one region's topic from its stored offset; batches commit with the offset after them.
func (rp *replicator) follow(ctx context.Context, topic string) error {
	region := registry.RegionOfTopic(topic)
	var offset int64
	states, err := rp.store.Regions(ctx)
	if err != nil {
		return err
	}
	for _, s := range states {
		if s.Region == region {
			offset = s.Offset
		}
	}
	dialer, err := kafkaconn.Dialer()
	if err != nil {
		return err
	}
	r := kafka.NewReader(kafka.ReaderConfig{Brokers: rp.brokers, Topic: topic, Partition: 0, Dialer: dialer, MaxBytes: 10 << 20})
	defer r.Close()
	if err := r.SetOffset(offset); err != nil {
		return err
	}
	for {
		var batch []registry.CloudEvent
		next := offset
		wctx, cancel := context.WithTimeout(ctx, time.Second)
		for len(batch) < 500 {
			m, err := r.ReadMessage(wctx)
			if err != nil {
				break
			}
			next = m.Offset + 1
			var e registry.CloudEvent
			if err := json.Unmarshal(m.Value, &e); err != nil || e.ID == "" {
				slog.Warn("skipping a message that is not a registry event", "topic", topic, "offset", m.Offset)
				continue
			}
			batch = append(batch, e)
		}
		cancel()
		if ctx.Err() != nil {
			return nil
		}
		if next == offset {
			continue
		}
		if err := rp.store.Apply(ctx, region, batch, next); err != nil {
			return err
		}
		offset = next
	}
}
