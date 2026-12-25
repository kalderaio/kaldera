// Package recordings decides which camera video leaves the stations and how long stored camera files are kept.
//
// Stations keep a rolling buffer per camera and report what it holds in their heartbeats. Clips are requested from
// it for a window, by trigger rules when the platform declares an event or raises an alarm, or by hand; requests reach
// the station through its desired state in the device service, never through a connection to the station.
//
// Retention: each stored file has a class: still (an image stream), clip (video), or event (any file overlapping a
// kept clip window, never deleted). The classes' defaults come from the site's file; operators override them per
// stream. An expired file is moved to the cold tier, scheduled for deletion after a delay during which it can be
// held, and then deleted; every deletion is kept as a record.
package recordings

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"slices"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

const (
	ClassStill = "still"
	ClassClip  = "clip"
	ClassEvent = "event"
)

type ClassPolicy struct {
	ColdAfterDays   int `json:"cold_after_days"`
	DeleteAfterDays int `json:"delete_after_days"`
}

// Defaults are the site's retention defaults, from a file that changes with a deployment.
type Defaults struct {
	Classes         map[string]ClassPolicy `json:"classes"`
	DeleteDelayDays int                    `json:"delete_delay_days"`
	CapacityBytes   int64                  `json:"capacity_bytes"`
}

func BuiltinDefaults() Defaults {
	return Defaults{
		Classes: map[string]ClassPolicy{
			ClassStill: {ColdAfterDays: 90, DeleteAfterDays: 1825},
			ClassClip:  {ColdAfterDays: 7, DeleteAfterDays: 30},
			ClassEvent: {ColdAfterDays: 365},
		},
		DeleteDelayDays: 7,
	}
}

// LoadDefaults reads path over the built-in defaults; an empty path keeps them.
func LoadDefaults(path string) (Defaults, error) {
	d := BuiltinDefaults()
	if path == "" {
		return d, nil
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return d, err
	}
	var in Defaults
	if err := json.Unmarshal(b, &in); err != nil {
		return d, fmt.Errorf("recordings: %s: %w", path, err)
	}
	for k, v := range in.Classes {
		if _, ok := d.Classes[k]; !ok {
			return d, fmt.Errorf("recordings: %s: unknown class %q", path, k)
		}
		d.Classes[k] = v
	}
	if in.DeleteDelayDays != 0 {
		d.DeleteDelayDays = in.DeleteDelayDays
	}
	d.CapacityBytes = in.CapacityBytes
	return d, d.check()
}

func (d Defaults) check() error {
	for k, p := range d.Classes {
		if err := p.check(); err != nil {
			return fmt.Errorf("recordings: class %s: %w", k, err)
		}
	}
	if d.Classes[ClassEvent].DeleteAfterDays != 0 {
		return errors.New("recordings: event-linked files are kept permanently; delete_after_days must be 0")
	}
	if d.DeleteDelayDays < 1 || d.DeleteDelayDays > 365 {
		return errors.New("recordings: delete_delay_days must be 1 to 365")
	}
	if d.CapacityBytes < 0 {
		return errors.New("recordings: capacity_bytes must not be negative")
	}
	return nil
}

func (p ClassPolicy) check() error {
	if p.ColdAfterDays < 0 || p.DeleteAfterDays < 0 || p.ColdAfterDays > 36500 || p.DeleteAfterDays > 36500 {
		return errors.New("days must be 0 to 36500")
	}
	if p.ColdAfterDays > 0 && p.DeleteAfterDays > 0 && p.ColdAfterDays >= p.DeleteAfterDays {
		return errors.New("cold_after_days must be before delete_after_days")
	}
	return nil
}

// Override is an operator's per-stream change to its class; nil keeps the default.
type Override struct {
	SID             string    `json:"sid"`
	ColdAfterDays   *int      `json:"cold_after_days"`
	DeleteAfterDays *int      `json:"delete_after_days"`
	UpdatedBy       string    `json:"updated_by"`
	UpdatedAt       time.Time `json:"updated_at"`
}

// ClassOf is a stored file's base class by its format.
func ClassOf(format string) string {
	if format == "jpeg" || format == "png" {
		return ClassStill
	}
	return ClassClip
}

// Policy is the effective policy for a stream's files of class (o may be nil). Event-linked files take the event
// class's cold age and are never deleted, whatever the override.
func (d Defaults) Policy(class string, o *Override) ClassPolicy {
	p := d.Classes[class]
	if class == ClassEvent || o == nil {
		return p
	}
	if o.ColdAfterDays != nil {
		p.ColdAfterDays = *o.ColdAfterDays
	}
	if o.DeleteAfterDays != nil {
		p.DeleteAfterDays = *o.DeleteAfterDays
	}
	return p
}

// Clip states. Open ones are in the station's desired state.
const (
	ClipQueued    = "queued"
	ClipWaiting   = "waiting"
	ClipUploading = "uploading"
	ClipDone      = "done"
	ClipPartial   = "partial"
	ClipMissing   = "missing"
	ClipFailed    = "failed"
	ClipCancelled = "cancelled"
	ClipExpired   = "expired"
)

func OpenState(s string) bool { return s == ClipQueued || s == ClipWaiting || s == ClipUploading }

type Clip struct {
	ID          string    `json:"id"`
	SID         string    `json:"sid"`
	StationID   string    `json:"station_id"`
	From        time.Time `json:"from"`
	To          time.Time `json:"to"`
	Reason      string    `json:"reason"` // event, alarm, manual
	Ref         string    `json:"ref"`
	Title       string    `json:"title"`
	Keep        bool      `json:"keep"`
	RequestedBy string    `json:"requested_by"`
	RequestedAt time.Time `json:"requested_at"`
	State       string    `json:"state"`
	StateReason string    `json:"state_reason"` // a wire.ClipReason code, or one of the Reason codes here
	Files       int       `json:"files"`
	Sent        int       `json:"sent"`
	Bytes       int64     `json:"bytes"`
	Detail      string    `json:"detail"`
	UpdatedAt   time.Time `json:"updated_at"`
}

func (c Clip) Request() wire.ClipRequest {
	return wire.ClipRequest{ID: c.ID, SID: c.SID, From: c.From, To: c.To}
}

// Rule requests clips from cameras when the platform declares a seismic event or raises an alarm at a volcano.
type Rule struct {
	ID           string   `json:"id"`
	Enabled      bool     `json:"enabled"`
	Volcano      string   `json:"volcano"`
	SIDs         []string `json:"sids"`
	Source       string   `json:"source"` // seismic, alarm
	EventTypes   []string `json:"event_types"`
	MinMagnitude *float64 `json:"min_magnitude"`
	AlarmSources []string `json:"alarm_sources"`
	MinSeverity  string   `json:"min_severity"`
	PreSeconds   int      `json:"pre_seconds"`
	PostSeconds  int      `json:"post_seconds"`
	Keep         bool     `json:"keep"`
}

type RuleSet struct {
	Rules     []Rule    `json:"rules"`
	UpdatedBy string    `json:"updated_by"`
	UpdatedAt time.Time `json:"updated_at"`
}

var (
	idPattern      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	volcanoPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$`)
	sidPattern     = regexp.MustCompile(`^FDSN:[A-Z0-9]{1,8}_[A-Z0-9-]{1,8}_[A-Z0-9-]{0,8}_[A-Z0-9]_[A-Z0-9]_[A-Z0-9]$`)
	severities     = []string{"", "low", "medium", "high", "critical"}
)

const (
	maxRules      = 100
	maxRuleWindow = 3600
	MaxClipWindow = time.Hour
)

func CheckRules(rs []Rule) error {
	if len(rs) > maxRules {
		return fmt.Errorf("at most %d rules", maxRules)
	}
	seen := map[string]bool{}
	for _, r := range rs {
		if !idPattern.MatchString(r.ID) || seen[r.ID] {
			return fmt.Errorf("rule id %q must be unique, 1 to 64 letters, digits, '.', '_' or '-'", r.ID)
		}
		seen[r.ID] = true
		if !volcanoPattern.MatchString(r.Volcano) {
			return fmt.Errorf("rule %s: volcano is required", r.ID)
		}
		if len(r.SIDs) == 0 || len(r.SIDs) > 50 {
			return fmt.Errorf("rule %s: 1 to 50 cameras", r.ID)
		}
		for _, s := range r.SIDs {
			if !sidPattern.MatchString(s) {
				return fmt.Errorf("rule %s: %q is not a stream ID", r.ID, s)
			}
		}
		if r.Source != "seismic" && r.Source != "alarm" {
			return fmt.Errorf("rule %s: source must be seismic or alarm", r.ID)
		}
		if !slices.Contains(severities, r.MinSeverity) {
			return fmt.Errorf("rule %s: min_severity must be empty, low, medium, high or critical", r.ID)
		}
		if r.MinMagnitude != nil && (*r.MinMagnitude < -3 || *r.MinMagnitude > 10) {
			return fmt.Errorf("rule %s: min_magnitude must be -3 to 10", r.ID)
		}
		if r.PreSeconds < 0 || r.PostSeconds < 0 || r.PreSeconds+r.PostSeconds == 0 || r.PreSeconds+r.PostSeconds > maxRuleWindow {
			return fmt.Errorf("rule %s: pre and post seconds must be 0 or more, together 1 to %d", r.ID, maxRuleWindow)
		}
	}
	return nil
}

// Deletion is one retention action on a stored file, and its record.
type Deletion struct {
	ID        int64      `json:"id"`
	SID       string     `json:"sid"`
	SHA256    string     `json:"sha256"`
	Key       string     `json:"-"`
	Start     time.Time  `json:"start"`
	Size      int64      `json:"size"`
	Class     string     `json:"class"`
	Action    string     `json:"action"` // delete
	State     string     `json:"state"`  // pending, done, cancelled, kept
	DueAt     time.Time  `json:"due_at"`
	DecidedAt time.Time  `json:"decided_at"`
	DoneAt    *time.Time `json:"done_at"`
	By        string     `json:"by"`
	Reason    string     `json:"reason"`
}

// Overlaps reports whether [from, to) meets any of the windows.
func Overlaps(from, to time.Time, windows []wire.TimeSpan) bool {
	for _, w := range windows {
		if from.Before(w.To) && w.From.Before(to) {
			return true
		}
	}
	return false
}
