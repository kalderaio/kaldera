package obslog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// ErrNoSource is what a source answers when its service is not configured.
var ErrNoSource = errors.New("obslog: source not configured")

// Sources is what a report's data is read from, each from the service that owns it, as obslog's own principal.
type Sources interface {
	Volcanoes(ctx context.Context) ([]Volcano, error)
	Seismicity(ctx context.Context, volcano string, from, to time.Time, bin string) (*Seismicity, error)
	ActivityLevels(ctx context.Context, volcano string) (*ActivityLevels, error)
	Assessments(ctx context.Context, volcano string, from, to time.Time) ([]AssessmentRef, error)
	Network(ctx context.Context) (*wire.NetworkDocument, error)
	Series(ctx context.Context, sid string, from, to time.Time, maxPoints int) ([]SeriesPoint, error)
	Baselines(ctx context.Context, volcano string, from, to time.Time) ([]Baseline, error)
	TiltStations(ctx context.Context, volcano string) ([]string, error)
	TiltSeries(ctx context.Context, volcano, station string, from, to time.Time) (*TiltSeries, error)
	Rivers(ctx context.Context) ([]River, error)
	RainSeries(ctx context.Context, river string, from, to time.Time) (*RainSeries, error)
	FlowEvents(ctx context.Context) ([]FlowEvent, error)
	Lahars(ctx context.Context) ([]Lahar, error)
	Notices(ctx context.Context, volcano string, from, to time.Time) ([]Notice, error)
	EventTypes(ctx context.Context) ([]EventType, error)
	EDMLines(ctx context.Context, volcano string, from, to time.Time) ([]EDMLine, error)
	EDMSeries(ctx context.Context, volcano, line string, from, to time.Time) (*LineSeries, error)
	BaselineSeries(ctx context.Context, volcano, baseline string, from, to time.Time) (*LineSeries, error)
	Gauges(ctx context.Context) ([]Gauge, error)
	GaugeRain(ctx context.Context, gauge string, from, to time.Time) (*RainSeries, error)
}

type Volcano struct {
	ID          string `json:"id"`
	DisplayName string `json:"display_name"`
	Timezone    string `json:"timezone"`
}

type Seismicity struct {
	Bins    []time.Time          `json:"bins"`
	Types   []string             `json:"types"`
	Counts  map[string][]float64 `json:"counts"`
	EnergyJ map[string][]float64 `json:"energy_j"`
}

type ActivityLevels struct {
	Current *struct {
		Level string    `json:"level"`
		Since time.Time `json:"since"`
	} `json:"current"`
	History []struct {
		Level        string    `json:"level"`
		Previous     *string   `json:"previous"`
		At           time.Time `json:"at"`
		AssessmentID string    `json:"assessment_id"`
	} `json:"history"`
}

type AssessmentRef struct {
	ID          string     `json:"id"`
	Kind        string     `json:"kind"`
	Level       *string    `json:"level"`
	PeriodStart time.Time  `json:"period_start"`
	PeriodEnd   time.Time  `json:"period_end"`
	PublishedAt *time.Time `json:"published_at"`
	SummaryEN   string     `json:"summary_en"`
	SummaryID   string     `json:"summary_id"`
}

type SeriesPoint struct {
	T   time.Time `json:"t"`
	V   *float64  `json:"v"`
	Min *float64  `json:"min"`
	Max *float64  `json:"max"`
}

type Baseline struct {
	ID       string  `json:"id"`
	A        string  `json:"a"`
	B        string  `json:"b"`
	LengthM  float64 `json:"length_m"`
	ChangeMM float64 `json:"change_mm"`
	Rate     float64 `json:"rate"`
	NEpochs  int     `json:"n_epochs"`
}

type TiltSeries struct {
	Station string      `json:"station"`
	T       []time.Time `json:"t"`
	Radial  []*float64  `json:"radial"`
}

type River struct {
	ID          string `json:"id"`
	VolcanoID   string `json:"volcano_id"`
	DisplayName string `json:"display_name"`
	Sector      string `json:"sector"`
}

type RainSeries struct {
	From   time.Time  `json:"from"`
	StepS  int        `json:"step_s"`
	Values []*float64 `json:"values"`
}

type FlowEvent struct {
	ID         string    `json:"id"`
	RiverID    string    `json:"river_id"`
	DetectedAt time.Time `json:"detected_at"`
	Status     string    `json:"status"`
}

type Lahar struct {
	ID         string     `json:"id"`
	RiverID    string     `json:"river_id"`
	StartedAt  time.Time  `json:"started_at"`
	EndedAt    *time.Time `json:"ended_at"`
	FurthestKm *float64   `json:"furthest_km"`
	VolumeM3   *float64   `json:"volume_m3"`
}

type Notice struct {
	ID           string     `json:"id"`
	Volcano      string     `json:"volcano"`
	Number       *string    `json:"number"`
	SentAt       *time.Time `json:"sent_at"`
	CurrentCode  string     `json:"current_code"`
	PreviousCode *string    `json:"previous_code"`
	CloudHeightM *float64   `json:"cloud_height_m"`
	Status       string     `json:"status"`
}

// HTTPSources reads the owning services' APIs. A base URL left empty is a source not configured.
type HTTPSources struct {
	Events, FDSNWS, Registry, Deformation, Lahar, Aviation string
	Token, TokenFile                                       string
	HTTP                                                   *http.Client
}

func (h *HTTPSources) token() (string, error) {
	if h.TokenFile == "" {
		return h.Token, nil
	}
	b, err := os.ReadFile(h.TokenFile)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(b)), nil
}

// SourceError is an owning service's refusal, kept with its status so a report can say why a section is missing.
type SourceError struct {
	Status int
	Msg    string
}

func (e *SourceError) Error() string { return fmt.Sprintf("%d %s", e.Status, e.Msg) }

func (h *HTTPSources) get(ctx context.Context, base, path string, q url.Values, out any) error {
	if base == "" {
		return ErrNoSource
	}
	tok, err := h.token()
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
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	c := h.HTTP
	if c == nil {
		c = &http.Client{Timeout: 15 * time.Second}
	}
	res, err := c.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNoContent {
		return nil
	}
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 16<<20))
	if res.StatusCode >= 300 {
		var e struct{ Error string }
		_ = json.Unmarshal(raw, &e)
		if e.Error == "" {
			e.Error = http.StatusText(res.StatusCode)
		}
		return &SourceError{res.StatusCode, e.Error}
	}
	return json.Unmarshal(raw, out)
}

func rfc(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func (h *HTTPSources) Volcanoes(ctx context.Context) ([]Volcano, error) {
	var r struct{ Volcanoes []Volcano }
	err := h.get(ctx, h.Events, "/v1/volcanoes", nil, &r)
	return r.Volcanoes, err
}

func (h *HTTPSources) Seismicity(ctx context.Context, volcano string, from, to time.Time, bin string) (*Seismicity, error) {
	var r Seismicity
	q := url.Values{"volcano": {volcano}, "start": {rfc(from)}, "end": {rfc(to)}, "bin": {bin}}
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

func (h *HTTPSources) Assessments(ctx context.Context, volcano string, from, to time.Time) ([]AssessmentRef, error) {
	var r struct{ Assessments []AssessmentRef }
	q := url.Values{"volcano": {volcano}, "status": {"published"}, "start": {rfc(from)}, "end": {rfc(to)}, "limit": {"50"}}
	err := h.get(ctx, h.Events, "/v1/assessments", q, &r)
	return r.Assessments, err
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

func (h *HTTPSources) Baselines(ctx context.Context, volcano string, from, to time.Time) ([]Baseline, error) {
	var r struct{ Baselines []Baseline }
	err := h.get(ctx, h.Deformation, "/v1/baselines", url.Values{"volcano": {volcano}, "from": {rfc(from)}, "to": {rfc(to)}}, &r)
	return r.Baselines, err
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

func (h *HTTPSources) Rivers(ctx context.Context) ([]River, error) {
	var r struct{ Rivers []River }
	err := h.get(ctx, h.Lahar, "/v1/rivers", nil, &r)
	return r.Rivers, err
}

func (h *HTTPSources) RainSeries(ctx context.Context, river string, from, to time.Time) (*RainSeries, error) {
	var r RainSeries
	q := url.Values{"river": {river}, "from": {rfc(from)}, "to": {rfc(to)}, "step": {"3600"}}
	if err := h.get(ctx, h.Lahar, "/v1/rain/series", q, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

func (h *HTTPSources) FlowEvents(ctx context.Context) ([]FlowEvent, error) {
	var r struct{ Events []FlowEvent }
	err := h.get(ctx, h.Lahar, "/v1/flow-events", nil, &r)
	return r.Events, err
}

func (h *HTTPSources) Lahars(ctx context.Context) ([]Lahar, error) {
	var r struct{ Lahars []Lahar }
	err := h.get(ctx, h.Lahar, "/v1/lahars", nil, &r)
	return r.Lahars, err
}

func (h *HTTPSources) Notices(ctx context.Context, volcano string, from, to time.Time) ([]Notice, error) {
	var r struct{ Notices []Notice }
	q := url.Values{"volcano": {volcano}, "status": {"sent"}, "from": {rfc(from)}, "to": {rfc(to)}}
	err := h.get(ctx, h.Aviation, "/v1/notices", q, &r)
	return r.Notices, err
}

func (h *HTTPSources) EventTypes(ctx context.Context) ([]EventType, error) {
	var r struct{ Types []EventType }
	err := h.get(ctx, h.Events, "/v1/event-types", nil, &r)
	return r.Types, err
}

func (h *HTTPSources) EDMLines(ctx context.Context, volcano string, from, to time.Time) ([]EDMLine, error) {
	var r struct{ Lines []EDMLine }
	err := h.get(ctx, h.Deformation, "/v1/edm/lines", url.Values{"volcano": {volcano}, "from": {rfc(from)}, "to": {rfc(to)}}, &r)
	return r.Lines, err
}

func (h *HTTPSources) EDMSeries(ctx context.Context, volcano, line string, from, to time.Time) (*LineSeries, error) {
	var r struct {
		Measurements []struct {
			MeasuredAt time.Time `json:"measured_at"`
			DistanceM  float64   `json:"distance_m"`
		}
	}
	q := url.Values{"volcano": {volcano}, "from": {rfc(from)}, "to": {rfc(to)}}
	if err := h.get(ctx, h.Deformation, "/v1/edm/lines/"+url.PathEscape(line)+"/measurements", q, &r); err != nil {
		return nil, err
	}
	out := &LineSeries{ID: line, Kind: "edm", T: []time.Time{}, Metres: []float64{}}
	for _, m := range r.Measurements {
		out.T, out.Metres = append(out.T, m.MeasuredAt.UTC()), append(out.Metres, round(m.DistanceM, 4))
	}
	return out, nil
}

// BaselineSeries turns the service's change in mm from the first epoch into lengths.
func (h *HTTPSources) BaselineSeries(ctx context.Context, volcano, baseline string, from, to time.Time) (*LineSeries, error) {
	var r struct {
		LengthM float64     `json:"length_m"`
		T       []time.Time `json:"t"`
		DL      []*float64  `json:"dl"`
	}
	q := url.Values{"volcano": {volcano}, "from": {rfc(from)}, "to": {rfc(to)}}
	if err := h.get(ctx, h.Deformation, "/v1/baselines/"+url.PathEscape(baseline)+"/series", q, &r); err != nil {
		return nil, err
	}
	out := &LineSeries{ID: baseline, Kind: "gnss", T: []time.Time{}, Metres: []float64{}}
	for i, t := range r.T {
		if i < len(r.DL) && r.DL[i] != nil {
			out.T, out.Metres = append(out.T, t.UTC()), append(out.Metres, round(r.LengthM+*r.DL[i]/1000, 4))
		}
	}
	return out, nil
}

func (h *HTTPSources) Gauges(ctx context.Context) ([]Gauge, error) {
	var r struct{ Gauges []Gauge }
	err := h.get(ctx, h.Lahar, "/v1/gauges", nil, &r)
	return r.Gauges, err
}

func (h *HTTPSources) GaugeRain(ctx context.Context, gauge string, from, to time.Time) (*RainSeries, error) {
	var r RainSeries
	q := url.Values{"gauge": {gauge}, "from": {rfc(from)}, "to": {rfc(to)}, "step": {fmt.Sprint(int(rainStep.Seconds()))}}
	if err := h.get(ctx, h.Lahar, "/v1/rain/series", q, &r); err != nil {
		return nil, err
	}
	return &r, nil
}
