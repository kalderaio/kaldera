package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/driver"
	"github.com/openkaldera/kaldera/edge/internal/segments"
	sdk "github.com/openkaldera/kaldera/edge/sdk/go"
)

const maxObserveBody = 8 << 20

// local serves programs on the station over a Unix socket. The socket's file permissions are the access control:
// whoever may open it may hand data to this station.
type local struct {
	station  string
	version  string
	channels []wire.Channel
	units    map[string]string
	w        *writer
	spool    *segments.Spool
	wake     func()
	health   *healthBoard
}

func (l *local) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/station", l.stationInfo)
	mux.HandleFunc("POST /v1/observations", l.observe)
	mux.HandleFunc("POST /v1/segments", l.segment)
	mux.HandleFunc("POST /v1/health", l.reportHealth)
	return mux
}

func (l *local) stationInfo(w http.ResponseWriter, _ *http.Request) {
	out := sdk.Station{StationID: l.station, AgentVersion: l.version, Channels: []sdk.Channel{}}
	for _, c := range l.channels {
		out.Channels = append(out.Channels, sdk.Channel{ID: c.ID, Unit: c.Unit})
	}
	writeJSON(w, http.StatusOK, out)
}

func (l *local) observe(w http.ResponseWriter, r *http.Request) {
	var req sdk.ObserveRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxObserveBody)).Decode(&req); err != nil {
		refuse(w, http.StatusBadRequest, "invalid JSON body: "+err.Error(), false)
		return
	}
	frames := make([]driver.Frame, 0, len(req.Observations))
	obs := make([]wire.Observation, 0, len(req.Observations))
	for i, o := range req.Observations {
		if o.Channel == "" || o.Time.IsZero() || math.IsNaN(o.Value) || math.IsInf(o.Value, 0) {
			refuse(w, http.StatusBadRequest, fmt.Sprintf("observation %d: a channel, a time and a finite value are required", i), false)
			return
		}
		wo := wire.Observation{StationID: l.station, ChannelID: o.Channel, Seq: o.Seq, Time: o.Time.UTC(), Value: o.Value,
			Unit: l.units[o.Channel], Quality: o.Quality}
		obs = append(obs, wo)
		frames = append(frames, driver.Frame{Priority: driver.PriorityTelemetry, Observation: wo})
	}
	if unknown := l.w.unknownChannels(obs); len(unknown) > 0 {
		refuse(w, http.StatusUnprocessableEntity, "the station is not registered for "+strings.Join(unknown, ", "), false)
		return
	}
	n, err := l.w.write(frames)
	if err != nil {
		slog.Error("local: buffer write failed", "err", err)
		refuse(w, http.StatusServiceUnavailable, "the buffer could not be written", true)
		return
	}
	writeJSON(w, http.StatusOK, sdk.ObserveResponse{Accepted: n})
}

func (l *local) segment(w http.ResponseWriter, r *http.Request) {
	start, err1 := time.Parse(time.RFC3339Nano, r.Header.Get("X-Segment-Start"))
	end, err2 := time.Parse(time.RFC3339Nano, r.Header.Get("X-Segment-End"))
	sid := r.Header.Get("X-Segment-Sid")
	if sid == "" || err1 != nil || err2 != nil || !end.After(start) {
		refuse(w, http.StatusBadRequest, "X-Segment-Sid, X-Segment-Start and X-Segment-End (RFC 3339, end after start) are required", false)
		return
	}
	ct := r.Header.Get("Content-Type")
	if ct == "" {
		ct = "application/octet-stream"
	}
	err := l.spool.Put(sid, start, end, ct, r.Body)
	switch {
	case errors.Is(err, segments.ErrSpoolFull):
		refuse(w, http.StatusInsufficientStorage, "the station's file queue is full; it empties as the link uploads", true)
	case err != nil:
		refuse(w, http.StatusBadRequest, err.Error(), false)
	default:
		l.wake()
		writeJSON(w, http.StatusAccepted, map[string]string{"status": "queued"})
	}
}

func (l *local) reportHealth(w http.ResponseWriter, r *http.Request) {
	var h sdk.Health
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&h); err != nil || h.Component == "" || len(h.Component) > 64 {
		refuse(w, http.StatusBadRequest, "a component name of at most 64 characters is required", false)
		return
	}
	if strings.HasPrefix(h.Component, "driver:") || strings.HasPrefix(h.Component, "program:") {
		refuse(w, http.StatusBadRequest, `"driver:" and "program:" names are the agent's own`, false)
		return
	}
	l.health.report(h.Component, h.OK, truncate(h.Detail, 500))
	w.WriteHeader(http.StatusNoContent)
}

// serve listens on path until ctx ends. A socket left by a previous run is replaced.
func (l *local) serve(ctx context.Context, path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return err
	}
	_ = os.Remove(path)
	ln, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	if err := os.Chmod(path, 0o660); err != nil {
		ln.Close()
		return err
	}
	srv := &http.Server{Handler: l.handler(), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		shut, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shut)
	}()
	slog.Info("local API listening", "socket", path)
	if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func refuse(w http.ResponseWriter, status int, msg string, retryable bool) {
	writeJSON(w, status, sdk.Error{Message: msg, Retryable: retryable})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}
