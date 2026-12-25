package main

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	kafka "github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/platform/internal/segments"
)

// postSegment takes one file of a segment stream: GNSS RINEX, a camera image, a spectrum.
//
//	POST /v1/segments:upload
//	X-Producer-Id      optional: the uploading device or application, which must be the caller
//	X-Segment-Sid      the stream, a segment kind in the inventory
//	X-Segment-Start    RFC 3339; X-Segment-End likewise
//	X-Content-SHA256   the file's hash; a mismatch is refused (400) and the agent resends
//	Content-Type       stored with the object
//
// 200 means the bytes are stored (content-addressed, so a resend stores nothing new) and the metadata record is in
// Kafka (segment.meta.v1). Anything else means nothing is acknowledged and the producer keeps the file.
func (h *handler) postSegment(w http.ResponseWriter, r *http.Request) {
	t, ok := h.producer(w, r)
	if !ok {
		return
	}
	if h.segStore == nil {
		http.Error(w, "segment storage not configured", http.StatusServiceUnavailable)
		return
	}
	sid := r.Header.Get("X-Segment-Sid")
	start, err1 := time.Parse(time.RFC3339Nano, r.Header.Get("X-Segment-Start"))
	end, err2 := time.Parse(time.RFC3339Nano, r.Header.Get("X-Segment-End"))
	if sid == "" || err1 != nil || err2 != nil || !end.After(start) {
		http.Error(w, "X-Segment-Sid, X-Segment-Start and X-Segment-End (RFC 3339, end after start) are required", http.StatusBadRequest)
		return
	}
	st, err := h.streams.Load().Find(sid, start)
	if err != nil || !inventory.Segmented(st.Kind) {
		http.Error(w, "unknown segment stream "+sid+" at "+start.Format(time.RFC3339), http.StatusUnprocessableEntity)
		return
	}
	if allowed, err := h.access.CheckToken(r.Context(), t, "ingest.streams.append", dataaccess.StreamID(sid)); err != nil || !allowed {
		forbidden(w, err)
		return
	}
	if limit := time.Duration(2*st.SegmentSeconds) * time.Second; end.Sub(start) > limit {
		http.Error(w, "a segment may span at most twice the stream's interval", http.StatusUnprocessableEntity)
		return
	}
	// Large files over a station link: allow time to read them, beyond the server's default request timeout.
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(30 * time.Minute))
	ct := r.Header.Get("Content-Type")
	if ct == "" {
		ct = "application/octet-stream"
	}
	rec, err := segments.Receive(r.Context(), h.segStore, sid, start, r.Header.Get("X-Content-SHA256"), ct,
		http.MaxBytesReader(w, r.Body, segments.MaxBytes))
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	meta := wire.Segment{SID: sid, Start: start.UTC(), End: end.UTC(), Format: st.Format, Size: rec.Size, SHA256: rec.SHA256,
		Key: rec.Key, Producer: t.Subject, ReceivedAt: time.Now().UTC()}
	b, _ := json.Marshal(meta)
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := h.segMeta.WriteMessages(ctx, kafka.Message{Key: []byte(sid), Value: b}); err != nil {
		http.Error(w, "could not publish the segment record; resend", http.StatusServiceUnavailable)
		return
	}
	writeJSON(w, map[string]any{"sha256": rec.SHA256, "key": rec.Key, "size": rec.Size, "new": rec.New})
}
