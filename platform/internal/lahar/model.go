package lahar

import (
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
)

var (
	alarmStates      = []string{"normal", "watch", "warning", "flow"}
	pointKinds       = []string{"village", "bridge", "sand_mining", "road", "dam", "other"}
	detectorKinds    = []string{"afm", "seismic", "water_level"}
	depositSources   = []string{"survey", "assessment", "estimate"}
	reviewStates     = []string{"pending", "confirmed", "rejected"}
	impactSeverities = []string{"none", "minor", "moderate", "severe"}
	impactKinds      = []string{"bridge", "road", "sand_mining", "houses", "farmland", "check_dam", "casualties"}
)

var severity = map[string]int{"normal": 0, "watch": 1, "warning": 2, "flow": 3}

func worst(states ...string) string {
	w := "normal"
	for _, s := range states {
		if severity[s] > severity[w] {
			w = s
		}
	}
	return w
}

type Coord [2]float64

type Pair struct {
	Watch   float64 `json:"watch"`
	Warning float64 `json:"warning"`
}

type Curve struct {
	A float64 `json:"a"`
	B float64 `json:"b"`
}

type FlowThreshold struct {
	Watch       float64 `json:"watch"`
	Detection   float64 `json:"detection"`
	MinDuration float64 `json:"min_duration_s"`
}

type Thresholds struct {
	Rain1h  Pair `json:"rain_1h_mm"`
	Rain3h  Pair `json:"rain_3h_mm"`
	Rain24h Pair `json:"rain_24h_mm"`
	Event   Pair `json:"event_total_mm"`
	IDCurve struct {
		Watch   Curve `json:"watch"`
		Warning Curve `json:"warning"`
	} `json:"id_curve"`
	Flow FlowThreshold `json:"flow"`
}

// DefaultThresholds are where a new river starts, to be set from its own history.
func DefaultThresholds() Thresholds {
	t := Thresholds{Rain1h: Pair{20, 40}, Rain3h: Pair{40, 70}, Rain24h: Pair{80, 120}, Event: Pair{60, 100},
		Flow: FlowThreshold{Watch: 300, Detection: 800, MinDuration: 120}}
	t.IDCurve.Watch = Curve{30, 0.6}
	t.IDCurve.Warning = Curve{45, 0.6}
	return t
}

type Deposit struct {
	VolumeM3 *float64   `json:"volume_m3"`
	Source   string     `json:"source"`
	AsOf     *time.Time `json:"as_of"`
	Note     string     `json:"note"`
}

type WarningSetup struct {
	TemplateID *string  `json:"template_id"`
	GroupIDs   []string `json:"group_ids"`
	Area       string   `json:"area"`
}

type River struct {
	Name        string       `json:"name"`
	ID          string       `json:"id"`
	VolcanoID   string       `json:"volcano_id"`
	DisplayName string       `json:"display_name"`
	Sector      string       `json:"sector"`
	Catchment   []Coord      `json:"catchment"`
	Channel     []Coord      `json:"channel"`
	Deposit     Deposit      `json:"deposit"`
	Thresholds  Thresholds   `json:"thresholds"`
	Warning     WarningSetup `json:"warning"`
	CreatedAt   time.Time    `json:"created_at"`
	UpdatedAt   time.Time    `json:"updated_at"`
}

type Point struct {
	Name        string   `json:"name"`
	ID          string   `json:"id"`
	RiverID     string   `json:"river_id"`
	DisplayName string   `json:"display_name"`
	Kind        string   `json:"kind"`
	DistanceKm  float64  `json:"distance_km"`
	Lon         float64  `json:"lon"`
	Lat         float64  `json:"lat"`
	Population  *float64 `json:"population"`
	Note        string   `json:"note"`
}

type Gauge struct {
	Name         string   `json:"name"`
	ID           string   `json:"id"`
	DisplayName  string   `json:"display_name"`
	SiteID       *string  `json:"site_id"`
	InstrumentID *string  `json:"instrument_id"`
	Station      *string  `json:"station"`
	Channel      *string  `json:"channel"`
	Lon          float64  `json:"lon"`
	Lat          float64  `json:"lat"`
	ElevationM   *float64 `json:"elevation_m"`
	RiverIDs     []string `json:"river_ids"`
	Active       bool     `json:"active"`
}

type Detector struct {
	Name        string  `json:"name"`
	ID          string  `json:"id"`
	DisplayName string  `json:"display_name"`
	RiverID     string  `json:"river_id"`
	Kind        string  `json:"kind"`
	SiteID      *string `json:"site_id"`
	Station     *string `json:"station"`
	Channel     *string `json:"channel"`
	DistanceKm  float64 `json:"distance_km"`
	Lon         float64 `json:"lon"`
	Lat         float64 `json:"lat"`
	Camera      *string `json:"camera"`
	CCTVURL     *string `json:"cctv_url"`
	Active      bool    `json:"active"`
}

// unit is what a detector's amplitude is read in.
func (d *Detector) unit() string {
	if d.Kind == "water_level" {
		return "cm"
	}
	return "counts"
}

type Review struct {
	By   string    `json:"by"`
	At   time.Time `json:"at"`
	Note string    `json:"note"`
}

type Sighting struct {
	DetectorID string    `json:"detector_id"`
	Onset      time.Time `json:"onset"`
	PeakAt     time.Time `json:"peak_at"`
	Peak       float64   `json:"peak"`
	DurationS  float64   `json:"duration_s"`
}

type Arrival struct {
	PointID string    `json:"point_id"`
	ETA     time.Time `json:"eta"`
	Passed  bool      `json:"passed"`
}

type FlowEvent struct {
	Name       string     `json:"name"`
	ID         string     `json:"id"`
	RiverID    string     `json:"river_id"`
	DetectedAt time.Time  `json:"detected_at"`
	Status     string     `json:"status"`
	Stations   []Sighting `json:"stations"`
	FrontSpeed *float64   `json:"front_speed_ms"`
	Arrivals   []Arrival  `json:"arrivals"`
	Review     *Review    `json:"review"`
	LaharID    *string    `json:"lahar_id"`
}

type LaharRain struct {
	EventMM      *float64 `json:"event_mm"`
	PeakMMH      *float64 `json:"peak_mm_h"`
	Antecedent7d *float64 `json:"antecedent_7d_mm"`
}

type LaharWarning struct {
	At          time.Time `json:"at"`
	Summary     string    `json:"summary"`
	BroadcastID *string   `json:"broadcast_id"`
}

type Impact struct {
	Severity string   `json:"severity"`
	Kinds    []string `json:"kinds"`
	Summary  string   `json:"summary"`
}

type Lahar struct {
	Name        string         `json:"name"`
	ID          string         `json:"id"`
	RiverID     string         `json:"river_id"`
	StartedAt   time.Time      `json:"started_at"`
	EndedAt     *time.Time     `json:"ended_at"`
	Season      string         `json:"season"`
	FlowEventID *string        `json:"flow_event_id"`
	Rain        LaharRain      `json:"rain"`
	DetectedAt  *time.Time     `json:"detected_at"`
	FurthestKm  *float64       `json:"furthest_km"`
	VolumeM3    *float64       `json:"volume_m3"`
	Warnings    []LaharWarning `json:"warnings"`
	Impact      Impact         `json:"impact"`
	Camera      *string        `json:"camera"`
	Notes       string         `json:"notes"`
	CreatedBy   string         `json:"created_by"`
	CreatedAt   time.Time      `json:"created_at"`
	UpdatedAt   time.Time      `json:"updated_at"`
}

type Ack struct {
	Since time.Time `json:"since"`
	By    string    `json:"by"`
	At    time.Time `json:"at"`
	Note  string    `json:"note"`
}

type WarningRecord struct {
	BroadcastID string    `json:"broadcast_id"`
	Title       string    `json:"title"`
	At          time.Time `json:"at"`
	By          string    `json:"by"`
	State       string    `json:"state"`
}

// AlarmRecord is what people did about a river's alarm: the acknowledgement of its current state and the warnings
// they opened in Broadcast. The state itself is evaluated from the readings and detections.
type AlarmRecord struct {
	RiverID  string          `json:"river_id"`
	Ack      *Ack            `json:"ack"`
	Warnings []WarningRecord `json:"warnings"`
}

type Reason struct {
	Kind       string  `json:"kind"`
	Level      string  `json:"level"`
	Value      float64 `json:"value"`
	Threshold  float64 `json:"threshold"`
	DetectorID *string `json:"detector_id"`
}

type StateAt struct {
	State string    `json:"state"`
	At    time.Time `json:"at"`
}

type AckOut struct {
	By   string    `json:"by"`
	At   time.Time `json:"at"`
	Note string    `json:"note"`
}

type Alarm struct {
	Name         string          `json:"name"`
	RiverID      string          `json:"river_id"`
	State        string          `json:"state"`
	Since        time.Time       `json:"since"`
	Reasons      []Reason        `json:"reasons"`
	Acknowledged *AckOut         `json:"acknowledged"`
	Warnings     []WarningRecord `json:"warnings"`
	History      []StateAt       `json:"history"`
	FlowEventID  *string         `json:"flow_event_id"`
}

type Totals struct {
	IntensityMMH        float64 `json:"intensity_mm_h"`
	R1h                 float64 `json:"r1h"`
	R3h                 float64 `json:"r3h"`
	R24h                float64 `json:"r24h"`
	EventMM             float64 `json:"event_mm"`
	EventHours          float64 `json:"event_hours"`
	Antecedent7d        float64 `json:"antecedent_7d"`
	EffectiveAntecedent float64 `json:"effective_antecedent"`
}

type GaugeStatus struct {
	GaugeID string `json:"gauge_id"`
	Totals
	State           string     `json:"state"`
	LastAt          *time.Time `json:"last_at"`
	Completeness24h float64    `json:"completeness_24h"`
}

type DetectorStatus struct {
	DetectorID string     `json:"detector_id"`
	State      string     `json:"state"`
	Amplitude  *float64   `json:"amplitude"`
	LastAt     *time.Time `json:"last_at"`
}

type RiverStatus struct {
	RiverID string            `json:"river_id"`
	Rain    Totals            `json:"rain"`
	Levels  map[string]string `json:"levels"`
}

type Gap struct {
	From time.Time `json:"from"`
	To   time.Time `json:"to"`
}

type RainEvent struct {
	Start     time.Time `json:"start"`
	End       time.Time `json:"end"`
	TotalMM   float64   `json:"total_mm"`
	DurationH float64   `json:"duration_h"`
	MeanMMH   float64   `json:"mean_mm_h"`
	PeakMMH   float64   `json:"peak_mm_h"`
	Ongoing   bool      `json:"ongoing"`
}

// Settings holds the service's own state: when the sample was written, if it was, and how far its simulated
// readings go.
type Settings struct {
	SampleSeededAt *time.Time `json:"sample_seeded_at"`
	SimulatedUntil *time.Time `json:"simulated_until"`
}

func nameOf(typ, id string) string { return resname.MustBuild(typ, id) }

func ptr[T any](v T) *T { return &v }
