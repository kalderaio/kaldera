package planner

import (
	"encoding/json"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
)

var (
	taskStatuses  = []string{"todo", "in_progress", "blocked", "done"}
	taskKinds     = []string{"task", "field_survey", "maintenance", "inspection", "installation", "repair", "data_processing", "admin"}
	priorities    = []string{"low", "normal", "high", "urgent"}
	intervalUnits = []string{"day", "week", "month"}
	planKinds     = []string{"gnss", "edm", "gas_sampling", "geology_mapping", "deformation", "gravity", "thermal", "other"}
	teamRoles     = []string{"lead", "surveyor", "technician", "driver", "safety", "analyst"}
	riskStatuses  = []string{"open", "mitigated", "closed"}
	absenceKinds  = []string{"leave", "field", "training", "sick"}
)

// planFlow is which actions each plan status allows; planTarget is where each action leads.
var (
	planFlow = map[string][]string{
		"draft":       {"submit", "cancel"},
		"proposed":    {"approve", "reject", "cancel"},
		"approved":    {"start", "cancel"},
		"in_progress": {"complete", "cancel"},
		"done":        {},
		"cancelled":   {"reopen"},
	}
	planTarget = map[string]string{"submit": "proposed", "approve": "approved", "reject": "draft", "start": "in_progress",
		"complete": "done", "cancel": "cancelled", "reopen": "draft"}
	planActions = []string{"submit", "approve", "reject", "start", "complete", "cancel", "reopen"}
)

// dueSoonDays is how close next_due must be for a schedule to be due soon.
const dueSoonDays = 14

type Recurrence struct {
	Every int    `json:"every"`
	Unit  string `json:"unit"`
}

type ChecklistItem struct {
	ID   string `json:"id"`
	Text string `json:"text"`
	Done bool   `json:"done"`
}

type Link struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	URL   string `json:"url"`
}

type Comment struct {
	ID       string    `json:"id"`
	By       string    `json:"by"`
	At       time.Time `json:"at"`
	Body     string    `json:"body"`
	Mentions []string  `json:"mentions"`
}

type Activity struct {
	ID   string    `json:"id"`
	At   time.Time `json:"at"`
	By   string    `json:"by"`
	Kind string    `json:"kind"`
	From string    `json:"from"`
	To   string    `json:"to"`
}

type TimeEntry struct {
	ID    string    `json:"id"`
	By    string    `json:"by"`
	At    time.Time `json:"at"`
	Day   string    `json:"day"`
	Hours float64   `json:"hours"`
	Note  string    `json:"note"`
}

type Task struct {
	ID            string          `json:"id"`
	Title         string          `json:"title"`
	Description   string          `json:"description"`
	Kind          string          `json:"kind"`
	Status        string          `json:"status"`
	Priority      string          `json:"priority"`
	Assignees     []string        `json:"assignees"`
	Watchers      []string        `json:"watchers"`
	Start         *string         `json:"start"`
	Due           *string         `json:"due"`
	Stations      []string        `json:"stations"`
	Sites         []string        `json:"sites"`
	Assets        []string        `json:"assets"`
	PlanID        string          `json:"plan_id"`
	ScheduleID    string          `json:"schedule_id"`
	ParentID      string          `json:"parent_id"`
	DependsOn     []string        `json:"depends_on"`
	Milestone     bool            `json:"milestone"`
	EstimateHours float64         `json:"estimate_hours"`
	LoggedHours   float64         `json:"logged_hours"`
	TimeEntries   []TimeEntry     `json:"time_entries"`
	Checklist     []ChecklistItem `json:"checklist"`
	Links         []Link          `json:"links"`
	Comments      []Comment       `json:"comments"`
	Activity      []Activity      `json:"activity"`
	Recurrence    *Recurrence     `json:"recurrence"`
	BlockedReason string          `json:"blocked_reason"`
	CreatedAt     time.Time       `json:"created_at"`
	CreatedBy     string          `json:"created_by"`
	UpdatedAt     time.Time       `json:"updated_at"`
	CompletedAt   *string         `json:"completed_at"`
}

type TeamMember struct {
	Email string `json:"email"`
	Role  string `json:"role"`
}

type Equipment struct {
	ID       string `json:"id"`
	Item     string `json:"item"`
	Quantity int    `json:"quantity"`
	Packed   bool   `json:"packed"`
}

type Risk struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	Likelihood int    `json:"likelihood"`
	Impact     int    `json:"impact"`
	Mitigation string `json:"mitigation"`
	Owner      string `json:"owner"`
	Status     string `json:"status"`
}

type Review struct {
	ID      string    `json:"id"`
	At      time.Time `json:"at"`
	By      string    `json:"by"`
	Action  string    `json:"action"`
	From    string    `json:"from"`
	To      string    `json:"to"`
	Comment string    `json:"comment"`
}

type PlanProgress struct {
	Tasks         int     `json:"tasks"`
	Done          int     `json:"done"`
	Overdue       int     `json:"overdue"`
	EstimateHours float64 `json:"estimate_hours"`
	LoggedHours   float64 `json:"logged_hours"`
}

type Plan struct {
	ID            string        `json:"id"`
	Title         string        `json:"title"`
	Kind          string        `json:"kind"`
	Status        string        `json:"status"`
	Objectives    string        `json:"objectives"`
	Start         string        `json:"start"`
	End           string        `json:"end"`
	BaselineStart *string       `json:"baseline_start"`
	BaselineEnd   *string       `json:"baseline_end"`
	Team          []TeamMember  `json:"team"`
	Stations      []string      `json:"stations"`
	Equipment     []Equipment   `json:"equipment"`
	Logistics     string        `json:"logistics"`
	Risks         []Risk        `json:"risks"`
	Reviews       []Review      `json:"reviews"`
	ApprovedBy    string        `json:"approved_by"`
	ApprovedAt    *string       `json:"approved_at"`
	TemplateID    string        `json:"template_id"`
	Progress      *PlanProgress `json:"progress,omitempty"`
	CreatedAt     time.Time     `json:"created_at"`
	CreatedBy     string        `json:"created_by"`
	UpdatedAt     time.Time     `json:"updated_at"`
}

type TemplateTask struct {
	Key           string   `json:"key"`
	Title         string   `json:"title"`
	Kind          string   `json:"kind"`
	OffsetDays    int      `json:"offset_days"`
	DurationDays  int      `json:"duration_days"`
	EstimateHours float64  `json:"estimate_hours"`
	Milestone     bool     `json:"milestone"`
	DependsOn     []string `json:"depends_on"`
}

type Template struct {
	ID           string         `json:"id"`
	Title        string         `json:"title"`
	Kind         string         `json:"kind"`
	Description  string         `json:"description"`
	DurationDays int            `json:"duration_days"`
	Tasks        []TemplateTask `json:"tasks"`
	Equipment    []string       `json:"equipment"`
	Risks        []string       `json:"risks"`
}

type VisitResult struct {
	Text string `json:"text"`
	OK   bool   `json:"ok"`
}

type MaintenanceLog struct {
	ID      string        `json:"id"`
	Day     string        `json:"day"`
	By      string        `json:"by"`
	At      time.Time     `json:"at"`
	Notes   string        `json:"notes"`
	Due     *string       `json:"due"`
	OnTime  bool          `json:"on_time"`
	Results []VisitResult `json:"results"`
	TaskID  string        `json:"task_id"`
	// Registry is what became of the visit's entry in the registry's maintenance record: recorded, skipped (the
	// schedule names no registry place, or the caller chose not to), forbidden or unavailable.
	Registry        string `json:"registry_status"`
	RegistryEventID string `json:"registry_event_id"`
}

type Schedule struct {
	ID              string           `json:"id"`
	Station         string           `json:"station"`
	SiteID          string           `json:"site_id"`
	AssetID         string           `json:"asset_id"`
	Title           string           `json:"title"`
	Description     string           `json:"description"`
	Every           int              `json:"every"`
	Unit            string           `json:"unit"`
	Checklist       []string         `json:"checklist"`
	DefaultAssignee string           `json:"default_assignee"`
	EstimateHours   float64          `json:"estimate_hours"`
	AutoOpenDays    int              `json:"auto_open_days"`
	WorkType        string           `json:"work_type"`
	LastDone        *string          `json:"last_done"`
	NextDue         *string          `json:"next_due"`
	State           string           `json:"state,omitempty"`
	OpenTaskID      string           `json:"open_task_id"`
	Log             []MaintenanceLog `json:"log"`
	CreatedAt       time.Time        `json:"created_at"`
	UpdatedAt       time.Time        `json:"updated_at"`
}

type Absence struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	From string `json:"from"`
	To   string `json:"to"`
	Note string `json:"note"`
}

type Person struct {
	Email         string    `json:"email"`
	DisplayName   string    `json:"display_name"`
	Team          string    `json:"team"`
	Title         string    `json:"title"`
	CapacityHours float64   `json:"capacity_hours"`
	Absences      []Absence `json:"absences"`
}

type View struct {
	ID        string    `json:"id"`
	Owner     string    `json:"owner"`
	Title     string    `json:"title"`
	Query     string    `json:"query"`
	Shared    bool      `json:"shared"`
	CreatedAt time.Time `json:"created_at"`
}

type Notification struct {
	ID     string    `json:"id"`
	To     string    `json:"-"`
	At     time.Time `json:"at"`
	Kind   string    `json:"kind"`
	By     string    `json:"by"`
	TaskID string    `json:"task_id"`
	PlanID string    `json:"plan_id"`
	DocID  string    `json:"doc_id"`
	Title  string    `json:"title"`
	Read   bool      `json:"read"`
}

type DocRevision struct {
	Version int       `json:"version"`
	At      time.Time `json:"at"`
	By      string    `json:"by"`
	Title   string    `json:"title"`
	Body    string    `json:"body"`
}

// Doc is a page of a plan: a briefing, a trip report, a method statement. The body is Markdown.
type Doc struct {
	ID        string        `json:"id"`
	PlanID    string        `json:"plan_id"`
	Title     string        `json:"title"`
	Body      string        `json:"body"`
	Version   int           `json:"version"`
	Pinned    bool          `json:"pinned"`
	Revisions []DocRevision `json:"revisions"`
	CreatedAt time.Time     `json:"created_at"`
	CreatedBy string        `json:"created_by"`
	UpdatedAt time.Time     `json:"updated_at"`
	UpdatedBy string        `json:"updated_by"`
}

// TaskTemplate is a task to start from: its kind, priority, description, checklist, estimate and repetition.
type TaskTemplate struct {
	ID            string      `json:"id"`
	Title         string      `json:"title"`
	Kind          string      `json:"kind"`
	Priority      string      `json:"priority"`
	Description   string      `json:"description"`
	Checklist     []string    `json:"checklist"`
	EstimateHours float64     `json:"estimate_hours"`
	Recurrence    *Recurrence `json:"recurrence"`
	CreatedAt     time.Time   `json:"created_at"`
	CreatedBy     string      `json:"created_by"`
}

// FeedEntry is one change in the activity feed: who did what to which task, plan, schedule or page.
type FeedEntry struct {
	ID         string    `json:"id"`
	At         time.Time `json:"at"`
	By         string    `json:"by"`
	Kind       string    `json:"kind"`
	ObjectType string    `json:"object_type"`
	ObjectID   string    `json:"object_id"`
	PlanID     string    `json:"plan_id"`
	Title      string    `json:"title"`
	From       string    `json:"from"`
	To         string    `json:"to"`
}

func nameOf(typ string, ids ...string) string {
	n, _ := resname.Build(typ, ids...)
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

func (t Task) MarshalJSON() ([]byte, error) {
	type plain Task
	return named(nameOf("planner_task", t.ID), plain(t))
}

func (p Plan) MarshalJSON() ([]byte, error) {
	type plain Plan
	return named(nameOf("survey_plan", p.ID), plain(p))
}

func (s Schedule) MarshalJSON() ([]byte, error) {
	type plain Schedule
	return named(nameOf("maintenance_schedule", s.ID), plain(s))
}

func (p Person) MarshalJSON() ([]byte, error) {
	type plain Person
	return named(nameOf("planner_person", p.Email), plain(p))
}

func (t Template) MarshalJSON() ([]byte, error) {
	type plain Template
	return named(nameOf("plan_template", t.ID), plain(t))
}

func (v View) MarshalJSON() ([]byte, error) {
	type plain View
	return named(nameOf("planner_view", v.ID), plain(v))
}

func (n Notification) MarshalJSON() ([]byte, error) {
	type plain Notification
	return named(nameOf("planner_notification", n.ID), plain(n))
}

func (d Doc) MarshalJSON() ([]byte, error) {
	type plain Doc
	return named(nameOf("plan_doc", d.PlanID, d.ID), plain(d))
}

func (t TaskTemplate) MarshalJSON() ([]byte, error) {
	type plain TaskTemplate
	return named(nameOf("task_template", t.ID), plain(t))
}
