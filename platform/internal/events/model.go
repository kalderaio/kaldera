// Package events is the seismic event catalogue: events picked by analysts or detected automatically,
// their phase picks and amplitudes, the magnitude and energy derived from them, every revision, and counts per day
// or hour in the observatory's time zone.
package events

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	_ "time/tzdata" // the volcano's zone must resolve in a minimal container image
)

// Event is the catalogue's document, as served by the API.
type Event struct {
	Name             string      `json:"name"`
	ID               string      `json:"id"`
	Catalogue        string      `json:"catalogue"`
	Volcano          string      `json:"volcano"`
	Time             time.Time   `json:"time"`
	DurationS        float64     `json:"duration_s"`
	Type             string      `json:"type"`
	Certainty        string      `json:"certainty"`
	EvaluationMode   string      `json:"evaluation_mode"`
	EvaluationStatus string      `json:"evaluation_status"`
	FirstStation     string      `json:"first_station"`
	Note             string      `json:"note"`
	Method           string      `json:"method"`
	Author           string      `json:"author"`
	CreatedAt        time.Time   `json:"created_at"`
	UpdatedAt        time.Time   `json:"updated_at"`
	Version          int         `json:"version"`
	DeletedAt        *time.Time  `json:"deleted_at,omitempty"`
	Magnitude        *float64    `json:"magnitude"`
	MagnitudeType    string      `json:"magnitude_type"`
	MagnitudeMethod  string      `json:"magnitude_method"`
	EnergyJ          *float64    `json:"energy_j"`
	EnergyMethod     string      `json:"energy_method"`
	MeasuredAt       *time.Time  `json:"measured_at"`
	Picks            []Pick      `json:"picks"`
	Amplitudes       []Amplitude `json:"amplitudes"`
	Origin           *Origin     `json:"origin"`  // the preferred hypocentre, or null
	Origins          []Origin    `json:"origins"` // every origin, the preferred first, then newest first
	// PreferredOriginBy is empty when the rule chose the preferred origin, else the reviewer who did.
	PreferredOriginID       string           `json:"preferred_origin_id"`
	PreferredOriginBy       string           `json:"preferred_origin_by"`
	MagnitudeOriginID       string           `json:"magnitude_origin_id"` // the origin the preferred magnitude was computed on
	Magnitudes              []MagnitudeEntry `json:"magnitudes"`
	Classification          *Classification  `json:"classification"`
	DerivedFrom             *DerivedFrom     `json:"derived_from"`
	Source                  *Source          `json:"source"` // an imported event's origin in another agency's catalogue
	FocalMechanism          *FocalMechanism  `json:"focal_mechanism"`
	MomentTensor            *MomentTensor    `json:"moment_tensor"`  // the preferred one, or null
	MomentTensors           []MomentTensor   `json:"moment_tensors"` // the preferred first, then newest first
	PreferredMomentTensorID string           `json:"preferred_moment_tensor_id"`
	PreferredMomentTensorBy string           `json:"preferred_moment_tensor_by"`

	authorPrincipal string
	extraPicks      []Pick // picks an import's other origins refer to that the event does not link
}

// MagnitudeEntry is one of the magnitudes computed for an event.
type MagnitudeEntry struct {
	Type           string   `json:"type"`
	Value          float64  `json:"value"`
	Method         string   `json:"method"`
	StationCount   int      `json:"station_count"`
	Uncertainty    *float64 `json:"uncertainty"`
	EvaluationMode string   `json:"evaluation_mode"` // manual: an analyst's, kept when the magnitude application measures again
	OriginID       string   `json:"origin_id"`       // the origin it was computed on; empty without one
}

// ClassificationInput is what the classifier application writes: a suggested type, never the type itself.
type ClassificationInput struct {
	BasedOnVersion int                `json:"based_on_version"`
	SuggestedType  string             `json:"suggested_type"`
	Confidence     float64            `json:"confidence"`
	Probabilities  map[string]float64 `json:"probabilities"`
	SignalClass    string             `json:"signal_class"`
	Features       map[string]float64 `json:"features"`
	Method         string             `json:"method"`
	Model          string             `json:"model"`
}

// Classification is the suggestion as stored, with when it was made.
type Classification struct {
	SuggestedType  string             `json:"suggested_type"`
	Confidence     float64            `json:"confidence"`
	Probabilities  map[string]float64 `json:"probabilities"`
	SignalClass    string             `json:"signal_class"`
	Features       map[string]float64 `json:"features"`
	Method         string             `json:"method"`
	Model          string             `json:"model"`
	BasedOnVersion int                `json:"based_on_version"`
	At             time.Time          `json:"at"`
}

// Pick is a phase arrival on one stream, a record of its own: an event links it by id, and an origin's arrivals
// refer to it. One no event links is unassociated.
type Pick struct {
	ID           string     `json:"id"`
	SID          string     `json:"sid"`
	Phase        string     `json:"phase"`
	Time         time.Time  `json:"time"`
	UncertaintyS *float64   `json:"uncertainty_s,omitempty"`
	Probability  *float64   `json:"probability,omitempty"` // a machine-learning picker's confidence, 0 to 1
	Polarity     string     `json:"polarity"`
	Onset        string     `json:"onset"`
	Mode         string     `json:"mode"`
	Author       string     `json:"author"`
	Method       string     `json:"method"` // the picker that made it; empty for an analyst
	CreatedAt    *time.Time `json:"created_at,omitempty"`
	UsedBy       string     `json:"used_by"`             // the event whose preferred origin uses it
	EventIDs     []string   `json:"event_ids,omitempty"` // the events that link it (GET /v1/picks)
}

// Amplitude is one measurement on one stream, by the magnitude application or an analyst (evaluation_mode manual).
type Amplitude struct {
	SID              string    `json:"sid"`
	Type             string    `json:"type"`
	Value            float64   `json:"value"`
	Unit             string    `json:"unit"`
	Begin            time.Time `json:"begin"`
	End              time.Time `json:"end"`
	PeriodS          *float64  `json:"period_s,omitempty"`
	SNR              *float64  `json:"snr,omitempty"`
	Method           string    `json:"method"`
	EvaluationMode   string    `json:"evaluation_mode"`
	MagnitudeType    string    `json:"magnitude_type,omitempty"`    // the magnitude this amplitude gives
	StationMagnitude *float64  `json:"station_magnitude,omitempty"` // that magnitude at this station
	Excluded         bool      `json:"excluded,omitempty"`          // left out of the event's magnitude
	Author           string    `json:"author,omitempty"`
	OriginID         string    `json:"origin_id"` // the origin it was measured for; empty without one
}

// Input is what a client sends to create or change an event. Amplitudes and derived values are not part of it.
type Input struct {
	Catalogue        string  `json:"catalogue"` // default main; an event never moves to another
	Volcano          string  `json:"volcano"`
	Time             string  `json:"time"`
	DurationS        float64 `json:"duration_s"`
	Type             string  `json:"type"`
	Certainty        string  `json:"certainty"`
	EvaluationMode   string  `json:"evaluation_mode"`
	EvaluationStatus string  `json:"evaluation_status"`
	FirstStation     string  `json:"first_station"`
	Note             string  `json:"note"`
	Method           string  `json:"method"`
	Picks            []Pick  `json:"picks"`
}

// Measurements is what the magnitude application writes: for the event as it was at BasedOnVersion.
type Measurements struct {
	BasedOnVersion  int              `json:"based_on_version"`
	OriginID        string           `json:"origin_id"` // the preferred origin used; empty when the event has none
	Amplitudes      []Amplitude      `json:"amplitudes"`
	Magnitude       *float64         `json:"magnitude"`
	MagnitudeType   string           `json:"magnitude_type"`
	MagnitudeMethod string           `json:"magnitude_method"`
	EnergyJ         *float64         `json:"energy_j"`
	EnergyMethod    string           `json:"energy_method"`
	Magnitudes      []MagnitudeEntry `json:"magnitudes"`
}

// Type is one entry of the type vocabulary.
type Type struct {
	Code        string `json:"code"`
	NameEN      string `json:"name_en"`
	NameID      string `json:"name_id"`
	Color       string `json:"color"`
	Observation string `json:"observation"`
	Sort        int    `json:"sort"`
	Active      bool   `json:"active"`
}

// Errors the store returns; the HTTP layer maps them to status codes.
var (
	ErrNotFound = errors.New("event not found")
	ErrConflict = errors.New("the event was changed by someone else")
	ErrStale    = errors.New("the event changed since based_on_version")
	ErrInvalid  = errors.New("invalid event")
)

const (
	maxDuration = 6 * 3600.0 // a tremor episode can be long, but not unbounded
	maxNote     = 4000
	maxPicks    = 500

	maxMagnitudes    = 10
	maxProbabilities = 30
	maxFeatures      = 40
)

var (
	statuses  = map[string]bool{"preliminary": true, "confirmed": true, "reviewed": true, "final": true, "rejected": true}
	modes     = map[string]bool{"manual": true, "automatic": true}
	phases    = map[string]bool{"P": true, "S": true, "end": true}
	polarity  = map[string]bool{"": true, "up": true, "down": true, "uncertain": true}
	onsets    = map[string]bool{"": true, "impulsive": true, "emergent": true}
	certainty = map[string]bool{"known": true, "suspected": true}
)

// ReviewStatus reports whether a status is one only a reviewer may set (or edit).
func ReviewStatus(s string) bool { return s == "reviewed" || s == "final" }

// parsed is a checked Input.
type parsed struct {
	Input
	time time.Time
}

func invalid(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, a...))
}

// check validates an input against the vocabulary and the catalogue's volcanoes, filling defaults.
func (in Input) check(types map[string]bool, volcanoes map[string]Volcano, author string) (parsed, error) {
	p := parsed{Input: in}
	t, err := time.Parse(time.RFC3339Nano, in.Time)
	if err != nil {
		return p, invalid("time must be an RFC 3339 time")
	}
	p.time = t.UTC()
	if _, ok := volcanoes[in.Volcano]; !ok {
		return p, invalid("unknown volcano %q", in.Volcano)
	}
	if !(in.DurationS >= 0 && in.DurationS <= maxDuration) {
		return p, invalid("duration_s must be 0 to %g", maxDuration)
	}
	if !types[in.Type] {
		return p, invalid("unknown event type %q", in.Type)
	}
	if p.Certainty == "" {
		p.Certainty = "known"
	}
	if !certainty[p.Certainty] {
		return p, invalid("certainty must be known or suspected")
	}
	if p.EvaluationMode == "" {
		p.EvaluationMode = "manual"
	}
	if !modes[p.EvaluationMode] {
		return p, invalid("evaluation_mode must be manual or automatic")
	}
	if p.EvaluationStatus == "" {
		p.EvaluationStatus = "confirmed"
		if p.EvaluationMode == "automatic" {
			p.EvaluationStatus = "preliminary"
		}
	}
	if !statuses[p.EvaluationStatus] {
		return p, invalid("evaluation_status %q is not one of preliminary, confirmed, reviewed, final, rejected", p.EvaluationStatus)
	}
	if len(in.Note) > maxNote || len(in.Method) > 64 || len(in.FirstStation) > 64 {
		return p, invalid("note, method or first_station is too long")
	}
	if len(in.Picks) > maxPicks {
		return p, invalid("at most %d picks", maxPicks)
	}
	seen := map[string]bool{}
	p.Picks = make([]Pick, len(in.Picks))
	for i, k := range in.Picks {
		if !strings.HasPrefix(k.SID, "FDSN:") || len(k.SID) > 64 {
			return p, invalid("pick %d: sid must be an FDSN source identifier", i)
		}
		if !phases[k.Phase] || !polarity[k.Polarity] || !onsets[k.Onset] {
			return p, invalid("pick %d: phase must be P, S or end; polarity up, down or uncertain; onset impulsive or emergent", i)
		}
		if seen[k.SID+"/"+k.Phase] {
			return p, invalid("pick %d: %s already has a %s pick", i, k.SID, k.Phase)
		}
		seen[k.SID+"/"+k.Phase] = true
		if k.Time.Before(p.time.Add(-10*time.Minute)) || k.Time.After(p.time.Add(time.Duration((in.DurationS+600)*float64(time.Second)))) {
			return p, invalid("pick %d: its time must be near the event", i)
		}
		if k.Mode == "" {
			k.Mode = p.EvaluationMode
		}
		if !modes[k.Mode] {
			return p, invalid("pick %d: mode must be manual or automatic", i)
		}
		if k.UncertaintyS != nil && !(*k.UncertaintyS >= 0 && *k.UncertaintyS < 60) {
			return p, invalid("pick %d: uncertainty_s must be 0 to 60", i)
		}
		if k.Probability != nil && !(*k.Probability >= 0 && *k.Probability <= 1) {
			return p, invalid("pick %d: probability must be 0 to 1", i)
		}
		if k.ID != "" {
			if _, err := uuid.Parse(k.ID); err != nil {
				return p, invalid("pick %d: id must be a pick id", i)
			}
		}
		if len(k.Method) > 64 {
			return p, invalid("pick %d: method is at most 64 characters", i)
		}
		k.Time = k.Time.UTC()
		k.Author = author
		k.UsedBy, k.EventIDs, k.CreatedAt = "", nil, nil
		p.Picks[i] = k
	}
	return p, nil
}

func (m Measurements) check() error {
	if len(m.Amplitudes) > maxPicks {
		return invalid("too many amplitudes")
	}
	for i, a := range m.Amplitudes {
		if !strings.HasPrefix(a.SID, "FDSN:") || a.Type == "" || a.Unit == "" || a.Method == "" || a.End.Before(a.Begin) {
			return invalid("amplitude %d: sid, type, unit, method and a begin before end are required", i)
		}
	}
	if (m.Magnitude == nil) != (m.MagnitudeType == "") || (m.EnergyJ != nil && *m.EnergyJ < 0) {
		return invalid("a magnitude needs its type; energy cannot be negative")
	}
	if len(m.Magnitudes) > maxMagnitudes {
		return invalid("at most %d magnitudes", maxMagnitudes)
	}
	if m.OriginID != "" {
		if _, err := uuid.Parse(m.OriginID); err != nil {
			return invalid("origin_id must be an origin id")
		}
	}
	seen := map[string]bool{}
	for i, g := range m.Magnitudes {
		if !magTypeRe.MatchString(g.Type) || seen[g.Type] {
			return invalid("magnitude %d: type must be 1 to 8 letters, once each", i)
		}
		seen[g.Type] = true
		if !(g.Value >= -3 && g.Value <= 10) {
			return invalid("magnitude %d: value must be -3 to 10", i)
		}
		if len(g.Method) > 64 || g.StationCount < 0 || (g.Uncertainty != nil && !(*g.Uncertainty >= 0 && *g.Uncertainty <= 10)) {
			return invalid("magnitude %d: method at most 64 characters, station_count not negative, uncertainty 0 to 10", i)
		}
	}
	return nil
}

// prefer fills the preferred magnitude from the magnitudes, by the volcano's order, when the caller left it empty.
func (m *Measurements) prefer(order []string) {
	if m.Magnitude != nil || len(m.Magnitudes) == 0 {
		return
	}
	best := m.Magnitudes[0]
	for _, t := range slices.Backward(order) {
		for _, g := range m.Magnitudes {
			if g.Type == t {
				best = g
			}
		}
	}
	v := best.Value
	m.Magnitude, m.MagnitudeType, m.MagnitudeMethod = &v, best.Type, best.Method
}

var signalClasses = map[string]bool{"": true, "vt": true, "lp": true, "hybrid": true, "vlp": true, "tremor": true,
	"rockfall": true, "pyroclastic_flow": true, "explosion": true, "tectonic": true, "noise": true}

var featureRe = regexp.MustCompile(`^[a-z0-9_]{1,40}$`)

func finite01(v float64) bool { return v >= 0 && v <= 1 }

func (c ClassificationInput) check(types map[string]bool) error {
	if !types[c.SuggestedType] {
		return invalid("suggested_type %q is not an active event type", c.SuggestedType)
	}
	if !finite01(c.Confidence) {
		return invalid("confidence must be 0 to 1")
	}
	if c.Method != "rules" && c.Method != "model" {
		return invalid("method must be rules or model")
	}
	if !signalClasses[c.SignalClass] || (c.Method == "model" && c.SignalClass != "") {
		return invalid("signal_class %q is not a signal class (and is empty in model mode)", c.SignalClass)
	}
	if len(c.Model) > 128 {
		return invalid("model is too long")
	}
	if len(c.Probabilities) > maxProbabilities || len(c.Features) > maxFeatures {
		return invalid("at most %d probabilities and %d features", maxProbabilities, maxFeatures)
	}
	for k, v := range c.Probabilities {
		if k == "" || len(k) > 64 || !finite01(v) {
			return invalid("probability %q must be 0 to 1", k)
		}
	}
	for k, v := range c.Features {
		if !featureRe.MatchString(k) || math.IsNaN(v) || math.IsInf(v, 0) {
			return invalid("feature %q: names are lower-case letters, digits and _, values finite numbers", k)
		}
	}
	return nil
}

// Volcano is one catalogue: a volcano with its time zone and its magnitude settings, which the magnitude
// application reads from GET /v1/volcanoes.
type Volcano struct {
	ID          string            `json:"id"`
	DisplayName string            `json:"display_name"`
	TimeZone    string            `json:"timezone"`
	Magnitude   Magnitude         `json:"magnitude"`
	Alerts      Alerts            `json:"alerts"`
	Location    *LocationSettings `json:"location,omitempty"` // the locator's settings
	// Classification is the classifier application's settings, served as configured.
	Classification json.RawMessage `json:"classification,omitempty"`
	// Stations are the volcano's seismic stations (NET.STA) the automatic applications below work on.
	Stations []string          `json:"stations,omitempty"`
	Detector *DetectorSettings `json:"detector,omitempty"`
	MLPicker *MLPickerSettings `json:"mlpicker,omitempty"`
	RSAM     *ProductSettings  `json:"rsam,omitempty"`
	Spectral *SpectralSettings `json:"spectral,omitempty"`
	// Similarity groups repeating events into families and scans for more with templates.
	Similarity *SimilaritySettings `json:"similarity,omitempty"`
	// ASL locates sources from amplitude decay and computes reduced displacement.
	ASL *ASLSettings `json:"asl,omitempty"`
	// Noise is the forecast service's ambient-noise dv/v.
	Noise *NoiseSettings `json:"noise,omitempty"`
	// Waveforms are display defaults for the waveform tools, such as the mains frequency the notch filter removes.
	Waveforms *WaveformSettings `json:"waveforms,omitempty"`
	// Picks are how long unassociated picks are kept, and the associator that makes events of them.
	Picks *PickSettings `json:"picks,omitempty"`
	// MomentTensor is the waveform moment-tensor inversion's settings.
	MomentTensor *MomentTensorSettings `json:"moment_tensor,omitempty"`
	loc          *time.Location
	prefer       []string // origin kinds, best first
}

// LocationSettings are a volcano's hypocentre settings: its summit, the search volume, a homogeneous velocity model
// (the fallback), the locator's method and its layered model, and which origin is preferred.
type LocationSettings struct {
	Summit struct {
		Lat   float64 `json:"lat"`
		Lon   float64 `json:"lon"`
		ElevM float64 `json:"elevation_m"`
	} `json:"summit"`
	VpKmS      float64 `json:"vp_km_s"`
	VpVs       float64 `json:"vp_vs"`
	RadiusKm   float64 `json:"radius_km"`
	MaxDepthKm float64 `json:"max_depth_km"`
	Method     string  `json:"method,omitempty"` // nonlinloc or homogeneous
	// Model, Search, Corrections and Relocation are the locator's settings, served as configured.
	Model json.RawMessage `json:"model,omitempty"`
	// Models are other layered models an analyst may locate or relocate in, each like Model.
	Models      json.RawMessage `json:"models,omitempty"`
	Search      json.RawMessage `json:"search,omitempty"`
	Corrections json.RawMessage `json:"corrections,omitempty"`
	Relocation  json.RawMessage `json:"relocation,omitempty"`
	// Preference orders the kinds of origin (manual, relocated, absolute, homogeneous); a manual origin always
	// comes first.
	Preference []string `json:"preference"`
	// MaxAutomaticOrigins is how many automatic origins an event keeps (default 20); manual, preferred and relocated
	// ones are never pruned.
	MaxAutomaticOrigins int `json:"max_automatic_origins,omitempty"`
}

// Alerts are a volcano's activity alert rules; the alert routing settings say where transitions go.
type Alerts struct {
	Rules []Rule `json:"rules"`
}

// Rule fires when its measure over the window reaches the threshold, and resolves after staying below it for ClearS.
type Rule struct {
	ID          string   `json:"id"`
	DisplayName string   `json:"display_name"`
	Types       []string `json:"types"`
	Measure     string   `json:"measure"` // count, energy_j or magnitude_max
	WindowS     int      `json:"window_s"`
	Threshold   float64  `json:"threshold"`
	Severity    string   `json:"severity"` // info, warning or critical
	ClearS      int      `json:"clear_s,omitempty"`
}

var (
	measures   = map[string]bool{"count": true, "energy_j": true, "magnitude_max": true}
	severities = map[string]bool{"info": true, "warning": true, "critical": true}
	ruleIDRe   = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)
	magTypeRe  = regexp.MustCompile(`^[A-Za-z]{1,8}$`)
)

func (r *Rule) check(volcano string) error {
	if !ruleIDRe.MatchString(r.ID) {
		return fmt.Errorf("events config: volcano %s: alert rule id %q must be lower-case letters, digits and dashes", volcano, r.ID)
	}
	if r.DisplayName == "" {
		r.DisplayName = r.ID
	}
	if len(r.Types) == 0 || !measures[r.Measure] || !severities[r.Severity] {
		return fmt.Errorf("events config: rule %s: types, a measure (count, energy_j, magnitude_max) and a severity (info, warning, critical) are required", r.ID)
	}
	if r.WindowS < 60 || r.WindowS > 31*86400 || !(r.Threshold > 0) {
		return fmt.Errorf("events config: rule %s: window_s must be 60 s to 31 days and threshold positive", r.ID)
	}
	if r.ClearS == 0 {
		r.ClearS = 600
	}
	if r.ClearS < 0 {
		return fmt.Errorf("events config: rule %s: clear_s cannot be negative", r.ID)
	}
	return nil
}

// Magnitude holds the volcano's local magnitude and energy settings.
type Magnitude struct {
	Streams    []string `json:"streams"`     // the streams averaged for ML
	Types      []string `json:"types"`       // event types given a magnitude and energy (others get amplitudes only)
	MLConstant float64  `json:"ml_constant"` // ML = log10(Amax_µm) + c
	// MLDistance adds a·log10(R) + b·R to each station's ML, R the hypocentral distance in km. Nil: no correction.
	MLDistance *MLDistance `json:"ml_distance,omitempty"`
	PreFilter  [4]float64  `json:"pre_filter"`  // response removal pre-filter corners, Hz
	WaterLevel float64     `json:"water_level"` // dB
	// Order is which magnitude type is preferred when an event has several.
	Order []string `json:"order,omitempty"`
	// MD is the duration magnitude's settings, served as configured.
	MD json.RawMessage `json:"md,omitempty"`
	// WA is the analyst's local magnitude from Wood-Anderson amplitudes.
	WA *WoodAnderson `json:"wa,omitempty"`
}

type MLDistance struct {
	A float64 `json:"a"`
	B float64 `json:"b"`
}

func (d MLDistance) check() error {
	if !(d.A >= 0 && d.A <= 5 && d.B >= 0 && d.B <= 0.1) {
		return fmt.Errorf("magnitude ml_distance: a 0 to 5, b 0 to 0.1")
	}
	return nil
}

// WoodAnderson is ML = log10(A) + a·log10(R) + b·R + c, with A the Wood-Anderson amplitude in mm (zero-to-peak or
// peak-to-peak) and R the hypocentral distance in km. The defaults are Hutton and Boore (1987).
type WoodAnderson struct {
	Amplitude  string  `json:"amplitude"`
	A          float64 `json:"a"`
	B          float64 `json:"b"`
	C          float64 `json:"c"`
	Calibrated bool    `json:"calibrated"`
	Note       string  `json:"note,omitempty"`
}

func (w *WoodAnderson) check() error {
	if w.Amplitude == "" {
		w.Amplitude = "zero-to-peak"
	}
	if w.A == 0 && w.B == 0 && w.C == 0 {
		w.A, w.B, w.C = 1.11, 0.00189, 0.591
	}
	if w.Amplitude != "zero-to-peak" && w.Amplitude != "peak-to-peak" {
		return fmt.Errorf("magnitude wa: amplitude is zero-to-peak or peak-to-peak")
	}
	if !(w.A >= 0 && w.A <= 5 && w.B >= 0 && w.B <= 0.1 && w.C >= -10 && w.C <= 10) || len(w.Note) > 500 {
		return fmt.Errorf("magnitude wa: a 0 to 5, b 0 to 0.1, c -10 to 10, note at most 500 characters")
	}
	return nil
}

// Config is the volcanoes and the alert routing, from their settings documents.
type Config struct {
	Volcanoes []Volcano `json:"volcanoes"`
	Routing   Routing   `json:"routing"`
}

func (c *Config) resolve() error {
	if len(c.Volcanoes) == 0 {
		return fmt.Errorf("events config: at least one volcano is required")
	}
	if err := c.resolveVolcanoes(); err != nil {
		return err
	}
	return c.Routing.resolve()
}

func (c *Config) resolveVolcanoes() error {
	seen := map[string]bool{}
	for i := range c.Volcanoes {
		v := &c.Volcanoes[i]
		if v.ID == "" || seen[v.ID] {
			return fmt.Errorf("events config: volcano %d needs a unique id", i)
		}
		seen[v.ID] = true
		loc, err := time.LoadLocation(v.TimeZone)
		if err != nil {
			return fmt.Errorf("events config: volcano %s: time zone %q: %w", v.ID, v.TimeZone, err)
		}
		v.loc = loc
		if len(v.Magnitude.Order) == 0 {
			v.Magnitude.Order = []string{"ML", "Md"}
		}
		for _, t := range v.Magnitude.Order {
			if !magTypeRe.MatchString(t) {
				return fmt.Errorf("events config: volcano %s: magnitude order: %q is not a magnitude type", v.ID, t)
			}
		}
		if d := v.Magnitude.MLDistance; d != nil {
			if err := d.check(); err != nil {
				return fmt.Errorf("events config: volcano %s: %w", v.ID, err)
			}
			if *d == (MLDistance{}) {
				v.Magnitude.MLDistance = nil
			}
		}
		if v.Magnitude.WA == nil {
			v.Magnitude.WA = &WoodAnderson{}
		}
		if err := v.Magnitude.WA.check(); err != nil {
			return fmt.Errorf("events config: volcano %s: %w", v.ID, err)
		}
		if l := v.Location; l != nil {
			if l.VpKmS == 0 {
				l.VpKmS = 2.5
			}
			if l.VpVs == 0 {
				l.VpVs = 1.73
			}
			if l.RadiusKm == 0 {
				l.RadiusKm = 10
			}
			if l.MaxDepthKm == 0 {
				l.MaxDepthKm = 15
			}
			if !(l.Summit.Lat >= -90 && l.Summit.Lat <= 90 && l.Summit.Lon >= -180 && l.Summit.Lon <= 180) || l.VpKmS <= 0 ||
				l.VpVs <= 1 || l.RadiusKm <= 0 || l.RadiusKm > 100 || l.MaxDepthKm <= 0 || l.MaxDepthKm > 100 {
				return fmt.Errorf("events config: volcano %s: location needs a summit, vp_km_s > 0, vp_vs > 1, radius and depth up to 100 km", v.ID)
			}
			if l.MaxAutomaticOrigins == 0 {
				l.MaxAutomaticOrigins = defaultMaxAutomaticOrigins
			}
			if l.MaxAutomaticOrigins < 1 || l.MaxAutomaticOrigins > 1000 {
				return fmt.Errorf("events config: volcano %s: location max_automatic_origins must be 1 to 1000", v.ID)
			}
			if l.Method != "" && l.Method != "nonlinloc" && l.Method != "homogeneous" {
				return fmt.Errorf("events config: volcano %s: location method must be nonlinloc or homogeneous", v.ID)
			}
			if err := checkPreference(l); err != nil {
				return fmt.Errorf("events config: volcano %s: %w", v.ID, err)
			}
			v.prefer = l.Preference
		} else {
			v.prefer = defaultPrefer
		}
		rules := map[string]bool{}
		for j := range v.Alerts.Rules {
			r := &v.Alerts.Rules[j]
			if err := r.check(v.ID); err != nil {
				return err
			}
			if rules[r.ID] {
				return fmt.Errorf("events config: volcano %s: alert rule %s appears twice", v.ID, r.ID)
			}
			rules[r.ID] = true
		}
		if err := v.checkApps(); err != nil {
			return fmt.Errorf("events config: volcano %s: %w", v.ID, err)
		}
	}
	return nil
}

func (c Config) byID() map[string]Volcano {
	m := map[string]Volcano{}
	for _, v := range c.Volcanoes {
		m[v.ID] = v
	}
	return m
}
