package gas

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

var errNoSource = errors.New("not configured")

// Sources reads the other services' data for the trends, as the gas service's own principal.
type Sources interface {
	Seismicity(ctx context.Context, volcano string, from, to time.Time) (*Seismicity, error)
	ActivityLevels(ctx context.Context, volcano string) (*ActivityLevels, error)
	Network(ctx context.Context) (*wire.NetworkDocument, error)
	Series(ctx context.Context, sid string, from, to time.Time, maxPoints int) ([]SeriesPoint, error)
	TiltStations(ctx context.Context, volcano string) ([]string, error)
	TiltSeries(ctx context.Context, volcano, station string, from, to time.Time) (*TiltSeries, error)
}

type Seismicity struct {
	Bins   []time.Time          `json:"bins"`
	Types  []string             `json:"types"`
	Counts map[string][]float64 `json:"counts"`
}

type ActivityLevels struct {
	History []struct {
		Level string    `json:"level"`
		At    time.Time `json:"at"`
	} `json:"history"`
}

// SeriesPoint is a sample, or when fdsnws decimates, the range of the samples it stands for.
type SeriesPoint struct {
	T   time.Time `json:"t"`
	V   *float64  `json:"v"`
	Min *float64  `json:"min"`
	Max *float64  `json:"max"`
}

func (p SeriesPoint) value() (float64, bool) {
	switch {
	case p.V != nil:
		return *p.V, true
	case p.Min != nil && p.Max != nil:
		return (*p.Min + *p.Max) / 2, true
	}
	return 0, false
}

type TiltSeries struct {
	T      []time.Time `json:"t"`
	Radial []*float64  `json:"radial"`
}

// HTTPSources reads the owning services' APIs; an empty base URL is a source not configured.
type HTTPSources struct {
	Events, FDSNWS, Registry, Deformation string
	TokenFile                             string
	HTTP                                  *http.Client
}

func (h *HTTPSources) get(ctx context.Context, base, path string, q url.Values, out any) error {
	if base == "" {
		return errNoSource
	}
	b, err := os.ReadFile(h.TokenFile)
	if err != nil {
		return fmt.Errorf("service token: %w", err)
	}
	u := strings.TrimRight(base, "/") + path
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(b)))
	c := h.HTTP
	if c == nil {
		c = &http.Client{Timeout: 15 * time.Second}
	}
	res, err := c.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 16<<20))
	if res.StatusCode >= 300 {
		var e struct{ Error string }
		_ = json.Unmarshal(raw, &e)
		if e.Error == "" {
			e.Error = http.StatusText(res.StatusCode)
		}
		return fmt.Errorf("%d %s", res.StatusCode, e.Error)
	}
	if res.StatusCode == http.StatusNoContent || len(raw) == 0 {
		return nil
	}
	return json.Unmarshal(raw, out)
}

// seriesSpan: the longest window fdsnws serves in one series request is 31 days.
const seriesSpan = 30 * 24 * time.Hour

func rfc(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func (h *HTTPSources) Seismicity(ctx context.Context, volcano string, from, to time.Time) (*Seismicity, error) {
	var r Seismicity
	q := url.Values{"volcano": {volcano}, "start": {rfc(from)}, "end": {rfc(to)}, "bin": {"hour"}}
	if err := h.get(ctx, h.Events, "/v1/seismicity", q, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

func (h *HTTPSources) ActivityLevels(ctx context.Context, volcano string) (*ActivityLevels, error) {
	var r ActivityLevels
	if err := h.get(ctx, h.Events, "/v1/activity-levels", url.Values{"volcano": {volcano}}, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

func (h *HTTPSources) Network(ctx context.Context) (*wire.NetworkDocument, error) {
	var d wire.NetworkDocument
	if err := h.get(ctx, h.Registry, "/v1/network", nil, &d); err != nil {
		return nil, err
	}
	return &d, nil
}

func (h *HTTPSources) Series(ctx context.Context, sid string, from, to time.Time, maxPoints int) ([]SeriesPoint, error) {
	var r struct{ Points []SeriesPoint }
	q := url.Values{"sid": {sid}, "start": {rfc(from)}, "end": {rfc(to)}, "max_points": {fmt.Sprint(maxPoints)}}
	err := h.get(ctx, h.FDSNWS, "/v1/series", q, &r)
	return r.Points, err
}

func (h *HTTPSources) TiltStations(ctx context.Context, volcano string) ([]string, error) {
	var r struct {
		Stations []struct {
			Station string `json:"station"`
		} `json:"stations"`
	}
	if err := h.get(ctx, h.Deformation, "/v1/tilt/stations", url.Values{"volcano": {volcano}}, &r); err != nil {
		return nil, err
	}
	out := make([]string, 0, len(r.Stations))
	for _, s := range r.Stations {
		out = append(out, s.Station)
	}
	return out, nil
}

func (h *HTTPSources) TiltSeries(ctx context.Context, volcano, station string, from, to time.Time) (*TiltSeries, error) {
	var r TiltSeries
	q := url.Values{"volcano": {volcano}, "station": {station}, "from": {rfc(from)}, "to": {rfc(to)}}
	if err := h.get(ctx, h.Deformation, "/v1/tilt/series", q, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

// Part is one other service's series on the trend axis, or why it is missing.
type Part struct {
	State   string               `json:"state"`
	Error   string               `json:"error,omitempty"`
	Station string               `json:"station,omitempty"`
	Unit    string               `json:"unit,omitempty"`
	Values  []*float64           `json:"values,omitempty"`
	Types   []string             `json:"types,omitempty"`
	Counts  map[string][]float64 `json:"counts,omitempty"`
}

func partErr(err error) Part {
	if errors.Is(err, errNoSource) {
		return Part{State: "not_configured"}
	}
	return Part{State: "unavailable", Error: err.Error()}
}

type RatioDay struct {
	Day    string   `json:"day"`
	Median *float64 `json:"median"`
	Min    *float64 `json:"min"`
	Max    *float64 `json:"max"`
	N      int      `json:"n"`
}

type Marker struct {
	At    time.Time `json:"at"`
	Kind  string    `json:"kind"`
	Label string    `json:"label"`
	Level string    `json:"level,omitempty"`
}

type Trends struct {
	VolcanoID  string                `json:"volcano_id"`
	Days       []string              `json:"days"`
	Flux       []DailyFlux           `json:"flux"`
	Ratios     map[string][]RatioDay `json:"ratios"`
	Seismicity Part                  `json:"seismicity"`
	RSAM       Part                  `json:"rsam"`
	Tilt       Part                  `json:"tilt"`
	Markers    []Marker              `json:"markers"`
}

func dailyRatios(rs []Reading, start time.Time, days int) map[string][]RatioDay {
	gets := map[string]func(Reading) *float64{
		"co2_so2": func(r Reading) *float64 { return r.CO2SO2 }, "h2s_so2": func(r Reading) *float64 { return r.H2SSO2 }, "h2o_so2": func(r Reading) *float64 { return r.H2OSO2 },
	}
	out := map[string][]RatioDay{}
	for key, get := range gets {
		vals := make([][]float64, days)
		for _, r := range rs {
			i := int(r.At.Sub(start) / (24 * time.Hour))
			if v := get(r); v != nil && usable(r.Quality) && i >= 0 && i < days {
				vals[i] = append(vals[i], *v)
			}
		}
		list := make([]RatioDay, days)
		for i := range list {
			list[i] = RatioDay{Day: start.Add(time.Duration(i) * 24 * time.Hour).Format("2006-01-02"), N: len(vals[i])}
			if len(vals[i]) > 0 {
				list[i].Median, list[i].Min, list[i].Max = ptr(round(median(vals[i]), 2)), ptr(slices.Min(vals[i])), ptr(slices.Max(vals[i]))
			}
		}
		out[key] = list
	}
	return out
}

// dayIndex places a time on the day axis, or -1.
func dayIndex(start time.Time, days int, at time.Time) int {
	i := int(at.Sub(start) / (24 * time.Hour))
	if at.Before(start) || i >= days {
		return -1
	}
	return i
}

func (s *Service) external(ctx context.Context, tr *Trends, start, end time.Time) {
	days := len(tr.Days)
	tr.Seismicity, tr.RSAM, tr.Tilt = Part{State: "not_configured"}, Part{State: "not_configured"}, Part{State: "not_configured"}
	if s.Sources == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	var mu sync.Mutex
	wg.Add(4)
	go func() {
		defer wg.Done()
		sz, err := s.Sources.Seismicity(ctx, tr.VolcanoID, start, end)
		if err != nil {
			tr.Seismicity = partErr(err)
			return
		}
		p := Part{State: "ok", Types: sz.Types, Counts: map[string][]float64{}}
		for _, typ := range sz.Types {
			row := make([]float64, days)
			for j, b := range sz.Bins {
				if i := dayIndex(start, days, b); i >= 0 && j < len(sz.Counts[typ]) {
					row[i] += sz.Counts[typ][j]
				}
			}
			p.Counts[typ] = row
		}
		tr.Seismicity = p
	}()
	go func() {
		defer wg.Done()
		doc, err := s.Sources.Network(ctx)
		if err != nil {
			tr.RSAM = partErr(err)
			return
		}
		var st *wire.Site
		for i := range doc.Sites {
			x := &doc.Sites[i]
			if x.Kind == wire.SiteStation && x.Code != "" && x.RetiredAt == nil && slices.Contains(x.Monitors, tr.VolcanoID) && (st == nil || x.Code < st.Code) {
				st = x
			}
		}
		if st == nil {
			tr.RSAM = Part{State: "unavailable", Error: "no station monitors the volcano"}
			return
		}
		sid := "FDSN:" + strings.Join([]string{st.NetworkCode, st.Code, "RS", "U", "X", "Z"}, "_")
		var pts []SeriesPoint
		for from := start; from.Before(end); from = from.Add(seriesSpan) {
			to := from.Add(seriesSpan)
			if to.After(end) {
				to = end
			}
			part, err := s.Sources.Series(ctx, sid, from, to, int(to.Sub(from).Hours()))
			if err != nil {
				tr.RSAM = partErr(err)
				return
			}
			pts = append(pts, part...)
		}
		tr.RSAM = Part{State: "ok", Station: st.Code, Values: dailyMedian(start, days, func(add func(time.Time, float64)) {
			for _, p := range pts {
				if v, ok := p.value(); ok {
					add(p.T, v)
				}
			}
		})}
	}()
	go func() {
		defer wg.Done()
		stations, err := s.Sources.TiltStations(ctx, tr.VolcanoID)
		if err != nil {
			tr.Tilt = partErr(err)
			return
		}
		if len(stations) == 0 {
			tr.Tilt = Part{State: "unavailable", Error: "no tiltmeter"}
			return
		}
		slices.Sort(stations)
		ts, err := s.Sources.TiltSeries(ctx, tr.VolcanoID, stations[0], start, end)
		if err != nil {
			tr.Tilt = partErr(err)
			return
		}
		tr.Tilt = Part{State: "ok", Station: stations[0], Unit: "µrad", Values: dailyMedian(start, days, func(add func(time.Time, float64)) {
			for i, t := range ts.T {
				if i < len(ts.Radial) && ts.Radial[i] != nil {
					add(t, *ts.Radial[i])
				}
			}
		})}
	}()
	go func() {
		defer wg.Done()
		lv, err := s.Sources.ActivityLevels(ctx, tr.VolcanoID)
		if err != nil {
			return
		}
		mu.Lock()
		defer mu.Unlock()
		for _, h := range lv.History {
			if !h.At.Before(start) && h.At.Before(end) {
				tr.Markers = append(tr.Markers, Marker{At: h.At, Kind: "activity_level", Label: h.Level, Level: h.Level})
			}
		}
	}()
	wg.Wait()
}

func dailyMedian(start time.Time, days int, each func(add func(time.Time, float64))) []*float64 {
	vals := make([][]float64, days)
	each(func(t time.Time, v float64) {
		if i := dayIndex(start, days, t); i >= 0 {
			vals[i] = append(vals[i], v)
		}
	})
	out := make([]*float64, days)
	for i, v := range vals {
		if len(v) > 0 {
			out[i] = ptr(round(median(v), 3))
		}
	}
	return out
}

func (s *Service) trendRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/trends", pRead, func(c *call) {
		v := c.Query("volcano")
		if v == "" {
			api.Bad("volcano is required")
		}
		days := c.intQuery("days", 30, 7, 366)
		start := dayStart(c.Now).Add(-time.Duration(days-1) * 24 * time.Hour)
		end := start.Add(time.Duration(days) * 24 * time.Hour)
		tr := Trends{VolcanoID: v, Markers: []Marker{}}
		for i := 0; i < days; i++ {
			tr.Days = append(tr.Days, start.Add(time.Duration(i)*24*time.Hour).Format("2006-01-02"))
		}
		c.read(func(t tx) {
			tr.Flux = dailyFlux(t, v, start, days)
			var rs []Reading
			t.List(kReadings, docstore.Match("volcano_id", v).Between(start, end), &rs)
			tr.Ratios = dailyRatios(rs, start, days)
			var recs []AlarmRecord
			t.List(kAlarms, docstore.Match("volcano_id", v).Between(start, end), &recs)
			for _, r := range recs {
				tr.Markers = append(tr.Markers, Marker{At: r.Since, Kind: "gas_alarm", Label: r.Kind, Level: r.Level})
			}
			var camps []Campaign
			t.List(kCampaigns, docstore.Match("volcano_id", v), &camps)
			for _, cp := range camps {
				if at, err := time.Parse("2006-01-02", cp.StartedOn); err == nil && !at.Before(start) && at.Before(end) {
					tr.Markers = append(tr.Markers, Marker{At: at, Kind: "campaign", Label: cp.Title})
				}
			}
		})
		s.external(c.Ctx(), &tr, start, end)
		slices.SortFunc(tr.Markers, func(a, b Marker) int { return a.At.Compare(b.At) })
		c.Reply(200, tr)
	})
}
