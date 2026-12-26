package obslog

import (
	"encoding/json"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
)

// Post is an observation post: where observers watch the volcano from and which way they look at its summit.
type Post struct {
	ID          string   `json:"id"`
	Volcano     string   `json:"volcano"`
	DisplayName string   `json:"display_name"`
	Lat         *float64 `json:"lat"`
	Lon         *float64 `json:"lon"`
	ElevationM  *float64 `json:"elevation_m"`
	// ViewAzimuthDeg is the bearing from the post to the summit, degrees clockwise from north.
	ViewAzimuthDeg float64   `json:"view_azimuth_deg"`
	DistanceKm     *float64  `json:"distance_km"`
	CameraSID      string    `json:"camera_sid"`
	Active         bool      `json:"active"`
	Notes          string    `json:"notes"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
	UpdatedBy      string    `json:"updated_by"`
	Sample         bool      `json:"sample"`
}

// Shift is one post's watch of a few hours. Its entries can change until it is signed; then neither can.
type Shift struct {
	ID          string     `json:"id"`
	PostID      string     `json:"post_id"`
	Volcano     string     `json:"volcano"`
	Start       time.Time  `json:"start"`
	End         time.Time  `json:"end"`
	Status      string     `json:"status"`
	Observers   []string   `json:"observers"`
	EntryCount  int        `json:"entry_count"`
	OpenedAt    time.Time  `json:"opened_at"`
	SignedBy    string     `json:"signed_by"`
	SignedAt    *time.Time `json:"signed_at"`
	SignComment string     `json:"sign_comment"`
}

type Plume struct {
	Observed  bool     `json:"observed"`
	Colour    string   `json:"colour"`
	Intensity string   `json:"intensity"`
	HeightM   *float64 `json:"height_m"`
	Drift     string   `json:"drift"`
}

// Activity is a run of avalanches, rockfalls or pyroclastic flows seen going one way.
type Activity struct {
	Kind      string   `json:"kind"`
	Direction string   `json:"direction"`
	RunoutM   *float64 `json:"runout_m"`
	Count     int      `json:"count"`
	Place     string   `json:"place"`
}

type Frame struct {
	SID     string `json:"sid"`
	SHA256  string `json:"sha256"`
	Start   string `json:"start"`
	Station string `json:"station"`
}

// Entry is one visual observation from a post.
type Entry struct {
	ID            string     `json:"id"`
	PostID        string     `json:"post_id"`
	ShiftID       string     `json:"shift_id"`
	Volcano       string     `json:"volcano"`
	ObservedAt    time.Time  `json:"observed_at"`
	Weather       string     `json:"weather"`
	Visibility    string     `json:"visibility"`
	VisibilityKm  *float64   `json:"visibility_km"`
	Summit        string     `json:"summit"`
	Plume         Plume      `json:"plume"`
	Activity      []Activity `json:"activity"`
	Incandescence string     `json:"incandescence"`
	Sounds        []string   `json:"sounds"`
	Notes         string     `json:"notes"`
	Frames        []Frame    `json:"frames"`
	Signed        bool       `json:"signed"`
	CreatedBy     string     `json:"created_by"`
	CreatedAt     time.Time  `json:"created_at"`
	UpdatedBy     string     `json:"updated_by"`
	UpdatedAt     time.Time  `json:"updated_at"`
}

// Report is a periodic report from draft to signed. A signed report is never written again: a correction is a new
// version that names it, and its history and publication live in their own records.
type Report struct {
	ID          string    `json:"id"`
	Volcano     string    `json:"volcano"`
	VolcanoName string    `json:"volcano_name"`
	Kind        string    `json:"kind"`
	PeriodStart time.Time `json:"period_start"`
	PeriodEnd   time.Time `json:"period_end"`
	Timezone    string    `json:"timezone"`
	Version     int       `json:"version"`
	Corrects    *string   `json:"corrects"`
	// Revision counts the saves, so that one made from an older copy is refused.
	Revision        int       `json:"revision"`
	CorrectionNote  string    `json:"correction_note"`
	Status          string    `json:"status"`
	Narrative       string    `json:"narrative"`
	Recommendations string    `json:"recommendations"`
	Data            *Snapshot `json:"data,omitempty"`
	// Document is set on a report whose volcano has a template for its kind; its words are the report's.
	Document      *Document  `json:"document,omitempty"`
	CreatedBy     string     `json:"created_by"`
	CreatedAt     time.Time  `json:"created_at"`
	UpdatedAt     time.Time  `json:"updated_at"`
	SubmittedBy   string     `json:"submitted_by"`
	SubmittedAt   *time.Time `json:"submitted_at"`
	SignedBy      string     `json:"signed_by"`
	SignedAt      *time.Time `json:"signed_at"`
	ReturnComment string     `json:"return_comment"`
}

type HistoryEntry struct {
	At      time.Time `json:"at"`
	By      string    `json:"by"`
	Action  string    `json:"action"`
	Comment string    `json:"comment"`
}

type historyDoc struct {
	ID       string    `json:"id"`
	ReportID string    `json:"report_id"`
	At       time.Time `json:"at"`
	By       string    `json:"by"`
	Action   string    `json:"action"`
	Comment  string    `json:"comment"`
	Seq      int64     `json:"seq"`
}

// Publication is a signed report's hand-over to Broadcast. It changes as Broadcast reports; the report does not.
type Publication struct {
	ReportID    string          `json:"report_id"`
	Status      string          `json:"status"`
	BroadcastID *string         `json:"broadcast_id"`
	Groups      []string        `json:"groups"`
	Reason      string          `json:"reason"`
	Retryable   bool            `json:"retryable"`
	PublishedBy string          `json:"published_by"`
	PublishedAt time.Time       `json:"published_at"`
	UpdatedAt   time.Time       `json:"updated_at"`
	Totals      DeliveryTotals  `json:"totals"`
	Events      []DeliveryEvent `json:"events"`
}

type DeliveryTotals struct {
	Total     int `json:"total"`
	Delivered int `json:"delivered"`
	Pending   int `json:"pending"`
	Failed    int `json:"failed"`
}

type DeliveryEvent struct {
	At     time.Time `json:"at"`
	Status string    `json:"status"`
	Detail string    `json:"detail"`
}

type Settings struct {
	ShiftHours        int        `json:"shift_hours"`
	ShiftStartHour    int        `json:"shift_start_hour"`
	BroadcastGroups   []string   `json:"broadcast_groups"`
	BroadcastPriority string     `json:"broadcast_priority"`
	UpdatedAt         *time.Time `json:"updated_at"`
	UpdatedBy         string     `json:"updated_by"`
}

func defaultSettings() *Settings {
	return &Settings{ShiftHours: 6, ShiftStartHour: 0, BroadcastGroups: []string{}, BroadcastPriority: "routine"}
}

func nameOf(typ, id string) string {
	n, _ := resname.Build(typ, id)
	return n
}

// named serves v with its full resource name first.
func named(name string, v any) ([]byte, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	nb, _ := json.Marshal(name)
	out := append([]byte(`{"name":`), nb...)
	if len(b) > 2 {
		out = append(out, ',')
	}
	return append(out, b[1:]...), nil
}

type entryOut Entry

func (e entryOut) MarshalJSON() ([]byte, error) {
	type plain Entry
	return named(nameOf("observation_entry", e.ID), plain(e))
}

type shiftOut struct {
	*Shift
	Entries []entryOut `json:"entries,omitempty"`
}

func (s shiftOut) MarshalJSON() ([]byte, error) {
	type plain struct {
		*Shift
		Entries []entryOut `json:"entries,omitempty"`
	}
	return named(nameOf("observation_shift", s.ID), plain(s))
}

type postOut struct {
	*Post
	CurrentShift *Shift `json:"current_shift"`
}

func (p postOut) MarshalJSON() ([]byte, error) {
	type plain struct {
		*Post
		CurrentShift *Shift `json:"current_shift"`
	}
	return named(nameOf("observation_post", p.ID), plain(p))
}

// reportOut is a report as served, with what is kept beside it: who corrected it, its publication and its history.
type reportOut struct {
	*Report
	CorrectedBy *string        `json:"corrected_by"`
	Publication *Publication   `json:"publication"`
	History     []HistoryEntry `json:"history,omitempty"`
}

func (r reportOut) MarshalJSON() ([]byte, error) {
	type plain struct {
		*Report
		CorrectedBy *string        `json:"corrected_by"`
		Publication *Publication   `json:"publication"`
		History     []HistoryEntry `json:"history,omitempty"`
	}
	return named(nameOf("periodic_report", r.ID), plain(r))
}
