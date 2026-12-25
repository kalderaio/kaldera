package main

import (
	"context"
	"log/slog"
	"os"
	"strings"
	"time"

	kafka "github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/platform/internal/kafkaconn"
	"github.com/openkaldera/kaldera/platform/internal/kafkastats"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

// startStreams samples Kafka every STREAMS_INTERVAL into a history. Nil when KAFKA_BROKERS is unset.
func startStreams(ctx context.Context) *kafkastats.History {
	brokers := os.Getenv("KAFKA_BROKERS")
	if brokers == "" {
		slog.Info("KAFKA_BROKERS not set: /v1/streams reports Kafka as not configured")
		return nil
	}
	transport, err := kafkaconn.Transport()
	must(err)
	interval, err := time.ParseDuration(server.Addr("STREAMS_INTERVAL", "15s"))
	if err != nil || interval < 5*time.Second {
		interval = 15 * time.Second
	}
	col := &kafkastats.Collector{Client: &kafka.Client{Addr: kafka.TCP(strings.Split(brokers, ",")...), Transport: transport, Timeout: 10 * time.Second}}
	h := &kafkastats.History{Interval: interval}
	go func() {
		for {
			cctx, cancel := context.WithTimeout(ctx, interval)
			s, err := col.Sample(cctx, time.Now().UTC())
			cancel()
			if err != nil {
				slog.Warn("kafka sample failed", "err", err)
				h.Fail(time.Now().UTC(), err)
			} else {
				h.Add(s)
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(interval):
			}
		}
	}()
	return h
}
