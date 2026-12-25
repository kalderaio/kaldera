package twin

import "time"

// Conditions, ordered by how bad they are for the timeline's "worst in the step".
const (
	OK       = "ok"
	Degraded = "degraded"
	Down     = "down"
	Unknown  = "unknown"
	Planned  = "planned"
)

var conditionChar = map[string]byte{OK: 'o', Degraded: 'd', Down: 'x', Unknown: 'u', Planned: 'p'}
var charRank = map[byte]int{'x': 3, 'd': 2, 'u': 1, 'p': 1, 'o': 0}

type Node struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Kind    string   `json:"kind"`
	Label   string   `json:"label"`
	Sub     string   `json:"sub"`
	SiteID  string   `json:"site_id"`
	Station string   `json:"station"`
	Lon     *float64 `json:"lon"`
	Lat     *float64 `json:"lat"`
	// Restricted: the registry classifies the place restricted; its coordinates go only to precise-location readers.
	Restricted bool     `json:"-"`
	LinkKind   string   `json:"link_kind"`
	Channels   []string `json:"channels"`
}

type Edge struct {
	From  string `json:"from"`
	To    string `json:"to"`
	Role  string `json:"role"`
	Group string `json:"group"`
}

type Graph struct {
	GeneratedAt time.Time `json:"generated_at"`
	Nodes       []Node    `json:"nodes"`
	Edges       []Edge    `json:"edges"`
}

type Metrics struct {
	BatteryV        *float64 `json:"battery_v"`
	TemperatureC    *float64 `json:"temperature_c"`
	LatencyS        *float64 `json:"latency_s"`
	CompletenessPct *float64 `json:"completeness_pct"`
	MassMaxPct      *float64 `json:"mass_max_pct"`
	RTTMs           *float64 `json:"rtt_ms"`
	LossPct         *float64 `json:"loss_pct"`
	StoragePct      *float64 `json:"storage_pct"`
	// NoiseDB is the noisiest seismic channel's median PSD height above the NLNM over QC's recent hours, in dB.
	NoiseDB *float64 `json:"noise_db"`
}

type StationConfig struct {
	AgentVersion     string   `json:"agent_version"`
	ConfigVersion    int      `json:"config_version"`
	SampleIntervalMs int      `json:"sample_interval_ms"`
	Channels         []string `json:"channels"`
}

type NodeState struct {
	ID        string         `json:"id"`
	Condition string         `json:"condition"`
	Reasons   []string       `json:"reasons"`
	Metrics   *Metrics       `json:"metrics"`
	Reported  *StationConfig `json:"reported"`
	Desired   *StationConfig `json:"desired"`
}

type Snapshot struct {
	At    time.Time   `json:"at"`
	Live  bool        `json:"live"`
	Nodes []NodeState `json:"nodes"`
}

type Timeline struct {
	From  time.Time         `json:"from"`
	To    time.Time         `json:"to"`
	StepS int               `json:"step_s"`
	Times []time.Time       `json:"times"`
	Nodes map[string]string `json:"nodes"`
}

// Change is one entry of the merged change log: the twin's own condition transitions and the sources' records.
type Change struct {
	ID      string    `json:"id"`
	At      time.Time `json:"at"`
	NodeID  string    `json:"node_id"`
	Station string    `json:"station"`
	Source  string    `json:"source"`
	Kind    string    `json:"kind"`
	Summary string    `json:"summary"`
	From    string    `json:"from"`
	To      string    `json:"to"`
	Actor   string    `json:"actor"`
	Ref     string    `json:"ref"`
}

type Counts struct {
	OK       int `json:"ok"`
	Degraded int `json:"degraded"`
	Down     int `json:"down"`
	Unknown  int `json:"unknown"`
	Total    int `json:"total"`
}

type Summary struct {
	At                time.Time `json:"at"`
	Stations          Counts    `json:"stations"`
	Links             Counts    `json:"links"`
	Gateways          Counts    `json:"gateways"`
	ForecastIssues14d int       `json:"forecast_issues_14d"`
	OpenPredictions   int       `json:"open_predictions"`
}

type QualityArea struct {
	Good float64 `json:"good"`
	Fair float64 `json:"fair"`
	Poor float64 `json:"poor"`
}

type Coverage struct {
	Grid          Grid        `json:"grid"`
	Before        []int       `json:"before"`
	After         []int       `json:"after"`
	AreaKm2Before QualityArea `json:"area_km2_before"`
	AreaKm2After  QualityArea `json:"area_km2_after"`
	RadiusKm      float64     `json:"radius_km"`
}

type EventEffect struct {
	ID              string    `json:"id"`
	Name            string    `json:"name"`
	Time            time.Time `json:"time"`
	Magnitude       *float64  `json:"magnitude"`
	Lon             float64   `json:"lon"`
	Lat             float64   `json:"lat"`
	StationsBefore  int       `json:"stations_before"`
	StationsAfter   int       `json:"stations_after"`
	LostStations    []string  `json:"lost_stations"`
	LocatableBefore bool      `json:"locatable_before"`
	LocatableAfter  bool      `json:"locatable_after"`
	Basis           string    `json:"basis"`
}

type Affected struct {
	ID     string   `json:"id"`
	Effect string   `json:"effect"`
	Path   []string `json:"path"`
}

type ImpactSummary struct {
	StationsTotal      int     `json:"stations_total"`
	StationsLost       int     `json:"stations_lost"`
	ChannelsTotal      int     `json:"channels_total"`
	ChannelsLost       int     `json:"channels_lost"`
	EventsChecked      int     `json:"events_checked"`
	EventsDegraded     int     `json:"events_degraded"`
	EventsUnlocatable  int     `json:"events_unlocatable"`
	LocatableKm2Before float64 `json:"locatable_km2_before"`
	LocatableKm2After  float64 `json:"locatable_km2_after"`
}

type Impact struct {
	At               time.Time     `json:"at"`
	Failed           []string      `json:"failed"`
	Affected         []Affected    `json:"affected"`
	StationsLost     []string      `json:"stations_lost"`
	StationsDegraded []string      `json:"stations_degraded"`
	ChannelsLost     []string      `json:"channels_lost"`
	Coverage         Coverage      `json:"coverage"`
	Events           []EventEffect `json:"events"`
	Summary          ImpactSummary `json:"summary"`
}

type Scenario struct {
	ID          string        `json:"id"`
	Name        string        `json:"name"`
	Title       string        `json:"title"`
	Description string        `json:"description"`
	Failed      []string      `json:"failed"`
	Summary     ImpactSummary `json:"summary"`
	CreatedAt   time.Time     `json:"created_at"`
	CreatedBy   string        `json:"created_by"`
	UpdatedAt   time.Time     `json:"updated_at"`
}

type Point struct {
	T time.Time `json:"t"`
	V float64   `json:"v"`
}

type BandPoint struct {
	T  time.Time `json:"t"`
	V  float64   `json:"v"`
	Lo float64   `json:"lo"`
	Hi float64   `json:"hi"`
}

type Forecast struct {
	ID               string      `json:"id"`
	NodeID           string      `json:"node_id"`
	Station          string      `json:"station"`
	Metric           string      `json:"metric"`
	Component        string      `json:"component"`
	Unit             string      `json:"unit"`
	History          []Point     `json:"history"`
	Projection       []BandPoint `json:"projection"`
	SlopePerDay      float64     `json:"slope_per_day"`
	Direction        string      `json:"direction"`
	Warning          float64     `json:"warning"`
	Fault            float64     `json:"fault"`
	CrossesWarningAt *time.Time  `json:"crosses_warning_at"`
	CrossesFaultAt   *time.Time  `json:"crosses_fault_at"`
	Confidence       float64     `json:"confidence"`
	R2               float64     `json:"r2"`
	Method           string      `json:"method"`
}

type SuggestedTask struct {
	Action        string  `json:"action"`
	Kind          string  `json:"kind"`
	Priority      string  `json:"priority"`
	EstimateHours float64 `json:"estimate_hours"`
}

// Prediction states. A prediction closes when the Planner task recorded for it is done.
const (
	PredOpen      = "open"
	PredPlanned   = "planned"
	PredDismissed = "dismissed"
	PredClosed    = "closed"
)

type Prediction struct {
	ID              string        `json:"id"`
	Name            string        `json:"name"`
	ForecastID      string        `json:"forecast_id"`
	NodeID          string        `json:"node_id"`
	Station         string        `json:"station"`
	Kind            string        `json:"kind"`
	Severity        string        `json:"severity"`
	CrossesAt       time.Time     `json:"crosses_at"`
	Due             time.Time     `json:"due"`
	Confidence      float64       `json:"confidence"`
	State           string        `json:"state"`
	DismissedReason string        `json:"dismissed_reason"`
	DismissedBy     string        `json:"dismissed_by"`
	DismissedAt     string        `json:"dismissed_at"`
	TaskID          string        `json:"task_id"`
	TaskName        string        `json:"task_name"`
	Suggested       SuggestedTask `json:"suggested"`
	CreatedAt       time.Time     `json:"created_at"`
	ClosedAt        string        `json:"closed_at,omitempty"`
}

func fptr(v float64) *float64 { return &v }
