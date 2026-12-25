package main

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	kafka "github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/platform/internal/kafkaconn"
	"github.com/openkaldera/kaldera/platform/internal/registry"
)

// EventsTopic carries registry changes. One partition keeps them in change-log order.
const EventsTopic = "resource.events.registry"

// kafkaSink publishes events to EventsTopic with acks from every in-sync replica.
type kafkaSink struct {
	brokers []string
	w       *kafka.Writer
}

func newKafkaSink(brokers []string) (*kafkaSink, error) {
	tr, err := kafkaconn.Transport()
	if err != nil {
		return nil, err
	}
	return &kafkaSink{brokers: brokers, w: &kafka.Writer{Transport: tr, Addr: kafka.TCP(brokers...), Topic: EventsTopic,
		Balancer: &kafka.LeastBytes{}, RequiredAcks: kafka.RequireAll, BatchTimeout: 10 * time.Millisecond,
		WriteTimeout: 15 * time.Second}}, nil
}

// Last reads the newest message on the topic.
func (k *kafkaSink) Last(ctx context.Context) (string, bool, error) {
	dialer, err := kafkaconn.Dialer()
	if err != nil {
		return "", false, err
	}
	conn, err := dialer.DialLeader(ctx, "tcp", k.brokers[0], EventsTopic, 0)
	if err != nil {
		return "", false, err
	}
	first, last, err := conn.ReadOffsets()
	conn.Close()
	if err != nil {
		return "", false, err
	}
	if last <= first {
		return "", false, nil
	}
	r := kafka.NewReader(kafka.ReaderConfig{Brokers: k.brokers, Topic: EventsTopic, Partition: 0, Dialer: dialer, MaxBytes: 2 << 20})
	defer r.Close()
	if err := r.SetOffset(last - 1); err != nil {
		return "", false, err
	}
	rctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	m, err := r.ReadMessage(rctx)
	if err != nil {
		return "", false, err
	}
	var e struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(m.Value, &e); err != nil || e.ID == "" {
		return "", false, errors.New("registry events: the newest message is not a CloudEvent")
	}
	return e.ID, true, nil
}

// Publish writes events in order, as CloudEvents structured JSON, keyed by subject.
func (k *kafkaSink) Publish(ctx context.Context, evs []registry.CloudEvent) error {
	msgs := make([]kafka.Message, 0, len(evs))
	for _, e := range evs {
		b, err := json.Marshal(e)
		if err != nil {
			return err
		}
		msgs = append(msgs, kafka.Message{Key: []byte(e.Subject), Value: b, Headers: []kafka.Header{
			{Key: "content-type", Value: []byte("application/cloudevents+json")}, {Key: "ce_type", Value: []byte(e.Type)}}})
	}
	return k.w.WriteMessages(ctx, msgs...)
}
