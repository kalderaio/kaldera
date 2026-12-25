package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"time"

	kafka "github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
)

// indexSegments copies segment records (segment.meta.v1) into segment_index, committing offsets only after
// ClickHouse accepted the rows (at least once; the table collapses repeats).
func indexSegments(ctx context.Context, ch *clickhouse.Client, r *kafka.Reader) error {
	for {
		fctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		var msgs []kafka.Message
		for len(msgs) < 500 {
			m, err := r.FetchMessage(fctx)
			if err != nil {
				break
			}
			msgs = append(msgs, m)
		}
		cancel()
		if ctx.Err() != nil {
			return nil
		}
		if len(msgs) == 0 {
			continue
		}
		var rows bytes.Buffer
		enc := json.NewEncoder(&rows)
		for _, m := range msgs {
			var s wire.Segment
			if err := json.Unmarshal(m.Value, &s); err != nil || s.SID == "" {
				slog.Warn("projector: skipping a segment record that does not decode", "offset", m.Offset)
				continue
			}
			_ = enc.Encode(map[string]any{"sid": s.SID, "start": s.Start.UTC().Format("2006-01-02 15:04:05.000"),
				"end": s.End.UTC().Format("2006-01-02 15:04:05.000"), "format": s.Format, "size": s.Size, "sha256": s.SHA256,
				"key": s.Key, "producer": s.Producer, "received_at": s.ReceivedAt.UTC().Format("2006-01-02 15:04:05.000")})
		}
		for attempt := 0; rows.Len() > 0; attempt++ {
			err := ch.InsertJSONEachRow(ctx, "segment_index", rows.Bytes())
			if err == nil {
				break
			}
			slog.Warn("projector: segment index insert failed; retrying", "err", err)
			select {
			case <-ctx.Done():
				return nil
			case <-time.After(backoff(attempt)):
			}
		}
		if err := r.CommitMessages(ctx, msgs...); err != nil && ctx.Err() == nil {
			// The rows are in; an uncommitted batch is only replayed into a table that collapses it.
			slog.Warn("projector: segment commit failed; the batch may be replayed", "err", err)
		}
	}
}
