package main

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

const maxRemoteAccess = 2 * time.Hour

var sessionIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// checkRemoteAccess validates a remote access request; keepEnded as for checkLogs.
func checkRemoteAccess(ra *wire.RemoteAccessRequest, now time.Time, keepEnded bool) error {
	if !sessionIDPattern.MatchString(ra.SessionID) {
		return errors.New("remote_access: session_id must be 1 to 64 letters, digits, '.', '_' or '-'")
	}
	if ra.Until.IsZero() {
		return errors.New("remote_access: until is required")
	}
	if ra.Until.After(now.Add(maxRemoteAccess)) {
		return errors.New("remote_access: until may be at most 2 hours from now")
	}
	if !keepEnded && !ra.Until.After(now) {
		return errors.New("remote_access: until must be in the future")
	}
	return nil
}

func (s *service) putRemoteAccess(w http.ResponseWriter, r *http.Request) {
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
	var in *wire.RemoteAccessRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&in); err != nil {
		http.Error(w, "bad remote access request: "+err.Error(), http.StatusBadRequest)
		return
	}
	if in != nil {
		if err := checkRemoteAccess(in, time.Now(), false); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		in.Until = in.Until.UTC()
	}
	out, err := s.store.PutRemoteAccess(r.Context(), id, in, s.defaultDesired(st))
	if err != nil {
		slog.Error("persist desired remote access", "station", id, "err", err)
		http.Error(w, "could not store the desired state", http.StatusServiceUnavailable)
		return
	}
	if in != nil {
		slog.Info("remote access requested", "station", id, "session", in.SessionID, "until", in.Until, "by", tok.Principal)
	} else {
		slog.Info("remote access ended", "station", id, "by", tok.Principal)
	}
	writeJSON(w, named(out))
}

func heartbeatRemoteAccess(ra *wire.RemoteAccessStatus) *wire.RemoteAccessStatus {
	if ra == nil {
		return nil
	}
	ra.State, ra.SessionID, ra.Detail = truncate(ra.State, 32), truncate(ra.SessionID, 64), truncate(ra.Detail, 1024)
	if len(ra.HostKey) > 2048 {
		ra.HostKey = ""
	}
	return ra
}
