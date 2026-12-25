package seedlink

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Live limits.
const (
	LiveMaxStreams  = 48               // streams per connection; about 30 kB/s of JSON at 100 Hz
	LiveMaxBackfill = 10 * time.Minute // how far back a connection may start
	liveHeartbeat   = 15 * time.Second
	liveWriteWait   = 30 * time.Second // a client that cannot take one event in this long is dropped
)

// LiveRecord is one event of the live feed: the samples of one stored record.
type LiveRecord struct {
	Seq        uint64    `json:"seq"`
	SID        string    `json:"sid"`
	Start      time.Time `json:"start"`
	SampleRate float64   `json:"sample_rate"`
	Samples    []int32   `json:"samples"`
}

// LiveHandler serves the same realtime records as SeedLink to browsers, as Server-Sent Events over HTTP
// A browser cannot open a SeedLink TCP connection, and EventSource cannot send a bearer
// token, so clients read the stream with fetch:
//
//	GET /v1/live?sid=FDSN:XX_ST01__H_H_Z&sid=...&backfill=60
//	Authorization: Bearer <token>
//
// sid        1 to LiveMaxStreams FDSN source identifiers; the token must be able to read every one
// backfill   seconds of recent data to send first, at most LiveMaxBackfill (default 0: only new records)
//
// Events:
//
//	event: record   data: LiveRecord JSON
//	event: lost     data: {"packets":N}   the client fell behind the ring; the view has a gap
//	: ping          every 15 s, so proxies keep the connection open
//
// The feed ends when the token can no longer read one of its streams, which canRead re-evaluates over the session.
//
// authorize returns which streams the request's token may read. When the request may not go on (not authenticated,
// or the authorization service unavailable), it writes the response and returns false.
func LiveHandler(ring *Ring, authorize func(w http.ResponseWriter, r *http.Request) (canRead func(sid string) bool, ok bool)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		canRead, ok := authorize(w, r)
		if !ok {
			return
		}
		sids := r.URL.Query()["sid"]
		if len(sids) == 0 || len(sids) > LiveMaxStreams {
			http.Error(w, fmt.Sprintf("give 1 to %d sid parameters", LiveMaxStreams), http.StatusBadRequest)
			return
		}
		want := make(map[string]bool, len(sids))
		for _, sid := range sids {
			if _, err := mseed3.ParseSID(sid); err != nil {
				http.Error(w, "bad sid "+strconv.Quote(sid), http.StatusBadRequest)
				return
			}
			if !canRead(sid) {
				// The same answer as for a stream that does not exist would hide less than it seems: the
				// stream list is readable elsewhere. Say what is wrong.
				http.Error(w, "the token may not read "+sid, http.StatusForbidden)
				return
			}
			want[sid] = true
		}
		var backfill time.Duration
		if v := r.URL.Query().Get("backfill"); v != "" {
			s, err := strconv.Atoi(v)
			if err != nil || s < 0 || time.Duration(s)*time.Second > LiveMaxBackfill {
				http.Error(w, fmt.Sprintf("backfill must be 0 to %d seconds", int(LiveMaxBackfill.Seconds())), http.StatusBadRequest)
				return
			}
			backfill = time.Duration(s) * time.Second
		}

		rc := http.NewResponseController(w)
		h := w.Header()
		h.Set("Content-Type", "text/event-stream")
		h.Set("Cache-Control", "no-store")
		h.Set("X-Accel-Buffering", "no") // nginx and ingress controllers: do not buffer the stream
		w.WriteHeader(http.StatusOK)

		write := func(b []byte) bool {
			_ = rc.SetWriteDeadline(time.Now().Add(liveWriteWait))
			if _, err := w.Write(b); err != nil {
				return false
			}
			return rc.Flush() == nil
		}
		if !write([]byte(": kaldera live\n\n")) {
			return
		}

		_, pos := ring.Bounds()
		if backfill > 0 {
			pos = ring.StartTime(time.Now().Add(-backfill))
		}
		for {
			pkt, nextPos, lost, got, open := ring.NextWait(pos, r.Context().Done(), liveHeartbeat)
			if !open {
				return
			}
			if !got {
				if !write([]byte(": ping\n\n")) {
					return
				}
				continue
			}
			pos = nextPos
			if lost > 0 && !write([]byte(fmt.Sprintf("event: lost\ndata: {\"packets\":%d}\n\n", lost))) {
				return
			}
			if pkt.V3 == nil || !want[pkt.SID] {
				continue
			}
			if !canRead(pkt.SID) {
				return
			}
			rec, _, err := mseed3.Decode(pkt.V3)
			if err != nil || len(rec.Samples) == 0 {
				continue
			}
			b, _ := json.Marshal(LiveRecord{Seq: pkt.Abs, SID: rec.SID, Start: rec.Start.UTC(), SampleRate: rec.SampleRate,
				Samples: rec.Samples})
			msg := make([]byte, 0, len(b)+24)
			msg = append(msg, "event: record\ndata: "...)
			msg = append(msg, b...)
			msg = append(msg, "\n\n"...)
			if !write(msg) {
				return
			}
		}
	}
}
