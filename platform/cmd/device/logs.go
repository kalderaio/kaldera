package main

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

const maxFullLogs = 2 * time.Hour

// checkLogs validates a full-logs request. A request that has already ended is kept as it is (the station ignores
// it) only when it comes back with the rest of the desired state.
func checkLogs(l *wire.LogRequest, now time.Time, keepEnded bool) error {
	if l.Level != "info" && l.Level != "debug" {
		return errors.New(`logs: level must be "info" or "debug"`)
	}
	if l.Until.IsZero() {
		return errors.New("logs: until is required")
	}
	if l.Until.After(now.Add(maxFullLogs)) {
		return errors.New("logs: until may be at most 2 hours from now")
	}
	if !keepEnded && !l.Until.After(now) {
		return errors.New("logs: until must be in the future")
	}
	return nil
}

func (s *service) putLogs(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	tok, ok := s.requireStation(w, r, "device.desiredState.update", id)
	if !ok {
		return
	}
	st, ok := s.reg.Get(id)
	if !ok {
		http.Error(w, "unknown station", http.StatusNotFound)
		return
	}
	var in *wire.LogRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&in); err != nil {
		http.Error(w, "bad log request: "+err.Error(), http.StatusBadRequest)
		return
	}
	if in != nil {
		if err := checkLogs(in, time.Now(), false); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		in.Until = in.Until.UTC()
	}
	out, err := s.store.PutLogs(r.Context(), id, in, s.defaultDesired(st))
	if err != nil {
		slog.Error("persist desired logs", "station", id, "err", err)
		http.Error(w, "could not store the desired state", http.StatusServiceUnavailable)
		return
	}
	if in != nil {
		slog.Info("full logs requested", "station", id, "level", in.Level, "until", in.Until, "by", tok.Principal)
	} else {
		slog.Info("full logs stopped", "station", id, "by", tok.Principal)
	}
	writeJSON(w, named(out))
}
