package logs

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	MaxRange     = 7 * 24 * time.Hour
	DefaultRange = time.Hour
	MaxBuckets   = 120
	DefaultLimit = 200
	MaxLimit     = 1000
	maxServices  = 50
	maxStations  = 50
	maxText      = 200
	maxRequestID = 100
)

// Levels in the order series are returned.
var Levels = []string{"debug", "info", "warn", "error", "unknown"}

// A station's own services are "agent" and "program:<name>".
var serviceName = regexp.MustCompile(`^(program:)?[a-z0-9][a-z0-9._-]{0,62}$`)

var stationName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

var steps = []time.Duration{
	time.Second, 5 * time.Second, 15 * time.Second, 30 * time.Second,
	time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute,
	time.Hour, 3 * time.Hour, 6 * time.Hour, 12 * time.Hour, 24 * time.Hour,
}

// Filter is what a client may ask for; the service turns it into LogQL.
type Filter struct {
	Start, End time.Time
	Services   []string
	Stations   []string
	// NotServices and NotStations are left out; a line with no station is never left out by NotStations.
	NotServices []string
	NotStations []string
	Levels      []string
	Text        string
	RequestID   string
}

func parseRange(q url.Values, now time.Time) (start, end time.Time, err error) {
	end = now
	if v := q.Get("end"); v != "" {
		if end, err = time.Parse(time.RFC3339Nano, v); err != nil {
			return start, end, errors.New("end must be an RFC 3339 time")
		}
	}
	start = end.Add(-DefaultRange)
	if v := q.Get("start"); v != "" {
		if start, err = time.Parse(time.RFC3339Nano, v); err != nil {
			return start, end, errors.New("start must be an RFC 3339 time")
		}
	}
	if !end.After(start) {
		return start, end, errors.New("end must be after start")
	}
	if end.Sub(start) > MaxRange {
		return start, end, errors.New("the range may be at most 7 days")
	}
	return start, end, nil
}

func parseFilter(q url.Values, now time.Time) (Filter, error) {
	var f Filter
	var err error
	if f.Start, f.End, err = parseRange(q, now); err != nil {
		return f, err
	}
	if f.Services, err = names(q["service"], serviceName, "service", maxServices); err != nil {
		return f, err
	}
	if f.NotServices, err = names(q["not_service"], serviceName, "service", maxServices); err != nil {
		return f, err
	}
	if f.Stations, err = names(q["station"], stationName, "station", maxStations); err != nil {
		return f, err
	}
	if f.NotStations, err = names(q["not_station"], stationName, "station", maxStations); err != nil {
		return f, err
	}
	for _, l := range q["level"] {
		if !slices.Contains(Levels, l) {
			return f, fmt.Errorf("invalid level %q", l)
		}
		if !slices.Contains(f.Levels, l) {
			f.Levels = append(f.Levels, l)
		}
	}
	f.Text = q.Get("q")
	if len(f.Text) > maxText {
		return f, fmt.Errorf("q may be at most %d characters", maxText)
	}
	f.RequestID = q.Get("request_id")
	if len(f.RequestID) > maxRequestID {
		return f, fmt.Errorf("request_id may be at most %d characters", maxRequestID)
	}
	return f, nil
}

func names(vs []string, valid *regexp.Regexp, what string, max int) ([]string, error) {
	var out []string
	for _, v := range vs {
		if !valid.MatchString(v) {
			return nil, fmt.Errorf("invalid %s %q", what, v)
		}
		if !slices.Contains(out, v) {
			out = append(out, v)
		}
	}
	if len(out) > max {
		return nil, fmt.Errorf("at most %d %ss", max, what)
	}
	return out, nil
}

func stationPattern(stations []string) string {
	quoted := make([]string, len(stations))
	for i, st := range stations {
		quoted[i] = regexp.QuoteMeta(st)
	}
	return strconv.Quote(strings.Join(quoted, "|"))
}

// Selector is the stream selector. Services and levels are validated, so they need no escaping; station names may
// hold a dot, so they are quoted as a pattern.
func (f Filter) Selector() string {
	s := `service=~".+"`
	if len(f.Services) > 0 {
		s = `service=~"` + strings.Join(f.Services, "|") + `"`
	}
	if len(f.NotServices) > 0 {
		s += `, service!~"` + strings.Join(f.NotServices, "|") + `"`
	}
	if len(f.Stations) > 0 {
		s += `, station=~` + stationPattern(f.Stations)
	}
	if len(f.NotStations) > 0 {
		s += `, station!~` + stationPattern(f.NotStations)
	}
	if len(f.Levels) > 0 {
		s += `, level=~"` + strings.Join(f.Levels, "|") + `"`
	}
	return "{" + s + "}"
}

// Pipeline is the line filters, each text quoted as a LogQL string literal.
func (f Filter) Pipeline() string {
	var b strings.Builder
	if f.RequestID != "" {
		b.WriteString(" |= " + strconv.Quote(f.RequestID))
	}
	if f.Text != "" {
		b.WriteString(" |~ " + strconv.Quote("(?i)"+regexp.QuoteMeta(f.Text)))
	}
	return b.String()
}

func (f Filter) LogQuery() string { return f.Selector() + f.Pipeline() }

func (f Filter) VolumeQuery(by string, step time.Duration) string {
	return fmt.Sprintf("sum by (%s) (count_over_time(%s [%ds]))", by, f.LogQuery(), int64(step/time.Second))
}

// Step returns the smallest step that splits d into at most MaxBuckets buckets.
func Step(d time.Duration) time.Duration {
	for _, s := range steps {
		if d <= s*MaxBuckets {
			return s
		}
	}
	return steps[len(steps)-1]
}

// Buckets returns the first bucket's start and the number of step-wide buckets, aligned to the step, that cover
// [start, end).
func Buckets(start, end time.Time, step time.Duration) (time.Time, int) {
	first := start.Truncate(step)
	n := int((end.Sub(first) + step - 1) / step)
	return first, n
}
