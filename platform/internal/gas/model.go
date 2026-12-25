package gas

import (
	"cmp"
	"math"
	"slices"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
)

func nameOf(typ, id string) string { return resname.MustBuild(typ, id) }

func ptr[T any](v T) *T { return &v }

func deref[T any](p *T) T {
	var z T
	if p == nil {
		return z
	}
	return *p
}

func round(v float64, digits int) float64 {
	p := math.Pow(10, float64(digits))
	return math.Round(v*p) / p
}

// Origins: where a record came from. Sample records are the development sample, never real measurements.
var origins = []string{"instrument", "import", "manual", "sample"}

var instrumentKinds = []string{"scanning_doas", "mobile_doas", "multigas"}

// ScanGeometry is how a scanning DOAS looks across the plume: a scan plane through the zenith whose positive scan
// angles point along PlaneBearing, from MinAngle to MaxAngle degrees from the zenith. A conical scanner tilts the
// plane by ConeDeg (90 is a flat scanner).
type ScanGeometry struct {
	PlaneBearingDeg float64 `json:"plane_bearing_deg"`
	ConeDeg         float64 `json:"cone_deg"`
	MinAngleDeg     float64 `json:"min_angle_deg"`
	MaxAngleDeg     float64 `json:"max_angle_deg"`
	StepDeg         float64 `json:"step_deg"`
}

type Instrument struct {
	Name        string        `json:"name"`
	ID          string        `json:"id"`
	VolcanoID   string        `json:"volcano_id"`
	DisplayName string        `json:"display_name"`
	Kind        string        `json:"kind"`
	Lon         float64       `json:"lon"`
	Lat         float64       `json:"lat"`
	ElevationM  *float64      `json:"elevation_m"`
	Station     *string       `json:"station"`
	Scan        *ScanGeometry `json:"scan"`
	Active      bool          `json:"active"`
	Notes       string        `json:"notes"`
	Origin      string        `json:"origin"`
	CreatedAt   time.Time     `json:"created_at"`
	UpdatedAt   time.Time     `json:"updated_at"`
}

type Review struct {
	Quality string    `json:"quality"`
	Note    string    `json:"note"`
	By      string    `json:"by"`
	At      time.Time `json:"at"`
}

var qualities = []string{"good", "fair", "poor"}

// speedSources: how the plume speed was found, with the relative uncertainty each carries.
var speedSources = map[string]float64{"wind_model": 0.3, "correlation": 0.15, "dual_beam": 0.15, "anemometer": 0.25, "manual": 0.4}

func speedSourceNames() []string {
	out := make([]string, 0, len(speedSources))
	for k := range speedSources {
		out = append(out, k)
	}
	slices.Sort(out)
	return out
}

// Scan is one DOAS scan across the plume and the SO2 flux through it. The column profile is kept apart.
type Scan struct {
	Name              string    `json:"name"`
	ID                string    `json:"id"`
	InstrumentID      string    `json:"instrument_id"`
	VolcanoID         string    `json:"volcano_id"`
	StartedAt         time.Time `json:"started_at"`
	DurationS         int       `json:"duration_s"`
	PlumeHeightM      float64   `json:"plume_height_m"`
	PlumeSpeedMS      float64   `json:"plume_speed_ms"`
	PlumeDirectionDeg float64   `json:"plume_direction_deg"`
	SpeedSource       string    `json:"speed_source"`
	FluxKgS           float64   `json:"flux_kg_s"`
	FluxTD            float64   `json:"flux_t_d"`
	FluxErrTD         float64   `json:"flux_err_t_d"`
	PeakColumn        *float64  `json:"peak_column_ppmm"`
	PlumeCentreDeg    *float64  `json:"plume_centre_deg"`
	PlumeWidthDeg     *float64  `json:"plume_width_deg"`
	Completeness      float64   `json:"completeness"`
	AutoQuality       string    `json:"auto_quality"`
	Quality           string    `json:"quality"`
	Review            *Review   `json:"review"`
	HasProfile        bool      `json:"has_profile"`
	Origin            string    `json:"origin"`
	CreatedAt         time.Time `json:"created_at"`
}

// Profile is a scan's slant column densities of SO2 (ppm·m) by scan angle (degrees from the zenith).
type Profile struct {
	ID        string    `json:"id"`
	Angles    []float64 `json:"angles"`
	Columns   []float64 `json:"columns"`
	ColumnErr []float64 `json:"column_err"`
}

// so2KgPerPpmM is the mass of SO2 in a column of 1 ppm·m, in kg/m², at 25 °C and 1013 hPa.
const so2KgPerPpmM = 2.62e-6

// fluxResult is what a scan's column profile gives through its geometry.
type fluxResult struct {
	kgS, errRel           float64
	peak, centre, width   float64
	completeness, perpFac float64
	quality               string
}

// heightErrRel is the relative uncertainty of a plume height not measured by the scan itself.
const heightErrRel = 0.15

// scanFlux integrates a scan's profile across the plume. Each ray at angle a from the zenith meets the plume layer,
// H above the instrument, at a horizontal offset H·tan(a) (scaled by the cone of a conical scanner); its vertical
// column is the slant column times cos(a). The background is the median of the lowest fifth of the columns. The
// flux is the integral of the vertical column across the plane times the plume speed across it.
func scanFlux(g ScanGeometry, angles, cols, errs []float64, heightM, speedMS, dirDeg float64, speedSource string) fluxResult {
	type pt struct{ a, c, e float64 }
	var pts []pt
	for i, a := range angles {
		if math.Abs(a) >= 85 || i >= len(cols) {
			continue
		}
		e := 0.0
		if i < len(errs) {
			e = errs[i]
		}
		pts = append(pts, pt{a, cols[i], e})
	}
	slices.SortFunc(pts, func(x, y pt) int { return cmp.Compare(x.a, y.a) })
	r := fluxResult{quality: "poor"}
	if len(pts) < 5 {
		return r
	}
	low := make([]float64, len(pts))
	for i, p := range pts {
		low[i] = p.c
	}
	slices.Sort(low)
	bg := median(low[:max(1, len(low)/5)])
	cone := 1.0
	if g.ConeDeg > 0 && g.ConeDeg < 90 {
		cone = 1 / math.Tan(g.ConeDeg*math.Pi/180)
		cone = math.Sqrt(1 + cone*cone)
	}
	x := func(a float64) float64 { return heightM * math.Tan(a*math.Pi/180) * cone }
	var integral, errSq, peak, wsum, wa, wa2 float64
	for i, p := range pts {
		v := (p.c - bg) * math.Cos(p.a*math.Pi/180)
		var dx float64
		switch {
		case i == 0:
			dx = x(pts[1].a) - x(p.a)
		case i == len(pts)-1:
			dx = x(p.a) - x(pts[i-1].a)
		default:
			dx = (x(pts[i+1].a) - x(pts[i-1].a)) / 2
		}
		integral += v * dx
		errSq += math.Pow(p.e*math.Cos(p.a*math.Pi/180)*dx, 2)
		if p.c-bg > peak {
			peak = p.c - bg
		}
		if v > 0 {
			wsum += v
			wa += v * p.a
			wa2 += v * p.a * p.a
		}
	}
	r.perpFac = math.Abs(math.Sin((dirDeg - g.PlaneBearingDeg) * math.Pi / 180))
	r.kgS = math.Max(0, integral*so2KgPerPpmM*speedMS*r.perpFac)
	r.peak = peak
	if wsum > 0 {
		r.centre = wa / wsum
		r.width = 2.355 * math.Sqrt(math.Max(0, wa2/wsum-r.centre*r.centre))
	}
	if peak > 0 {
		edge := math.Max(pts[0].c-bg, pts[len(pts)-1].c-bg)
		r.completeness = math.Max(0, math.Min(1, 1-edge/peak))
	}
	colRel := 0.0
	if integral > 0 {
		colRel = math.Sqrt(errSq) / integral
	}
	sp, ok := speedSources[speedSource]
	if !ok {
		sp = 0.4
	}
	r.errRel = math.Sqrt(sp*sp + heightErrRel*heightErrRel + colRel*colRel)
	switch {
	case r.completeness >= 0.9 && peak >= 20 && r.perpFac >= 0.5:
		r.quality = "good"
	case r.completeness >= 0.7 && peak >= 10 && r.perpFac >= 0.3:
		r.quality = "fair"
	}
	return r
}

func median(v []float64) float64 {
	if len(v) == 0 {
		return math.NaN()
	}
	s := slices.Clone(v)
	slices.Sort(s)
	if len(s)%2 == 1 {
		return s[len(s)/2]
	}
	return (s[len(s)/2-1] + s[len(s)/2]) / 2
}

func kgsToTD(kgs float64) float64 { return kgs * 86.4 }

// Traverse is a drive or walk under the plume with a mobile DOAS: positions with their vertical columns.
type Traverse struct {
	Name              string          `json:"name"`
	ID                string          `json:"id"`
	VolcanoID         string          `json:"volcano_id"`
	InstrumentID      *string         `json:"instrument_id"`
	StartedAt         time.Time       `json:"started_at"`
	EndedAt           time.Time       `json:"ended_at"`
	PlumeSpeedMS      float64         `json:"plume_speed_ms"`
	PlumeDirectionDeg float64         `json:"plume_direction_deg"`
	SpeedSource       string          `json:"speed_source"`
	Points            []TraversePoint `json:"points"`
	LengthKm          float64         `json:"length_km"`
	FluxTD            float64         `json:"flux_t_d"`
	FluxErrTD         float64         `json:"flux_err_t_d"`
	Notes             string          `json:"notes"`
	Origin            string          `json:"origin"`
	CreatedBy         string          `json:"created_by"`
	CreatedAt         time.Time       `json:"created_at"`
}

type TraversePoint struct {
	Lon    float64 `json:"lon"`
	Lat    float64 `json:"lat"`
	Column float64 `json:"column_ppmm"`
}

const earthR = 6371008.8

// traverseFlux: for each step between positions, the mean vertical column above background times the step's
// length across the plume direction, summed with sign (so going back and forth cancels), times the plume speed.
func traverseFlux(pts []TraversePoint, speedMS, dirDeg float64, speedSource string) (td, errTD, lengthKm float64) {
	cols := make([]float64, len(pts))
	for i, p := range pts {
		cols[i] = p.Column
	}
	slices.Sort(cols)
	bg := median(cols[:max(1, len(cols)/10)])
	d := dirDeg * math.Pi / 180
	nx, ny := math.Cos(d), -math.Sin(d)
	var sum float64
	for i := 1; i < len(pts); i++ {
		a, b := pts[i-1], pts[i]
		lat := (a.Lat + b.Lat) / 2 * math.Pi / 180
		dx := (b.Lon - a.Lon) * math.Pi / 180 * earthR * math.Cos(lat)
		dy := (b.Lat - a.Lat) * math.Pi / 180 * earthR
		lengthKm += math.Hypot(dx, dy) / 1000
		c := (a.Column+b.Column)/2 - bg
		sum += c * (dx*nx + dy*ny)
	}
	kgs := math.Abs(sum) * so2KgPerPpmM * speedMS
	sp, ok := speedSources[speedSource]
	if !ok {
		sp = 0.4
	}
	return round(kgsToTD(kgs), 1), round(kgsToTD(kgs)*math.Sqrt(sp*sp+0.1*0.1), 1), round(lengthKm, 2)
}

// Reading is one MultiGAS averaging window: gas ratios to SO2 from the regression of each gas against SO2 in the
// plume, with the fit of each and the flags that decide its quality.
type Reading struct {
	Name         string    `json:"name"`
	ID           string    `json:"id"`
	InstrumentID string    `json:"instrument_id"`
	VolcanoID    string    `json:"volcano_id"`
	At           time.Time `json:"at"`
	WindowS      int       `json:"window_s"`
	SO2PeakPPM   float64   `json:"so2_peak_ppm"`
	CO2SO2       *float64  `json:"co2_so2"`
	H2SSO2       *float64  `json:"h2s_so2"`
	H2OSO2       *float64  `json:"h2o_so2"`
	R2CO2        *float64  `json:"r2_co2"`
	R2H2S        *float64  `json:"r2_h2s"`
	R2H2O        *float64  `json:"r2_h2o"`
	Flags        []string  `json:"flags"`
	AutoQuality  string    `json:"auto_quality"`
	Quality      string    `json:"quality"`
	Review       *Review   `json:"review"`
	Origin       string    `json:"origin"`
}

// Flags an instrument may report itself; low_so2 and low_fit are added from the reading.
var instrumentFlags = []string{"sensor_drift", "calibration", "power", "wind", "maintenance"}

const (
	minSO2PPM = 1.0
	minR2     = 0.6
)

// readingQuality: ratios from too little SO2 or a calibration are poor; a weak fit, drift, wind or power trouble make
// them fair.
func readingQuality(r *Reading) {
	flags := slices.DeleteFunc(slices.Clone(r.Flags), func(f string) bool { return f == "low_so2" || f == "low_fit" })
	if r.SO2PeakPPM < minSO2PPM {
		flags = append(flags, "low_so2")
	}
	for _, x := range []*float64{r.R2CO2, r.R2H2S, r.R2H2O} {
		if x != nil && *x < minR2 {
			flags = append(flags, "low_fit")
			break
		}
	}
	slices.Sort(flags)
	r.Flags = slices.Compact(flags)
	r.AutoQuality = "good"
	for _, f := range r.Flags {
		switch f {
		case "low_so2", "calibration", "maintenance":
			r.AutoQuality = "poor"
		default:
			if r.AutoQuality == "good" {
				r.AutoQuality = "fair"
			}
		}
	}
	r.Quality = r.AutoQuality
	if r.Review != nil {
		r.Quality = r.Review.Quality
	}
}

type Fumarole struct {
	Name        string    `json:"name"`
	ID          string    `json:"id"`
	VolcanoID   string    `json:"volcano_id"`
	DisplayName string    `json:"display_name"`
	Field       string    `json:"field"`
	Lon         float64   `json:"lon"`
	Lat         float64   `json:"lat"`
	Notes       string    `json:"notes"`
	Origin      string    `json:"origin"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type Campaign struct {
	Name      string    `json:"name"`
	ID        string    `json:"id"`
	VolcanoID string    `json:"volcano_id"`
	Title     string    `json:"title"`
	StartedOn string    `json:"started_on"`
	EndedOn   *string   `json:"ended_on"`
	Team      []string  `json:"team"`
	Notes     string    `json:"notes"`
	Origin    string    `json:"origin"`
	CreatedBy string    `json:"created_by"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// Species a lab may report, in mol%.
var species = []string{"H2O", "CO2", "SO2", "H2S", "HCl", "HF", "N2", "H2", "CH4", "CO", "O2", "Ar", "He", "NH3", "COS"}

var sampleMethods = []string{"giggenbach", "direct", "condensate", "alkaline_trap", "multigas"}

// Sample custody: what may follow each state, and the state each action leads to.
var (
	sampleStates  = []string{"collected", "in_transit", "at_lab", "analysed", "discarded"}
	custodyNext   = map[string]map[string]string{"collected": {"shipped": "in_transit", "received": "at_lab", "discarded": "discarded"}, "in_transit": {"received": "at_lab", "discarded": "discarded"}, "at_lab": {"discarded": "discarded"}, "analysed": {}, "discarded": {}}
	custodyAction = []string{"shipped", "received", "discarded", "note"}
)

type Custody struct {
	At     time.Time `json:"at"`
	Action string    `json:"action"`
	Holder string    `json:"holder"`
	Note   string    `json:"note"`
	By     string    `json:"by"`
}

type Results struct {
	Lab        string             `json:"lab"`
	AnalysedOn string             `json:"analysed_on"`
	Analyst    string             `json:"analyst"`
	MolPct     map[string]float64 `json:"mol_pct"`
	Total      float64            `json:"total"`
	Notes      string             `json:"notes"`
	EnteredBy  string             `json:"entered_by"`
	EnteredAt  time.Time          `json:"entered_at"`
}

type Sample struct {
	Name         string             `json:"name"`
	ID           string             `json:"id"`
	CampaignID   string             `json:"campaign_id"`
	FumaroleID   string             `json:"fumarole_id"`
	Code         string             `json:"code"`
	CollectedAt  time.Time          `json:"collected_at"`
	CollectedBy  string             `json:"collected_by"`
	TemperatureC *float64           `json:"temperature_c"`
	Method       string             `json:"method"`
	Status       string             `json:"status"`
	Holder       string             `json:"holder"`
	Custody      []Custody          `json:"custody"`
	Results      *Results           `json:"results"`
	Ratios       map[string]float64 `json:"ratios"`
	Notes        string             `json:"notes"`
	Origin       string             `json:"origin"`
	UpdatedAt    time.Time          `json:"updated_at"`
}

// sampleRatios are the molar ratios geochemists compare between samples and with MultiGAS: CO2/SO2, H2S/SO2,
// CO2/St (total sulphur), H2O/CO2 and HCl/HF where both parts are present.
func sampleRatios(m map[string]float64) map[string]float64 {
	out := map[string]float64{}
	div := func(key string, a, b float64) {
		if a > 0 && b > 0 {
			out[key] = round(a/b, 3)
		}
	}
	div("co2_so2", m["CO2"], m["SO2"])
	div("h2s_so2", m["H2S"], m["SO2"])
	div("co2_st", m["CO2"], m["SO2"]+m["H2S"])
	div("h2o_co2", m["H2O"], m["CO2"])
	div("hcl_hf", m["HCl"], m["HF"])
	return out
}

// Thresholds are a volcano's alarm conditions, kept by the gas service; the alarm system only routes them.
type Thresholds struct {
	Name          string     `json:"name"`
	VolcanoID     string     `json:"volcano_id"`
	FluxWatchTD   float64    `json:"flux_watch_t_d"`
	FluxWarningTD float64    `json:"flux_warning_t_d"`
	FluxWindowH   int        `json:"flux_window_h"`
	RatioWindowH  int        `json:"ratio_window_h"`
	BaselineDays  int        `json:"baseline_days"`
	CO2SO2Jump    float64    `json:"co2_so2_jump"`
	CO2SO2Warning *float64   `json:"co2_so2_warning"`
	H2SSO2Jump    *float64   `json:"h2s_so2_jump"`
	MinGoodScans  int        `json:"min_good_scans"`
	UpdatedBy     string     `json:"updated_by"`
	UpdatedAt     *time.Time `json:"updated_at"`
	DefaultsInUse bool       `json:"defaults_in_use"`
}

func defaultThresholds(volcano string) Thresholds {
	return Thresholds{Name: nameOf("gas_thresholds", volcano), VolcanoID: volcano, FluxWatchTD: 1000, FluxWarningTD: 3000, FluxWindowH: 3,
		RatioWindowH: 6, BaselineDays: 7, CO2SO2Jump: 2, MinGoodScans: 3, DefaultsInUse: true}
}

var alarmKinds = []string{"so2_flux", "co2_so2", "h2s_so2"}

// Alarm is a gas condition above its threshold now.
type Alarm struct {
	Name      string    `json:"name"`
	ID        string    `json:"id"`
	VolcanoID string    `json:"volcano_id"`
	Kind      string    `json:"kind"`
	Level     string    `json:"level"`
	Value     float64   `json:"value"`
	Threshold float64   `json:"threshold"`
	Baseline  *float64  `json:"baseline"`
	Unit      string    `json:"unit"`
	Since     time.Time `json:"since"`
	Detail    string    `json:"detail"`
}

// AlarmRecord keeps when a condition began and ended, for the trends and so a condition's onset is stable.
type AlarmRecord struct {
	ID        string     `json:"id"`
	Key       string     `json:"key"`
	VolcanoID string     `json:"volcano_id"`
	Kind      string     `json:"kind"`
	Level     string     `json:"level"`
	Peak      float64    `json:"peak"`
	Since     time.Time  `json:"since"`
	EndedAt   *time.Time `json:"ended_at"`
}
