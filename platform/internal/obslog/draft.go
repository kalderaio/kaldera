package obslog

import (
	"context"
	"errors"
	"math"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

// Snapshot is a report's data over its period, read from the owning services when the draft is made or refreshed and
// frozen with the report when it is signed. Each section says whether it could be read.
type Snapshot struct {
	ComputedAt   time.Time           `json:"computed_at"`
	Bin          string              `json:"bin"`
	Bins         []time.Time         `json:"bins"`
	Seismicity   SeismicitySection   `json:"seismicity"`
	RSAM         RSAMSection         `json:"rsam"`
	Deformation  DeformationSection  `json:"deformation"`
	Lahar        LaharSection        `json:"lahar"`
	Aviation     AviationSection     `json:"aviation"`
	Observations ObservationsSection `json:"observations"`
	Level        LevelSection        `json:"level"`
}

// Section is how a part was read: ok, unavailable (the service failed), forbidden (obslog may not read it) or
// not_configured.
type Section struct {
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
}

type SeismicitySection struct {
	Section
	Types   []string             `json:"types"`
	Counts  map[string][]float64 `json:"counts"`
	Total   []float64            `json:"total"`
	Totals  map[string]int       `json:"totals"`
	Events  int                  `json:"events"`
	EnergyJ float64              `json:"energy_j"`
}

type StationSeries struct {
	Station string     `json:"station"`
	SID     string     `json:"sid"`
	Level   []*float64 `json:"level"`
	Peak    []*float64 `json:"peak"`
}

type RSAMSection struct {
	Section
	Stations []StationSeries `json:"stations"`
}

type TiltPart struct {
	Station string      `json:"station"`
	T       []time.Time `json:"t"`
	Radial  []*float64  `json:"radial"`
	// ChangeURad is the radial tilt's change over the window, µrad.
	ChangeURad *float64 `json:"change_urad"`
}

type DeformationSection struct {
	Section
	WindowFrom time.Time  `json:"window_from"`
	WindowTo   time.Time  `json:"window_to"`
	Baselines  []Baseline `json:"baselines"`
	Tilt       []TiltPart `json:"tilt"`
}

type RiverRain struct {
	River       string     `json:"river"`
	DisplayName string     `json:"display_name"`
	MM          []*float64 `json:"mm"`
	TotalMM     float64    `json:"total_mm"`
}

type LaharSection struct {
	Section
	Rain       []RiverRain `json:"rain"`
	FlowEvents []FlowEvent `json:"flow_events"`
	Lahars     []Lahar     `json:"lahars"`
}

type AviationSection struct {
	Section
	Notices []Notice `json:"notices"`
}

// DirectionTotal is what was seen going one way over the period.
type DirectionTotal struct {
	Direction string   `json:"direction"`
	Count     int      `json:"count"`
	MaxRunout *float64 `json:"max_runout_m"`
}

// EntryBrief is an entry as the report keeps it.
type EntryBrief struct {
	ID            string     `json:"id"`
	PostID        string     `json:"post_id"`
	ObservedAt    time.Time  `json:"observed_at"`
	Summit        string     `json:"summit"`
	Plume         Plume      `json:"plume"`
	Activity      []Activity `json:"activity"`
	Incandescence string     `json:"incandescence"`
	Sounds        []string   `json:"sounds"`
	Notes         string     `json:"notes"`
	Frames        []Frame    `json:"frames"`
}

type ObservationsSection struct {
	Section
	Entries          int              `json:"entries"`
	Posts            []string         `json:"posts"`
	PlumeHeightM     []*float64       `json:"plume_height_m"`
	Events           []int            `json:"events"`
	Incandescence    []int            `json:"incandescence"`
	MaxRunoutM       *float64         `json:"max_runout_m"`
	ByDirection      []DirectionTotal `json:"by_direction"`
	ByPlace          []PlaceTotal     `json:"by_place"`
	PlumeMinM        *float64         `json:"plume_min_m"`
	PlumeColours     []string         `json:"plume_colours"`
	PlumeIntensities []string         `json:"plume_intensities"`
	SummitSeen       int              `json:"summit_seen"`
	Shifts           int              `json:"shifts"`
	ShiftsSigned     int              `json:"shifts_signed"`
	Items            []EntryBrief     `json:"items"`
}

type LevelChange struct {
	Level    string    `json:"level"`
	Previous *string   `json:"previous"`
	At       time.Time `json:"at"`
}

type LevelSection struct {
	Section
	AtStart     *string         `json:"at_start"`
	AtEnd       *string         `json:"at_end"`
	Changes     []LevelChange   `json:"changes"`
	Assessments []AssessmentRef `json:"assessments"`
}

var directions = []string{"N", "NE", "E", "SE", "S", "SW", "W", "NW"}

var incandescenceRank = map[string]int{"none": 0, "weak": 1, "moderate": 2, "strong": 3}

func partOf(err error) Section {
	var se *SourceError
	switch {
	case err == nil:
		return Section{Status: "ok"}
	case errors.Is(err, ErrNoSource):
		return Section{Status: "not_configured"}
	case errors.As(err, &se) && (se.Status == 401 || se.Status == 403):
		return Section{Status: "forbidden", Error: se.Msg}
	default:
		return Section{Status: "unavailable", Error: err.Error()}
	}
}

// compute assembles a report's data. The owning services are read in parallel; the log is read from the store.
func (s *Service) compute(ctx context.Context, volcano string, p period, loc *time.Location, read func(fn func(t tx))) *Snapshot {
	bins := p.bins(loc)
	snap := &Snapshot{ComputedAt: s.now(), Bin: p.bin, Bins: make([]time.Time, len(bins))}
	for i, b := range bins {
		snap.Bins[i] = b.UTC()
	}
	src := s.Sources
	if src == nil {
		src = noSources{}
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	run := func(fn func()) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			fn()
		}()
	}
	run(func() { snap.Seismicity = seismicity(ctx, src, volcano, p, bins) })
	run(func() { snap.RSAM = rsam(ctx, src, volcano, p, bins) })
	run(func() { snap.Deformation = deformation(ctx, src, volcano, p) })
	run(func() { snap.Lahar = lahar(ctx, src, volcano, p, bins) })
	run(func() { snap.Aviation = aviation(ctx, src, volcano, p) })
	run(func() { snap.Level = level(ctx, src, volcano, p) })
	wg.Wait()
	read(func(t tx) { snap.Observations = observations(t, volcano, p, bins) })
	return snap
}

func seismicity(ctx context.Context, src Sources, volcano string, p period, bins []time.Time) SeismicitySection {
	out := SeismicitySection{Types: []string{}, Counts: map[string][]float64{}, Total: make([]float64, len(bins)), Totals: map[string]int{}}
	r, err := src.Seismicity(ctx, volcano, p.start, p.end, p.bin)
	out.Section = partOf(err)
	if err != nil || r == nil {
		return out
	}
	out.Types = append(out.Types, r.Types...)
	for _, typ := range r.Types {
		row := make([]float64, len(bins))
		for k, at := range r.Bins {
			i := index(bins, p.end, at)
			if i < 0 || k >= len(r.Counts[typ]) {
				continue
			}
			n := r.Counts[typ][k]
			row[i] += n
			out.Total[i] += n
			out.Totals[typ] += int(n)
			out.Events += int(n)
			if k < len(r.EnergyJ[typ]) {
				out.EnergyJ += r.EnergyJ[typ][k]
			}
		}
		out.Counts[typ] = row
	}
	return out
}

// volcanoStations are the registry's stations that monitor the volcano and are not retired.
func volcanoStations(d *wire.NetworkDocument, volcano string) []wire.Site {
	var out []wire.Site
	for _, st := range d.Sites {
		if st.Kind == wire.SiteStation && st.Code != "" && st.RetiredAt == nil && slices.Contains(st.Monitors, volcano) {
			out = append(out, st)
		}
	}
	slices.SortFunc(out, func(a, b wire.Site) int { return strings.Compare(a.Code, b.Code) })
	return out
}

// rsam reads each station's RSAM stream (location RS) and gives each bin the median of its low values (the
// background) and the highest value.
func rsam(ctx context.Context, src Sources, volcano string, p period, bins []time.Time) RSAMSection {
	out := RSAMSection{Stations: []StationSeries{}}
	doc, err := src.Network(ctx)
	if err != nil {
		out.Section = partOf(err)
		return out
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	var firstErr error
	for _, st := range volcanoStations(doc, volcano) {
		sid := "FDSN:" + strings.Join([]string{st.NetworkCode, st.Code, "RS", "U", "X", "Z"}, "_")
		wg.Add(1)
		go func(code, sid string) {
			defer wg.Done()
			pts, err := src.Series(ctx, sid, p.start, p.end, min(len(bins)*6, 2000))
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				if firstErr == nil {
					firstErr = err
				}
				return
			}
			if len(pts) == 0 {
				return
			}
			level, peak := reduceSeries(pts, bins, p.end)
			out.Stations = append(out.Stations, StationSeries{Station: code, SID: sid, Level: level, Peak: peak})
		}(st.Code, sid)
	}
	wg.Wait()
	slices.SortFunc(out.Stations, func(a, b StationSeries) int { return strings.Compare(a.Station, b.Station) })
	if len(out.Stations) == 0 && firstErr != nil {
		out.Section = partOf(firstErr)
	} else {
		out.Section = Section{Status: "ok"}
	}
	return out
}

func reduceSeries(pts []SeriesPoint, bins []time.Time, end time.Time) (level, peak []*float64) {
	lows := make([][]float64, len(bins))
	peak = make([]*float64, len(bins))
	for _, pt := range pts {
		i := index(bins, end, pt.T)
		if i < 0 {
			continue
		}
		lo, hi := pt.Min, pt.Max
		if pt.V != nil {
			lo, hi = pt.V, pt.V
		}
		if lo == nil || hi == nil {
			continue
		}
		lows[i] = append(lows[i], *lo)
		if v := round(*hi, 3); peak[i] == nil || v > *peak[i] {
			peak[i] = &v
		}
	}
	level = make([]*float64, len(bins))
	for i, l := range lows {
		if len(l) > 0 {
			v := round(median(l), 3)
			level[i] = &v
		}
	}
	return level, peak
}

func median(v []float64) float64 {
	s := slices.Clone(v)
	sort.Float64s(s)
	n := len(s)
	if n%2 == 1 {
		return s[n/2]
	}
	return (s[n/2-1] + s[n/2]) / 2
}

func round(v float64, places int) float64 {
	f := math.Pow(10, float64(places))
	return math.Round(v*f) / f
}

// deformation reads line-length changes over the period, or over the 30 days before its end when the period is too
// short for daily solutions to show a change, and each tiltmeter's radial tilt over the same window.
func deformation(ctx context.Context, src Sources, volcano string, p period) DeformationSection {
	out := DeformationSection{Baselines: []Baseline{}, Tilt: []TiltPart{}, WindowFrom: p.start.UTC(), WindowTo: p.end.UTC()}
	if p.end.Sub(p.start) < 7*24*time.Hour {
		out.WindowFrom = p.end.Add(-30 * 24 * time.Hour).UTC()
	}
	bl, err := src.Baselines(ctx, volcano, out.WindowFrom, out.WindowTo)
	out.Section = partOf(err)
	if err != nil {
		return out
	}
	sort.SliceStable(bl, func(i, j int) bool { return math.Abs(bl[i].ChangeMM) > math.Abs(bl[j].ChangeMM) })
	out.Baselines = append(out.Baselines, bl...)
	if stations, err := src.TiltStations(ctx, volcano); err == nil {
		for _, st := range stations {
			ts, err := src.TiltSeries(ctx, volcano, st, out.WindowFrom, out.WindowTo)
			if err != nil || ts == nil || len(ts.T) == 0 {
				continue
			}
			part := TiltPart{Station: st, T: make([]time.Time, len(ts.T)), Radial: ts.Radial}
			for i, at := range ts.T {
				part.T[i] = at.UTC()
			}
			var first, last *float64
			for _, v := range ts.Radial {
				if v != nil {
					if first == nil {
						first = v
					}
					last = v
				}
			}
			if first != nil && last != nil {
				d := round(*last-*first, 2)
				part.ChangeURad = &d
			}
			out.Tilt = append(out.Tilt, part)
		}
	}
	return out
}

func lahar(ctx context.Context, src Sources, volcano string, p period, bins []time.Time) LaharSection {
	out := LaharSection{Rain: []RiverRain{}, FlowEvents: []FlowEvent{}, Lahars: []Lahar{}}
	rivers, err := src.Rivers(ctx)
	out.Section = partOf(err)
	if err != nil {
		return out
	}
	mine := map[string]bool{}
	for _, r := range rivers {
		if r.VolcanoID != volcano {
			continue
		}
		mine[r.ID] = true
		rs, err := src.RainSeries(ctx, r.ID, p.start, p.end)
		if err != nil || rs == nil {
			continue
		}
		rr := RiverRain{River: r.ID, DisplayName: r.DisplayName, MM: make([]*float64, len(bins))}
		for k, v := range rs.Values {
			if v == nil {
				continue
			}
			i := index(bins, p.end, rs.From.Add(time.Duration(k*rs.StepS)*time.Second))
			if i < 0 {
				continue
			}
			sum := *v
			if rr.MM[i] != nil {
				sum += *rr.MM[i]
			}
			sum = round(sum, 1)
			rr.MM[i] = &sum
			rr.TotalMM += *v
		}
		rr.TotalMM = round(rr.TotalMM, 1)
		out.Rain = append(out.Rain, rr)
	}
	if fe, err := src.FlowEvents(ctx); err == nil {
		for _, e := range fe {
			if mine[e.RiverID] && !e.DetectedAt.Before(p.start) && e.DetectedAt.Before(p.end) {
				out.FlowEvents = append(out.FlowEvents, e)
			}
		}
	}
	if ls, err := src.Lahars(ctx); err == nil {
		for _, l := range ls {
			ended := l.EndedAt == nil || !l.EndedAt.Before(p.start)
			if mine[l.RiverID] && l.StartedAt.Before(p.end) && ended {
				out.Lahars = append(out.Lahars, l)
			}
		}
	}
	return out
}

func aviation(ctx context.Context, src Sources, volcano string, p period) AviationSection {
	out := AviationSection{Notices: []Notice{}}
	ns, err := src.Notices(ctx, volcano, p.start, p.end)
	out.Section = partOf(err)
	for _, n := range ns {
		if n.SentAt != nil && !n.SentAt.Before(p.start) && n.SentAt.Before(p.end) {
			out.Notices = append(out.Notices, n)
		}
	}
	sort.SliceStable(out.Notices, func(i, j int) bool { return out.Notices[i].SentAt.Before(*out.Notices[j].SentAt) })
	return out
}

func level(ctx context.Context, src Sources, volcano string, p period) LevelSection {
	out := LevelSection{Changes: []LevelChange{}, Assessments: []AssessmentRef{}}
	lv, err := src.ActivityLevels(ctx, volcano)
	out.Section = partOf(err)
	if err != nil || lv == nil {
		return out
	}
	hist := slices.Clone(lv.History)
	sort.SliceStable(hist, func(i, j int) bool { return hist[i].At.Before(hist[j].At) })
	for _, h := range hist {
		l := h.Level
		if !h.At.After(p.start) {
			out.AtStart = &l
		}
		if h.At.Before(p.end) {
			out.AtEnd = &l
		}
		if h.At.After(p.start) && h.At.Before(p.end) {
			out.Changes = append(out.Changes, LevelChange{Level: h.Level, Previous: h.Previous, At: h.At})
		}
	}
	if as, err := src.Assessments(ctx, volcano, p.start, p.end); err == nil {
		out.Assessments = append(out.Assessments, as...)
	}
	return out
}

func observations(t tx, volcano string, p period, bins []time.Time) ObservationsSection {
	out := ObservationsSection{Section: Section{Status: "ok"}, Posts: []string{}, PlumeHeightM: make([]*float64, len(bins)), Events: make([]int, len(bins)),
		Incandescence: make([]int, len(bins)), ByDirection: []DirectionTotal{}, PlumeColours: []string{}, PlumeIntensities: []string{}, Items: []EntryBrief{}}
	entries := entriesWhere(t, map[string]string{"volcano": volcano}, docstore.Stamp(p.end), 0)
	byDir := map[string]*DirectionTotal{}
	posts := map[string]bool{}
	var within []*Entry
	for i := len(entries) - 1; i >= 0; i-- {
		e := entries[i]
		if e.ObservedAt.Before(p.start) {
			continue
		}
		k := index(bins, p.end, e.ObservedAt)
		if k < 0 {
			continue
		}
		out.Entries++
		within = append(within, e)
		posts[e.PostID] = true
		if e.Summit != "covered" {
			out.SummitSeen++
		}
		if e.Plume.Observed && e.Plume.HeightM != nil && (out.PlumeHeightM[k] == nil || *e.Plume.HeightM > *out.PlumeHeightM[k]) {
			h := *e.Plume.HeightM
			out.PlumeHeightM[k] = &h
		}
		if e.Plume.Observed {
			if h := e.Plume.HeightM; h != nil && (out.PlumeMinM == nil || *h < *out.PlumeMinM) {
				low := *h
				out.PlumeMinM = &low
			}
			if c := e.Plume.Colour; c != "" && !slices.Contains(out.PlumeColours, c) {
				out.PlumeColours = append(out.PlumeColours, c)
			}
			if n := e.Plume.Intensity; n != "" && !slices.Contains(out.PlumeIntensities, n) {
				out.PlumeIntensities = append(out.PlumeIntensities, n)
			}
		}
		if r := incandescenceRank[e.Incandescence]; r > out.Incandescence[k] {
			out.Incandescence[k] = r
		}
		for _, a := range e.Activity {
			out.Events[k] += a.Count
			d := byDir[a.Direction]
			if d == nil {
				d = &DirectionTotal{Direction: a.Direction}
				byDir[a.Direction] = d
			}
			d.Count += a.Count
			if a.RunoutM != nil {
				if d.MaxRunout == nil || *a.RunoutM > *d.MaxRunout {
					v := *a.RunoutM
					d.MaxRunout = &v
				}
				if out.MaxRunoutM == nil || *a.RunoutM > *out.MaxRunoutM {
					v := *a.RunoutM
					out.MaxRunoutM = &v
				}
			}
		}
		if len(out.Items) < 300 {
			out.Items = append(out.Items, EntryBrief{ID: e.ID, PostID: e.PostID, ObservedAt: e.ObservedAt, Summit: e.Summit, Plume: e.Plume, Activity: e.Activity,
				Incandescence: e.Incandescence, Sounds: e.Sounds, Notes: e.Notes, Frames: e.Frames})
		}
	}
	for _, d := range directions {
		if v, ok := byDir[d]; ok {
			out.ByDirection = append(out.ByDirection, *v)
		}
	}
	out.ByPlace = placeTotals(within)
	for id := range posts {
		out.Posts = append(out.Posts, id)
	}
	sort.Strings(out.Posts)
	for _, sh := range shiftsWhere(t, map[string]string{"volcano": volcano}, 0) {
		if sh.Start.Before(p.end) && sh.End.After(p.start) {
			out.Shifts++
			if sh.Status == "signed" {
				out.ShiftsSigned++
			}
		}
	}
	return out
}

// noSources answers every read as not configured.
type noSources struct{}

func (noSources) Volcanoes(context.Context) ([]Volcano, error) { return nil, ErrNoSource }
func (noSources) Seismicity(context.Context, string, time.Time, time.Time, string) (*Seismicity, error) {
	return nil, ErrNoSource
}
func (noSources) ActivityLevels(context.Context, string) (*ActivityLevels, error) {
	return nil, ErrNoSource
}
func (noSources) Assessments(context.Context, string, time.Time, time.Time) ([]AssessmentRef, error) {
	return nil, ErrNoSource
}
func (noSources) Network(context.Context) (*wire.NetworkDocument, error) { return nil, ErrNoSource }
func (noSources) Series(context.Context, string, time.Time, time.Time, int) ([]SeriesPoint, error) {
	return nil, ErrNoSource
}
func (noSources) Baselines(context.Context, string, time.Time, time.Time) ([]Baseline, error) {
	return nil, ErrNoSource
}
func (noSources) TiltStations(context.Context, string) ([]string, error) { return nil, ErrNoSource }
func (noSources) TiltSeries(context.Context, string, string, time.Time, time.Time) (*TiltSeries, error) {
	return nil, ErrNoSource
}
func (noSources) Rivers(context.Context) ([]River, error) { return nil, ErrNoSource }
func (noSources) RainSeries(context.Context, string, time.Time, time.Time) (*RainSeries, error) {
	return nil, ErrNoSource
}
func (noSources) FlowEvents(context.Context) ([]FlowEvent, error) { return nil, ErrNoSource }
func (noSources) Lahars(context.Context) ([]Lahar, error)         { return nil, ErrNoSource }
func (noSources) Notices(context.Context, string, time.Time, time.Time) ([]Notice, error) {
	return nil, ErrNoSource
}

func (noSources) EventTypes(context.Context) ([]EventType, error) { return nil, ErrNoSource }
func (noSources) EDMLines(context.Context, string, time.Time, time.Time) ([]EDMLine, error) {
	return nil, ErrNoSource
}
func (noSources) EDMSeries(context.Context, string, string, time.Time, time.Time) (*LineSeries, error) {
	return nil, ErrNoSource
}
func (noSources) BaselineSeries(context.Context, string, string, time.Time, time.Time) (*LineSeries, error) {
	return nil, ErrNoSource
}
func (noSources) Gauges(context.Context) ([]Gauge, error) { return nil, ErrNoSource }
func (noSources) GaugeRain(context.Context, string, time.Time, time.Time) (*RainSeries, error) {
	return nil, ErrNoSource
}
