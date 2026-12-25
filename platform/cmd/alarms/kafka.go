package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"time"

	"github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/platform/internal/alarms"
	"github.com/openkaldera/kaldera/platform/internal/kafkaconn"
)

const alertTopic = "alert.activity.v1"

// consumeAlerts follows the events service's activity-alert transitions in a consumer group, committing each message
// once it is applied; a message that cannot be applied is retried.
func consumeAlerts(ctx context.Context, svc *alarms.Service, brokers []string, group string) {
	dialer, err := kafkaconn.Dialer()
	if err != nil {
		slog.Error("alarms: kafka", "err", err)
		return
	}
	r := kafka.NewReader(kafka.ReaderConfig{Brokers: brokers, GroupID: group, Topic: alertTopic, Dialer: dialer, MaxBytes: 4 << 20,
		StartOffset: kafka.LastOffset, CommitInterval: 0})
	defer r.Close()
	for {
		m, err := r.FetchMessage(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			slog.Warn("alarms: kafka fetch", "err", err)
			time.Sleep(5 * time.Second)
			continue
		}
		var ev struct {
			Type string          `json:"type"`
			Data json.RawMessage `json:"data"`
		}
		var a alarms.EventAlert
		if json.Unmarshal(m.Value, &ev) != nil || json.Unmarshal(ev.Data, &a) != nil || a.ID == "" {
			slog.Warn("alarms: skipping a message that is not an alert transition", "offset", m.Offset)
			_ = r.CommitMessages(ctx, m)
			continue
		}
		what := ev.Type[strings.LastIndex(ev.Type, ".")+1:]
		for ctx.Err() == nil {
			if err := svc.EventTransition(ctx, what, a); err == nil {
				break
			} else {
				slog.Warn("alarms: applying an alert transition", "alert", a.ID, "err", err)
				time.Sleep(5 * time.Second)
			}
		}
		if err := r.CommitMessages(ctx, m); err != nil && ctx.Err() == nil {
			slog.Warn("alarms: kafka commit", "err", err)
		}
	}
}
