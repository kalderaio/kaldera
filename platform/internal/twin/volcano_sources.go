package twin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"time"
)

// VolcanoSources is what the volcano twin reads, as the twin's own principal: the catalogue, amplitude and spectral
// streams, deformation and the activity levels. Each answers ErrNoSource when its service is not configured.
type VolcanoSources interface {
	Hypocentres(ctx context.Context, catalogue, volcano string, from, to time.Time) ([]Hypocentre, error)
	Seismicity(ctx context.Context, catalogue, volcano string, from, to time.Time) (*Seismicity, error)
	Statistics(ctx context.Context, catalogue, volcano string, from, to time.Time) (*SeismicStats, error)
	ActivityLevels(ctx context.Context, volcano string) (*ActivityLevels, error)
	Series(ctx context.Context, sid string, from, to time.Time, maxPoints int) ([]SeriesPoint, error)
	DeformationNetwork(ctx context.Context, volcano string) (*DeformationNetwork, error)
	Velocities(ctx context.Context, volcano string, from, to time.Time) ([]Velocity, error)
	Solutions(ctx context.Context, volcano, station string, from, to time.Time) (*Solutions, error)
	SourceModels(ctx context.Context, volcano string) ([]SourceModel, error)
	TiltStations(ctx context.Context, volcano string) ([]TiltStation, error)
}

type Hypocentre struct {
	ID        string    `json:"id"`
	Time      time.Time `json:"time"`
	Type      string    `json:"type"`
	Latitude  float64   `json:"latitude"`
	Longitude float64   `json:"longitude"`
	DepthKm   float64   `json:"depth_km"`
	Magnitude *float64  `json:"magnitude"`
	// The horizontal and depth uncertainties, km.
	SemiMajorKm *float64 `json:"semi_major_km"`
	DepthErrKm  *float64 `json:"depth_uncertainty_km"`
}

// Seismicity is the events service's counts and energy per type and bin.
type Seismicity struct {
	Bins     []time.Time          `json:"bins"`
	Counts   map[string][]float64 `json:"counts"`
	EnergyJ  map[string][]float64 `json:"energy_j"`
	Types    []string             `json:"types"`
	Timezone string               `json:"timezone"`
}

type SeismicStats struct {
	MagnitudeType string   `json:"magnitude_type"`
	Count         int      `json:"count"`
	B             *float64 `json:"b"`
	BUncertainty  *float64 `json:"b_uncertainty"`
	Mc            *float64 `json:"mc"`
	Reason        string   `json:"reason"`
	BSeries       []struct {
		End          time.Time `json:"end"`
		B            float64   `json:"b"`
		BUncertainty float64   `json:"b_uncertainty"`
		Mc           float64   `json:"mc"`
		N            int       `json:"n"`
	} `json:"b_series"`
}

type LevelChange struct {
	Level    string    `json:"level"`
	Previous *string   `json:"previous"`
	At       time.Time `json:"at"`
}

type ActivityLevels struct {
	Current *struct {
		Level string    `json:"level"`
		Since time.Time `json:"since"`
	} `json:"current"`
	History []LevelChange `json:"history"`
}

// SeriesPoint is one bucket of a decimated scalar stream (min and max) or one raw sample (v).
type SeriesPoint struct {
	T   time.Time `json:"t"`
	V   *float64  `json:"v"`
	Min *float64  `json:"min"`
	Max *float64  `json:"max"`
}

type DeformationNetwork struct {
	Volcano struct {
		ID         string  `json:"id"`
		Lon        float64 `json:"lon"`
		Lat        float64 `json:"lat"`
		ElevationM float64 `json:"elevation_m"`
	} `json:"volcano"`
	Stations []struct {
		Code    string  `json:"code"`
		Role    string  `json:"role"`
		Lon     float64 `json:"lon"`
		Lat     float64 `json:"lat"`
		HeightM float64 `json:"height_m"`
		State   string  `json:"state"`
	} `json:"stations"`
}

// Velocity is a station's velocity over a window, mm/yr, with its 1σ.
type Velocity struct {
	Station string  `json:"station"`
	VE      float64 `json:"ve"`
	VN      float64 `json:"vn"`
	VU      float64 `json:"vu"`
	SE      float64 `json:"se"`
	SN      float64 `json:"sn"`
	SU      float64 `json:"su"`
}

// Solutions are a station's daily positions relative to the first, mm.
type Solutions struct {
	T []time.Time `json:"t"`
	E []*float64  `json:"e"`
	N []*float64  `json:"n"`
	U []*float64  `json:"u"`
}

type SourceModel struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Kind      string    `json:"kind"`
	Title     string    `json:"title"`
	From      time.Time `json:"from"`
	To        time.Time `json:"to"`
	CreatedAt time.Time `json:"created_at"`
	Preferred bool      `json:"preferred"`
	Source    struct {
		EastKm    float64 `json:"east_km"`
		NorthKm   float64 `json:"north_km"`
		DepthKm   float64 `json:"depth_km"`
		DVM3PerYr float64 `json:"dv_m3_per_yr"`
		Sigma     struct {
			EastKm    float64 `json:"east_km"`
			NorthKm   float64 `json:"north_km"`
			DepthKm   float64 `json:"depth_km"`
			DVM3PerYr float64 `json:"dv_m3_per_yr"`
		} `json:"sigma"`
	} `json:"source"`
	Fit struct {
		Chi2r             float64 `json:"chi2r"`
		WRMSmmYr          float64 `json:"wrms_mm_yr"`
		VarianceReduction float64 `json:"variance_reduction"`
	} `json:"fit"`
}

type TiltStation struct {
	Station       string  `json:"station"`
	RadialAzimuth float64 `json:"radial_azimuth_deg"`
	DistanceM     float64 `json:"distance_m"`
}

func rfc(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func (h *HTTPSources) Hypocentres(ctx context.Context, catalogue, volcano string, from, to time.Time) ([]Hypocentre, error) {
	var r struct {
		Rows []Hypocentre `json:"rows"`
	}
	q := url.Values{"catalogue": {catalogue}, "volcano": {volcano}, "start": {rfc(from)}, "end": {rfc(to)}}
	err := h.getJSON(ctx, h.EventsURL, "/v1/hypocenters", q, &r)
	return r.Rows, err
}

func (h *HTTPSources) Seismicity(ctx context.Context, catalogue, volcano string, from, to time.Time) (*Seismicity, error) {
	var r Seismicity
	q := url.Values{"catalogue": {catalogue}, "volcano": {volcano}, "start": {rfc(from)}, "end": {rfc(to)}, "bin": {"hour"}}
	if err := h.getJSON(ctx, h.EventsURL, "/v1/seismicity", q, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

func (h *HTTPSources) Statistics(ctx context.Context, catalogue, volcano string, from, to time.Time) (*SeismicStats, error) {
	var r SeismicStats
	q := url.Values{"catalogue": {catalogue}, "volcano": {volcano}, "start": {rfc(from)}, "end": {rfc(to)}, "window": {"100"}, "step": {"20"}}
	if err := h.getJSON(ctx, h.EventsURL, "/v1/seismicity/statistics", q, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

func (h *HTTPSources) ActivityLevels(ctx context.Context, volcano string) (*ActivityLevels, error) {
	var r ActivityLevels
	if err := h.getJSON(ctx, h.EventsURL, "/v1/activity-levels", url.Values{"volcano": {volcano}}, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

// Series is a scalar stream from the waveform archive; no data is an empty series.
func (h *HTTPSources) Series(ctx context.Context, sid string, from, to time.Time, maxPoints int) ([]SeriesPoint, error) {
	q := url.Values{"sid": {sid}, "start": {rfc(from)}, "end": {rfc(to)}, "max_points": {fmt.Sprint(maxPoints)}}
	res, err := h.getAllowing(ctx, h.FDSNWS, "/v1/series", q, http.StatusNoContent)
	if err != nil || res == nil {
		return nil, err
	}
	defer res.Body.Close()
	var r struct {
		Points []SeriesPoint `json:"points"`
	}
	return r.Points, json.NewDecoder(res.Body).Decode(&r)
}

// DeformationNetwork is the volcano's geodetic network; ErrNoSource when the deformation service has none for it.
func (h *HTTPSources) DeformationNetwork(ctx context.Context, volcano string) (*DeformationNetwork, error) {
	res, err := h.getAllowing(ctx, h.Deformation, "/v1/stations", url.Values{"volcano": {volcano}}, http.StatusNotFound)
	if err != nil {
		return nil, err
	}
	if res == nil {
		return nil, ErrNoSource
	}
	defer res.Body.Close()
	var r DeformationNetwork
	if err := json.NewDecoder(res.Body).Decode(&r); err != nil {
		return nil, err
	}
	return &r, nil
}

func (h *HTTPSources) Velocities(ctx context.Context, volcano string, from, to time.Time) ([]Velocity, error) {
	var r struct {
		Velocities []Velocity `json:"velocities"`
	}
	err := h.getJSON(ctx, h.Deformation, "/v1/velocities", url.Values{"volcano": {volcano}, "from": {rfc(from)}, "to": {rfc(to)}}, &r)
	return r.Velocities, err
}

func (h *HTTPSources) Solutions(ctx context.Context, volcano, station string, from, to time.Time) (*Solutions, error) {
	var r Solutions
	q := url.Values{"volcano": {volcano}, "station": {station}, "from": {rfc(from)}, "to": {rfc(to)}}
	if err := h.getJSON(ctx, h.Deformation, "/v1/solutions", q, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

func (h *HTTPSources) SourceModels(ctx context.Context, volcano string) ([]SourceModel, error) {
	var r struct {
		Models []SourceModel `json:"models"`
	}
	err := h.getJSON(ctx, h.Deformation, "/v1/models", url.Values{"volcano": {volcano}}, &r)
	return r.Models, err
}

func (h *HTTPSources) TiltStations(ctx context.Context, volcano string) ([]TiltStation, error) {
	var r struct {
		Stations []TiltStation `json:"stations"`
	}
	err := h.getJSON(ctx, h.Deformation, "/v1/tilt/stations", url.Values{"volcano": {volcano}}, &r)
	return r.Stations, err
}
