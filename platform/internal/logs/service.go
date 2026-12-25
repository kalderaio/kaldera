// Package logs answers the console's log queries from Loki. Clients send filters; the service builds the LogQL.
package logs

import (
	"cmp"
	"context"
	"encoding/json"
	"log/slog"
	"maps"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

type Service struct {
	Loki  *Loki
	Auth  *auth.Store
	Authz *authz.Authorizer
	// Timeout bounds each Loki call; 15s when zero.
	Timeout time.Duration
	Now     func() time.Time
}

func (s *Service) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/logs/services", s.labelList("service", "services"))
	mux.HandleFunc("GET /v1/logs/stations", s.labelList("station", "stations"))
	mux.HandleFunc("POST /v1/logs/push", s.push)
	mux.HandleFunc("GET /v1/logs/volume", s.volume)
	mux.HandleFunc("GET /v1/logs/lines", s.lines)
}

type volumeOut struct {
	Start       time.Time      `json:"start"`
	End         time.Time      `json:"end"`
	StepSeconds int64          `json:"step_seconds"`
	By          string         `json:"by"`
	Times       []time.Time    `json:"times"`
	Series      []volumeSeries `json:"series"`
}

type volumeSeries struct {
	Key    string  `json:"key"`
	Counts []int64 `json:"counts"`
}

type linesOut struct {
	Lines     []Line `json:"lines"`
	Truncated bool   `json:"truncated"`
}

// labelList answers the values of a label in the range; a station filter narrows them to those stations' lines.
// Both lists keep only the stations the caller may view.
func (s *Service) labelList(label, key string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tok, ok := s.allow(w, r)
		if !ok {
			return
		}
		f, err := parseFilter(url.Values{"start": r.URL.Query()["start"], "end": r.URL.Query()["end"], "station": r.URL.Query()["station"]}, s.now())
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		ctx, cancel := s.ctx(r)
		defer cancel()
		names := []string{}
		selector := ""
		if len(f.Stations) > 0 {
			if f.Stations, err = s.viewable(ctx, tok, f.Stations); err != nil {
				http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
				return
			}
			if len(f.Stations) == 0 {
				writeJSON(w, map[string][]string{key: names})
				return
			}
			selector = Filter{Stations: f.Stations}.Selector()
		}
		if names, err = s.Loki.labelValues(ctx, label, selector, f.Start, f.End); err != nil {
			s.unavailable(w, r, err)
			return
		}
		if label == "station" {
			if names, err = s.viewable(ctx, tok, names); err != nil {
				http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
				return
			}
		}
		if names == nil {
			names = []string{}
		}
		slices.Sort(names)
		writeJSON(w, map[string][]string{key: names})
	}
}

func (s *Service) volume(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.allow(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	f, err := parseFilter(q, s.now())
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	by := cmp.Or(q.Get("by"), "level")
	if by != "level" && by != "service" && by != "station" {
		http.Error(w, `by must be "level", "service" or "station"`, http.StatusBadRequest)
		return
	}
	step := Step(f.End.Sub(f.Start))
	first, n := Buckets(f.Start, f.End, step)
	ctx, cancel := s.ctx(r)
	defer cancel()
	// count_over_time at t counts (t-step, t], so the bucket starting at b is evaluated at b+step.
	res, err := s.Loki.matrix(ctx, f.VolumeQuery(by, step), first.Add(step), first.Add(time.Duration(n)*step), step)
	if err != nil {
		s.unavailable(w, r, err)
		return
	}
	out := volumeOut{Start: first.UTC(), End: first.Add(time.Duration(n) * step).UTC(), StepSeconds: int64(step / time.Second),
		By: by, Times: make([]time.Time, n), Series: []volumeSeries{}}
	for i := range out.Times {
		out.Times[i] = first.Add(time.Duration(i) * step).UTC()
	}
	counts := map[string][]int64{}
	for _, sm := range res {
		key := sm.Metric[by]
		if by == "level" {
			key = NormaliseLevel(key)
		}
		if key == "" {
			continue
		}
		c := counts[key]
		if c == nil {
			c = make([]int64, n)
			counts[key] = c
		}
		for _, v := range sm.Values {
			ts, ok1 := v[0].(float64)
			val, ok2 := v[1].(string)
			if !ok1 || !ok2 {
				continue
			}
			i := int(math.Round((ts - float64(first.Unix()) - step.Seconds()) / step.Seconds()))
			if i < 0 || i >= n {
				continue
			}
			if x, err := strconv.ParseFloat(val, 64); err == nil {
				c[i] += int64(math.Round(x))
			}
		}
	}
	if by == "station" && len(counts) > 0 {
		keys := slices.Collect(maps.Keys(counts))
		if keys, err = s.viewable(ctx, tok, keys); err != nil {
			http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
			return
		}
		for k := range counts {
			if !slices.Contains(keys, k) {
				delete(counts, k)
			}
		}
	}
	for k, c := range counts {
		out.Series = append(out.Series, volumeSeries{Key: k, Counts: c})
	}
	slices.SortFunc(out.Series, func(a, b volumeSeries) int {
		if by == "level" {
			return slices.Index(Levels, a.Key) - slices.Index(Levels, b.Key)
		}
		return cmp.Compare(a.Key, b.Key)
	})
	writeJSON(w, out)
}

func (s *Service) lines(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.allow(w, r); !ok {
		return
	}
	q := r.URL.Query()
	f, err := parseFilter(q, s.now())
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	direction := cmp.Or(q.Get("direction"), "backward")
	if direction != "backward" && direction != "forward" {
		http.Error(w, `direction must be "backward" or "forward"`, http.StatusBadRequest)
		return
	}
	limit := DefaultLimit
	if v := q.Get("limit"); v != "" {
		if limit, err = strconv.Atoi(v); err != nil || limit < 1 || limit > MaxLimit {
			http.Error(w, "limit must be between 1 and 1000", http.StatusBadRequest)
			return
		}
	}
	ctx, cancel := s.ctx(r)
	defer cancel()
	res, err := s.Loki.streams(ctx, f.LogQuery(), f.Start, f.End, limit, direction)
	if err != nil {
		s.unavailable(w, r, err)
		return
	}
	type entry struct {
		ts     int64
		line   string
		labels map[string]string
	}
	var entries []entry
	for _, st := range res {
		for _, v := range st.Values {
			ns, err := strconv.ParseInt(v[0], 10, 64)
			if err != nil {
				continue
			}
			entries = append(entries, entry{ns, v[1], st.Stream})
		}
	}
	slices.SortStableFunc(entries, func(a, b entry) int {
		if direction == "forward" {
			return cmp.Compare(a.ts, b.ts)
		}
		return cmp.Compare(b.ts, a.ts)
	})
	out := linesOut{Lines: []Line{}, Truncated: len(entries) >= limit}
	for i, e := range entries {
		if i == limit {
			break
		}
		out.Lines = append(out.Lines, ParseLine(time.Unix(0, e.ts), e.line, e.labels))
	}
	writeJSON(w, out)
}

func (s *Service) allow(w http.ResponseWriter, r *http.Request) (auth.Token, bool) {
	return s.Authz.Require(w, r, s.Auth, "logs.lines.read", resname.Platform)
}

// viewable keeps the stations the caller may view.
func (s *Service) viewable(ctx context.Context, t auth.Token, stations []string) ([]string, error) {
	reqs := make([]authz.Request, len(stations))
	for i, id := range stations {
		reqs[i] = authz.Request{Permission: "logs.stations.list", Resource: stationResource(id)}
	}
	ok, err := s.Authz.BatchCheckToken(ctx, t, reqs)
	if err != nil {
		return nil, err
	}
	out := []string{}
	for i, id := range stations {
		if ok[i] {
			out = append(out, id)
		}
	}
	return out, nil
}

// stationResource names a station by its desired state, whose object is the station's: logs know stations by id
// only.
func stationResource(id string) string {
	n, _ := resname.Build("desired_state", id)
	return n
}

func (s *Service) ctx(r *http.Request) (context.Context, context.CancelFunc) {
	return context.WithTimeout(r.Context(), cmp.Or(s.Timeout, 15*time.Second))
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) unavailable(w http.ResponseWriter, r *http.Request, err error) {
	slog.Warn("logs: loki query failed", "request_id", server.RequestID(r.Context()), "err", err)
	http.Error(w, "the log store did not answer", http.StatusBadGateway)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
