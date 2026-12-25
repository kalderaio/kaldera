// Command ingest accepts observation batches from station agents and publishes them to Kafka.
//
// A 200 response means every item was written to Kafka with acks=all, or dead-lettered. Any failure to write
// returns 503 and the agent keeps the batch.
//
// Environment:
//
//	INGEST_ADDR       default :8081
//	KAFKA_BROKERS     comma-separated, default localhost:9092
//	TOKENS_FILE       default deploy/local/config/tokens.json, development only
//	STATIONS_REGISTRY_URL, STATIONS_REGISTRY_TOKEN  required: the stations (internal/stations)
//	INVENTORY_REGISTRY_URL, INVENTORY_REGISTRY_TOKEN   the registry's stream inventory, for waveform and segment
//	                  uploads (required in production)
//	SEGMENTS_BACKEND  dir (default, SEGMENTS_DIR) or s3 (S3_*): where POST /v1/segments:upload files go
//	INGEST_MTLS_ADDR, INGEST_TLS_CERT, INGEST_TLS_KEY, INGEST_CLIENT_CA  optional device mTLS listener
//	AUTH_CERT_ONLY_DEVICES  e.g. gw-*: these devices must use the mTLS listener
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE  the authorization service (internal/authz)
//
// POST /v1/waveforms:upload takes concatenated miniSEED 3 records from a gateway; 200 means every record is in Kafka
// (waveform.mseed.v1, keyed by FDSN SID) or dead-lettered. A record of a stream the uploader may not write is
// dead-lettered. GET /v1/waveforms/watermarks shows per-stream accounting for this hop.
//
// The producer of an upload is the caller's principal: a station agent or gateway (device:<id>) or an application
// (service:<name>). X-Producer-Id (or X-Gateway-Id), when sent, must name it.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"time"

	kafka "github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/ingest"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/platform/internal/kafkaconn"
	"github.com/openkaldera/kaldera/platform/internal/segments"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/platform/internal/stations"
	"github.com/openkaldera/kaldera/platform/internal/telemetry"
	"github.com/openkaldera/kaldera/platform/internal/waveform"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

const maxBodyBytes = 8 << 20

type handler struct {
	auth      *auth.Store
	authz     *authz.Authorizer
	access    *dataaccess.Lists
	reg       *stations.Registry
	telemetry *kafka.Writer
	dlq       *kafka.Writer

	streams    atomic.Pointer[inventory.Index] // nil when no inventory is configured; replaced when the file changes
	wave       *kafka.Writer
	waveDLQ    *kafka.Writer
	watermarks *waveform.Watermarks

	segStore segments.Store // nil when segment storage is not configured
	segMeta  *kafka.Writer
}

func main() {
	server.SetupLogging("ingest")

	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)
	reg, err := stations.FromEnv(context.Background())
	must(err)

	brokers := strings.Split(env("KAFKA_BROKERS", "localhost:9092"), ",")
	h := &handler{
		auth:      authStore,
		authz:     az,
		access:    dataaccess.New(az),
		reg:       reg,
		telemetry: newWriter(brokers, telemetry.TopicTelemetry),
		dlq:       newWriter(brokers, telemetry.TopicDLQ),

		wave:       newWriter(brokers, waveform.Topic),
		waveDLQ:    newWriter(brokers, waveform.TopicDeadLetter),
		watermarks: waveform.NewWatermarks(),
	}
	// Until the registry's inventory is read, waveform uploads are refused and gateways keep them.
	if err := inventory.FollowFromEnv(context.Background(), func(inv *inventory.Inventory) {
		h.streams.Store(inventory.NewIndex(inv))
	}); err != nil {
		if server.Production() {
			slog.Error("fatal", "err", err)
			os.Exit(2)
		}
		slog.Warn("no stream inventory: waveform and segment uploads are refused", "err", err)
	}

	if st, where, err := segments.FromEnv(context.Background()); err != nil {
		slog.Warn("segment storage unavailable; segment uploads are refused", "err", err)
	} else {
		h.segStore, h.segMeta = st, newWriter(brokers, segments.Topic)
		slog.Info("segment storage", "store", where)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/batches", h.postBatch)
	mux.HandleFunc("POST /v1/segments:upload", h.postSegment)
	mux.HandleFunc("POST /v1/waveforms:upload", h.postWaveforms)
	mux.HandleFunc("POST /v1/streams:append", h.postAppend)
	mux.HandleFunc("GET /v1/waveforms/watermarks", h.getWatermarks)
	tlsAddr, tlsCfg, err := server.DeviceTLSFromEnv("INGEST")
	must(err)
	err = server.RunWith(server.Options{Name: "ingest", Addr: server.Addr("INGEST_ADDR", ":8081"), TLSAddr: tlsAddr, TLS: tlsCfg,
		Ready: []server.Check{{Name: "authz", Func: az.Ready}}}, mux)
	_ = h.telemetry.Close()
	_ = h.dlq.Close()
	_ = h.wave.Close()
	_ = h.waveDLQ.Close()
	must(err)
}

func (h *handler) postBatch(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	var b wire.Batch
	if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
		http.Error(w, "bad batch: "+err.Error(), http.StatusBadRequest)
		return
	}
	// Authorize before revealing whether the station exists.
	t, ok := h.auth.Require(w, r, func(auth.Token) bool { return true })
	if !ok {
		return
	}
	if allowed, err := h.access.CheckToken(r.Context(), t, "ingest.batches.create", b.StationID); err != nil || !allowed {
		forbidden(w, err)
		return
	}
	if _, ok := h.reg.Get(b.StationID); !ok {
		http.Error(w, "unknown station", http.StatusNotFound)
		return
	}

	now := time.Now()
	res, err := ingest.Validate(b, h.reg, now)
	switch {
	case errors.Is(err, ingest.ErrEmptyStation), errors.Is(err, ingest.ErrTooLarge):
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	case err != nil:
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	// Dead letters go first. If they cannot be stored, nothing is acknowledged and the agent retries.
	if len(res.Invalid) > 0 {
		msgs := make([]kafka.Message, 0, len(res.Invalid))
		for _, d := range res.Invalid {
			v, err := telemetry.MarshalDeadLetter(d)
			if err != nil {
				http.Error(w, "dead letter encode failed", http.StatusInternalServerError)
				return
			}
			msgs = append(msgs, kafka.Message{Key: []byte(b.StationID), Value: v})
		}
		if err := h.dlq.WriteMessages(ctx, msgs...); err != nil {
			slog.Error("dlq write failed", "station", b.StationID, "err", err)
			http.Error(w, "dead-letter store unavailable", http.StatusServiceUnavailable)
			return
		}
	}

	if len(res.Valid) > 0 {
		msgs := make([]kafka.Message, 0, len(res.Valid))
		for _, o := range res.Valid {
			v, _ := json.Marshal(o)
			msgs = append(msgs, kafka.Message{Key: []byte(b.StationID), Value: v})
		}
		if err := h.telemetry.WriteMessages(ctx, msgs...); err != nil {
			slog.Error("telemetry write failed", "station", b.StationID, "err", err)
			http.Error(w, "event stream unavailable", http.StatusServiceUnavailable)
			return
		}
	}

	writeJSON(w, wire.BatchResult{Accepted: len(res.Valid), Rejected: len(res.Invalid)})
}

// producer authenticates an upload and returns its producer: the caller's device id or service name. A producer
// header that names someone else is refused.
func (h *handler) producer(w http.ResponseWriter, r *http.Request) (auth.Token, bool) {
	id := r.Header.Get("X-Producer-Id")
	if id == "" {
		id = r.Header.Get("X-Gateway-Id")
	}
	t, ok := h.auth.Require(w, r, func(t auth.Token) bool {
		return (t.Kind == signedtoken.KindDevice || t.Kind == signedtoken.KindService) && (id == "" || id == t.Subject)
	})
	if !ok {
		return t, false
	}
	if h.streams.Load() == nil {
		http.Error(w, "stream inventory not loaded", http.StatusServiceUnavailable)
		return t, false
	}
	return t, true
}

// forbidden answers a denied check: 503 when the authorization service could not answer, so the producer keeps
// its data and retries, and 403 otherwise.
func forbidden(w http.ResponseWriter, err error) {
	if err != nil {
		dataaccess.Unavailable(w, err)
		return
	}
	http.Error(w, "forbidden", http.StatusForbidden)
}

func (h *handler) postWaveforms(w http.ResponseWriter, r *http.Request) {
	t, ok := h.producer(w, r)
	if !ok {
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, waveform.MaxUploadBytes))
	if err != nil {
		http.Error(w, "read body: "+err.Error(), http.StatusRequestEntityTooLarge)
		return
	}
	h.publishRecords(w, r, t, body)
}

// appendReq is a derived series from an application, such as RSAM. Samples are integers at a fixed rate.
type appendReq struct {
	SID        string    `json:"sid"`
	Start      time.Time `json:"start"`
	SampleRate float64   `json:"sample_rate"`
	Samples    []int32   `json:"samples"`
}

// postAppend lets applications publish derived streams without a miniSEED library: the platform encodes the
// series as miniSEED 3 and it takes the same path as gateway uploads. The encoding is deterministic, so a retry
// of the same series is stored once.
func (h *handler) postAppend(w http.ResponseWriter, r *http.Request) {
	t, ok := h.producer(w, r)
	if !ok {
		return
	}
	var req appendReq
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		http.Error(w, "bad request: "+err.Error(), http.StatusBadRequest)
		return
	}
	if len(req.Samples) == 0 || len(req.Samples) > 100000 {
		http.Error(w, "bad request: 1 to 100000 samples per call", http.StatusBadRequest)
		return
	}
	rec, err := mseed3.Encode(&mseed3.Record{SID: req.SID, Start: req.Start.UTC(), SampleRate: req.SampleRate, Samples: req.Samples})
	if err != nil {
		http.Error(w, "bad request: "+err.Error(), http.StatusBadRequest)
		return
	}
	h.publishRecords(w, r, t, rec)
}

func (h *handler) publishRecords(w http.ResponseWriter, r *http.Request, t auth.Token, body []byte) {
	gw := t.Subject
	now := time.Now().UTC()
	res, err := waveform.Validate(body, h.streams.Load(), now)
	if err != nil {
		// The records could not be split: damaged in transit. The gateway keeps the batch and resends it.
		http.Error(w, "bad upload: "+err.Error(), http.StatusBadRequest)
		return
	}
	if !h.writable(w, r, t, &res) {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	hdr := []kafka.Header{{Key: "gateway", Value: []byte(gw)}, {Key: "received", Value: []byte(now.Format(time.RFC3339Nano))}}
	if len(res.Invalid) > 0 {
		msgs := make([]kafka.Message, 0, len(res.Invalid))
		for _, d := range res.Invalid {
			msgs = append(msgs, kafka.Message{Key: []byte(d.SID), Value: d.Record,
				Headers: append([]kafka.Header{{Key: "reason", Value: []byte(d.Reason)}}, hdr...)})
		}
		if err := h.waveDLQ.WriteMessages(ctx, msgs...); err != nil {
			slog.Error("waveform dead-letter write failed", "gateway", gw, "err", err)
			http.Error(w, "dead-letter store unavailable", http.StatusServiceUnavailable)
			return
		}
		for _, d := range res.Invalid {
			h.watermarks.Reject(d.SID)
			slog.Warn("waveform record dead-lettered", "gateway", gw, "sid", d.SID, "reason", d.Reason)
		}
	}
	if len(res.Valid) > 0 {
		msgs := make([]kafka.Message, 0, len(res.Valid))
		for _, it := range res.Valid {
			msgs = append(msgs, kafka.Message{Key: []byte(it.SID), Value: it.Record, Headers: hdr})
		}
		if err := h.wave.WriteMessages(ctx, msgs...); err != nil {
			slog.Error("waveform write failed", "gateway", gw, "err", err)
			http.Error(w, "event stream unavailable", http.StatusServiceUnavailable)
			return
		}
		for _, it := range res.Valid {
			h.watermarks.Observe(it.SID, it.End, it.Samples, now)
		}
	}
	writeJSON(w, wire.BatchResult{Accepted: len(res.Valid), Rejected: len(res.Invalid)})
}

// writable moves the records of streams the producer may not write to the dead letters. A producer that may write
// none of the upload's streams is refused, so it cannot fill the dead letters.
func (h *handler) writable(w http.ResponseWriter, r *http.Request, t auth.Token, res *waveform.Result) bool {
	if len(res.Valid) == 0 {
		return true
	}
	var sids []string
	seen := map[string]bool{}
	for _, it := range res.Valid {
		if !seen[it.SID] {
			seen[it.SID] = true
			sids = append(sids, it.SID)
		}
	}
	ids := make([]string, len(sids))
	for i, sid := range sids {
		ids[i] = dataaccess.StreamID(sid)
	}
	ok, err := h.access.CheckManyToken(r.Context(), t, "ingest.streams.append", ids)
	if err != nil {
		forbidden(w, err)
		return false
	}
	allowed := map[string]bool{}
	for i, sid := range sids {
		allowed[sid] = ok[i]
	}
	valid := res.Valid[:0]
	for _, it := range res.Valid {
		if allowed[it.SID] {
			valid = append(valid, it)
		} else {
			res.Invalid = append(res.Invalid, waveform.Rejected{SID: it.SID, Record: it.Record, Reason: "the producer may not write this stream"})
		}
	}
	if len(valid) == 0 {
		http.Error(w, "forbidden: the producer may not write these streams", http.StatusForbidden)
		return false
	}
	res.Valid = valid
	return true
}

func (h *handler) getWatermarks(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.authz.Require(w, r, h.auth, "ingest.watermarks.read", resname.Platform); !ok {
		return
	}
	writeJSON(w, map[string]any{"hop": "ingest", "streams": h.watermarks.Snapshot()})
}

func newWriter(brokers []string, topic string) *kafka.Writer {
	transport, err := kafkaconn.Transport()
	must(err)
	return &kafka.Writer{
		Transport:              transport,
		Addr:                   kafka.TCP(brokers...),
		Topic:                  topic,
		Balancer:               &kafka.Hash{},
		RequiredAcks:           kafka.RequireAll,
		BatchTimeout:           5 * time.Millisecond,
		WriteTimeout:           10 * time.Second,
		AllowAutoTopicCreation: false,
	}
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func must(err error) {
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}
