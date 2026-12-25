package main

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

const (
	maxClips       = 200
	maxClipWindow  = 2 * time.Hour
	maxRecordings  = 64
	maxClipDetail  = 512
	maxRecordSpans = wire.MaxRecordingSpans
)

var clipIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

func checkClips(cs []wire.ClipRequest) error {
	if len(cs) > maxClips {
		return fmt.Errorf("clips: at most %d", maxClips)
	}
	seen := map[string]bool{}
	for _, c := range cs {
		if !clipIDPattern.MatchString(c.ID) || seen[c.ID] {
			return fmt.Errorf("clips: id %q must be unique, 1 to 64 letters, digits, '.', '_' or '-'", c.ID)
		}
		seen[c.ID] = true
		if _, err := mseed3.ParseSID(c.SID); err != nil {
			return fmt.Errorf("clips: %s: sid: %w", c.ID, err)
		}
		if !c.To.After(c.From) || c.To.Sub(c.From) > maxClipWindow {
			return fmt.Errorf("clips: %s: to must be after from, within 2 hours", c.ID)
		}
	}
	return nil
}

func (s *service) putClips(w http.ResponseWriter, r *http.Request) {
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
	var in []wire.ClipRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&in); err != nil {
		http.Error(w, "bad clip requests: "+err.Error(), http.StatusBadRequest)
		return
	}
	if err := checkClips(in); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	for i := range in {
		in[i].From, in[i].To = in[i].From.UTC(), in[i].To.UTC()
	}
	if len(in) == 0 {
		in = nil
	}
	out, err := s.store.PutClips(r.Context(), id, in, s.defaultDesired(st))
	if err != nil {
		slog.Error("persist desired clips", "station", id, "err", err)
		http.Error(w, "could not store the desired state", http.StatusServiceUnavailable)
		return
	}
	slog.Debug("desired clips set", "station", id, "clips", len(in), "by", tok.Principal)
	writeJSON(w, named(out))
}

func heartbeatRecordings(rs []wire.RecordingIndex) []wire.RecordingIndex {
	if len(rs) > maxRecordings {
		rs = rs[:maxRecordings]
	}
	for i := range rs {
		r := &rs[i]
		r.SID, r.Source, r.State, r.Detail = truncate(r.SID, 64), truncate(r.Source, 16), truncate(r.State, 16), truncate(r.Detail, maxClipDetail)
		if len(r.Spans) > maxRecordSpans {
			r.Spans = r.Spans[len(r.Spans)-maxRecordSpans:]
		}
	}
	return rs
}

func heartbeatClips(cs []wire.ClipStatus) []wire.ClipStatus {
	if len(cs) > maxClips {
		cs = cs[:maxClips]
	}
	for i := range cs {
		c := &cs[i]
		c.ID, c.State, c.StateReason, c.Detail = truncate(c.ID, 64), truncate(c.State, 16), truncate(c.StateReason, 32), truncate(c.Detail, maxClipDetail)
	}
	return cs
}
