package alarms

import (
	"slices"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

var (
	kAlarms = docstore.Kind{Table: "alarms_alarms", Cols: []string{"dedup_key", "open", "drill", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		a := v.(*Alarm)
		open := "0"
		if a.Open() {
			open = "1"
		}
		drill := "0"
		if a.Drill != nil {
			drill = "1"
		}
		return map[string]string{"dedup_key": a.Key, "open": open, "drill": drill, "sort_at": docstore.Stamp(a.RaisedAt) + " " + a.ID}
	}}
	kTeams     = docstore.Kind{Table: "alarms_teams"}
	kRules     = docstore.Kind{Table: "alarms_rules"}
	kOverrides = docstore.Kind{Table: "alarms_overrides", Cols: []string{"team_id"}, Index: func(v any) map[string]string {
		return map[string]string{"team_id": v.(*Override).TeamID}
	}}
	kHandovers = docstore.Kind{Table: "alarms_handovers", Cols: []string{"team_id"}, Index: func(v any) map[string]string {
		return map[string]string{"team_id": v.(*Handover).TeamID}
	}}
	kState    = docstore.Kind{Table: "alarms_state"}
	kMessages = docstore.Kind{Table: "alarms_inbox_messages", Cols: []string{"owner", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		m := v.(*Message)
		return map[string]string{"owner": m.Owner, "sort_at": docstore.Stamp(m.At) + " " + m.ID}
	}}
	kInbox = docstore.Kind{Table: "alarms_inbox_state"}
)

// Priorities, highest first, after ISA-18.2: each asks for a faster response than the next.
var severities = []string{"critical", "high", "medium", "low"}

func sevRank(s string) int {
	if i := slices.Index(severities, s); i >= 0 {
		return len(severities) - i
	}
	return 0
}

var (
	states       = []string{"raised", "acknowledged", "resolved", "cleared"}
	sourceKinds  = []string{"events", "health", "lahar", "aviation", "twin", "gas", "similarity", "thermal", "infrasound", "criteria", "manual", "signal", "drill"}
	subjectKinds = []string{"station", "stream", "post", "gateway", "acquisition-server", "service", "application", "consumer-group", "river", "volcano", "catalogue", "other"}
	targets      = []string{"primary", "secondary", "head"}
	pageChannels = []string{"email", "sms", "telegram"}
)

// Subject is the thing an alarm concerns, for placing it on the board.
type Subject struct {
	Kind  string `json:"kind"`
	ID    string `json:"id"`
	Label string `json:"label"`
}

type Shelf struct {
	Until  time.Time `json:"until"`
	Reason string    `json:"reason"`
	By     string    `json:"by"`
	At     time.Time `json:"at"`
}

// Step is one rung of the escalation ladder that was reached: who was paged, and how it went.
type Step struct {
	Level       int       `json:"level"`
	Target      string    `json:"target"`
	Email       string    `json:"email"`
	At          time.Time `json:"at"`
	Status      string    `json:"status"` // sending, sent, failed, no_one, no_contact
	BroadcastID string    `json:"broadcast_id"`
	Detail      string    `json:"detail"`
	// Receipt follows a drill's page to its delivery.
	Receipt *Receipt `json:"receipt,omitempty"`
}

type Entry struct {
	At       time.Time `json:"at"`
	Kind     string    `json:"kind"`
	By       string    `json:"by"`
	Note     string    `json:"note"`
	Severity string    `json:"severity,omitempty"`
	Email    string    `json:"email,omitempty"`
	Level    *int      `json:"level,omitempty"`
}

type Alarm struct {
	ID        string  `json:"id"`
	Key       string  `json:"dedup_key"`
	Source    string  `json:"source"`
	SourceRef string  `json:"source_ref"`
	Severity  string  `json:"severity"`
	Title     string  `json:"title"`
	Detail    string  `json:"detail"`
	Subject   Subject `json:"subject"`
	State     string  `json:"state"`
	// Active: the source still reports the condition.
	Active    bool       `json:"active"`
	RaisedAt  time.Time  `json:"raised_at"`
	LastSeen  time.Time  `json:"last_seen"`
	UpdatedAt time.Time  `json:"updated_at"`
	AckedAt   *time.Time `json:"acknowledged_at"`
	AckedBy   string     `json:"acknowledged_by"`
	ClosedAt  *time.Time `json:"closed_at"`
	ClosedBy  string     `json:"closed_by"`
	Shelf     *Shelf     `json:"shelf"`
	Count     int        `json:"count"`
	Flaps     int        `json:"flaps"`
	RuleID    string     `json:"rule_id"`
	TeamID    string     `json:"team_id"`
	Notify    bool       `json:"notify"`
	Assignee  string     `json:"assignee"`
	Steps     []Step     `json:"steps"`
	// EscalateFrom is when the ladder's timers count from: the raise, a re-raise or the end of a shelving.
	EscalateFrom time.Time `json:"escalate_from"`
	Timeline     []Entry   `json:"timeline"`
	// Drill is set on a drill: a test alarm, not a real one.
	Drill *Drill `json:"drill"`
}

func (a *Alarm) Open() bool { return a.State == "raised" || a.State == "acknowledged" }

func (a *Alarm) shelved(now time.Time) bool { return a.Shelf != nil && a.Shelf.Until.After(now) }

func (a *Alarm) log(e Entry) {
	a.Timeline = append(a.Timeline, e)
	if len(a.Timeline) > 300 {
		a.Timeline = a.Timeline[len(a.Timeline)-300:]
	}
}

type Member struct {
	Email       string `json:"email"`
	DisplayName string `json:"display_name"`
}

type Level struct {
	AfterMinutes float64 `json:"after_minutes"`
	Target       string  `json:"target"`
}

// Rotation hands the primary duty from one member to the next every ShiftHours, from Anchor on.
type Rotation struct {
	Anchor     time.Time `json:"anchor"`
	ShiftHours int       `json:"shift_hours"`
	Order      []string  `json:"order"`
}

type Team struct {
	ID          string   `json:"id"`
	DisplayName string   `json:"display_name"`
	Description string   `json:"description"`
	Members     []Member `json:"members"`
	// Head is the duty head, the ladder's last rung.
	Head       string    `json:"head"`
	Rotation   Rotation  `json:"rotation"`
	Escalation []Level   `json:"escalation"`
	Channels   []string  `json:"channels"`
	UpdatedAt  time.Time `json:"updated_at"`
	UpdatedBy  string    `json:"updated_by"`
}

func (tm *Team) member(email string) *Member {
	for i := range tm.Members {
		if tm.Members[i].Email == email {
			return &tm.Members[i]
		}
	}
	return nil
}

// Override puts someone else on primary duty for a while; a swap is a pair of them.
type Override struct {
	ID        string    `json:"id"`
	TeamID    string    `json:"team_id"`
	Start     time.Time `json:"start"`
	End       time.Time `json:"end"`
	Email     string    `json:"email"`
	Replaces  string    `json:"replaces"`
	Kind      string    `json:"kind"` // override, swap
	SwapID    string    `json:"swap_id"`
	Reason    string    `json:"reason"`
	CreatedAt time.Time `json:"created_at"`
	CreatedBy string    `json:"created_by"`
}

type Handover struct {
	ID     string    `json:"id"`
	TeamID string    `json:"team_id"`
	Shift  int       `json:"shift"`
	Start  time.Time `json:"start"`
	End    time.Time `json:"end"`
	Email  string    `json:"email"`
	Note   string    `json:"note"`
	By     string    `json:"by"`
	At     time.Time `json:"at"`
}

// Rule routes alarms to a team: the first enabled rule, in order, that matches.
type Rule struct {
	ID           string    `json:"id"`
	DisplayName  string    `json:"display_name"`
	Order        int       `json:"order"`
	Sources      []string  `json:"sources"`
	SubjectKinds []string  `json:"subject_kinds"`
	SubjectIDs   []string  `json:"subject_ids"`
	MinSeverity  string    `json:"min_severity"`
	TeamID       string    `json:"team_id"`
	Notify       bool      `json:"notify"`
	Enabled      bool      `json:"enabled"`
	UpdatedAt    time.Time `json:"updated_at"`
	UpdatedBy    string    `json:"updated_by"`
}

func (r *Rule) matches(a *Alarm) bool {
	return r.Enabled && (len(r.Sources) == 0 || slices.Contains(r.Sources, a.Source)) &&
		(len(r.SubjectKinds) == 0 || slices.Contains(r.SubjectKinds, a.Subject.Kind)) &&
		(len(r.SubjectIDs) == 0 || slices.Contains(r.SubjectIDs, a.Subject.ID)) && sevRank(a.Severity) >= sevRank(r.MinSeverity)
}

// SourceStatus is how a source's feed is doing, as the last poll or message found it.
type SourceStatus struct {
	Source  string     `json:"source"`
	Mode    string     `json:"mode"` // poll, kafka, push
	LastOK  *time.Time `json:"last_ok"`
	LastErr string     `json:"last_error"`
	ErrAt   *time.Time `json:"error_at"`
}

func nameOf(typ, id string) string { return resname.MustBuild(typ, id) }

func ptr[T any](v T) *T { return &v }

func nz[T any](s []T) []T {
	if s == nil {
		return []T{}
	}
	return s
}
