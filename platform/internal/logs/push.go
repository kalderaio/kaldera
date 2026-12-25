package logs

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/shared/release"
)

const (
	MaxPushLines  = 1000
	MaxLineBytes  = 8 << 10
	MaxLineAge    = 7 * 24 * time.Hour
	MaxLineFuture = 5 * time.Minute
	maxPushBody   = MaxPushLines*(MaxLineBytes+256) + 4096
)

// push accepts a station's lines. Only that station's agent may send them, so a station cannot write lines that
// look like another station's or a platform service's.
func (s *Service) push(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, func(auth.Token) bool { return true })
	if !ok {
		return
	}
	var in wire.LogPush
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxPushBody)).Decode(&in); err != nil {
		http.Error(w, "bad body: "+err.Error(), http.StatusBadRequest)
		return
	}
	if !stationName.MatchString(in.StationID) {
		http.Error(w, "forbidden: the token is not this station's", http.StatusForbidden)
		return
	}
	allowed, err := s.Authz.CheckToken(r.Context(), tok, "logs.lines.push", stationResource(in.StationID))
	if errors.Is(err, authz.ErrUnavailable) {
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return
	}
	if !allowed || err != nil {
		http.Error(w, "forbidden: the token is not this station's", http.StatusForbidden)
		return
	}
	streams, rejected, err := pushStreams(in, s.now())
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if len(streams) > 0 {
		ctx, cancel := s.ctx(r)
		defer cancel()
		if err := s.Loki.push(ctx, streams); err != nil {
			s.unavailable(w, r, err)
			return
		}
	}
	writeJSON(w, map[string]int{"accepted": len(in.Lines) - rejected, "rejected": rejected})
}

// pushStreams groups the acceptable lines by their labels (service, station and level, nothing else) and counts the
// others. One bad line never costs a station the rest of its batch: a line from a fast clock is stored at the time
// it arrives, an unknown level becomes unknown, and only lines that cannot be stored are dropped.
func pushStreams(in wire.LogPush, now time.Time) ([]pushStream, int, error) {
	if len(in.Lines) > MaxPushLines {
		return nil, 0, fmt.Errorf("at most %d lines per request", MaxPushLines)
	}
	by := map[[2]string]*pushStream{}
	rejected := 0
	for _, l := range in.Lines {
		if checkService(l.Service) != nil || l.Line == "" || len(l.Line) > MaxLineBytes || l.Time.Before(now.Add(-MaxLineAge)) {
			rejected++
			continue
		}
		if !slices.Contains(Levels, l.Level) {
			l.Level = "unknown"
		}
		if l.Time.After(now.Add(MaxLineFuture)) {
			l.Time = now
		}
		k := [2]string{l.Service, l.Level}
		st := by[k]
		if st == nil {
			st = &pushStream{Stream: map[string]string{"service": l.Service, "station": in.StationID, "level": l.Level}}
			by[k] = st
		}
		st.Values = append(st.Values, [2]string{strconv.FormatInt(l.Time.UnixNano(), 10), l.Line})
	}
	out := make([]pushStream, 0, len(by))
	for _, st := range by {
		out = append(out, *st)
	}
	slices.SortFunc(out, func(a, b pushStream) int {
		return cmp.Or(cmp.Compare(a.Stream["service"], b.Stream["service"]), cmp.Compare(a.Stream["level"], b.Stream["level"]))
	})
	return out, rejected, nil
}

func checkService(s string) error {
	if s == "agent" {
		return nil
	}
	name, ok := strings.CutPrefix(s, "program:")
	if !ok || release.CheckProgram(name, "0.0.0", "any") != nil {
		return fmt.Errorf(`invalid service %q: "agent" or "program:<name>"`, s)
	}
	return nil
}
