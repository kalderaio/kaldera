package broadcast

import (
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
)

// Stored documents. Fields the contract does not show are kept under "x" (or named like it) and hidden by the
// output types, whose own fields of the same JSON name win over the stored ones.

var (
	channelKinds   = []string{"whatsapp", "email", "sms", "telegram"}
	languages      = []string{"id", "en"}
	priorities     = []string{"routine", "advisory", "warning", "emergency"}
	orgTypes       = []string{"disaster_management", "local_government", "village", "school", "police", "health", "media", "observatory", "community", "other"}
	groupColours   = []string{"slate", "red", "orange", "amber", "green", "teal", "blue", "violet", "pink"}
	purposes       = []string{"activity_level", "ashfall", "road_closure", "evacuation", "drill", "meeting", "general"}
	consentSources = []string{"form", "import", "verbal", "written", "web_form", "keyword_stop", "keyword_start", "manual"}
	timezones      = []string{"Asia/Jakarta", "Asia/Makassar", "Asia/Jayapura", "UTC"}
	suppressionWhy = []string{"hard_bounce", "complaint", "invalid_number", "manual"}
	phoneLabels    = []string{"mobile", "work", "home", "other"}
	emailLabels    = []string{"work", "personal", "other"}
)

type Consent struct {
	Status string    `json:"status"`
	At     time.Time `json:"at"`
	Source string    `json:"source"`
}

type Phone struct {
	Label  string `json:"label"`
	Number string `json:"number"`
}

type Email struct {
	Label   string `json:"label"`
	Address string `json:"address"`
}

type Contact struct {
	ID             string             `json:"id"`
	DisplayName    string             `json:"display_name"`
	OrganisationID string             `json:"organisation_id"`
	Role           string             `json:"role"`
	Region         string             `json:"region"`
	Language       string             `json:"language"`
	Phones         []Phone            `json:"phones"`
	Emails         []Email            `json:"emails"`
	WhatsApp       string             `json:"whatsapp"`
	Telegram       string             `json:"telegram"`
	Notes          string             `json:"notes"`
	Groups         []string           `json:"groups"`
	Consent        map[string]Consent `json:"consent"`
	CreatedAt      time.Time          `json:"created_at"`
	UpdatedAt      time.Time          `json:"updated_at"`
	UpdatedBy      string             `json:"updated_by"`
}

type Organisation struct {
	ID          string    `json:"id"`
	DisplayName string    `json:"display_name"`
	Type        string    `json:"type"`
	Region      string    `json:"region"`
	Phone       string    `json:"phone"`
	Email       string    `json:"email"`
	Website     string    `json:"website"`
	Notes       string    `json:"notes"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type Rules struct {
	Regions       []string `json:"regions"`
	OrgTypes      []string `json:"org_types"`
	Organisations []string `json:"organisations"`
	Languages     []string `json:"languages"`
	Groups        []string `json:"groups"`
	HasChannel    []string `json:"has_channel"`
}

func (r *Rules) empty() bool {
	return r == nil || len(r.Regions)+len(r.OrgTypes)+len(r.Organisations)+len(r.Languages)+len(r.Groups)+len(r.HasChannel) == 0
}

type Group struct {
	ID          string    `json:"id"`
	DisplayName string    `json:"display_name"`
	Description string    `json:"description"`
	Colour      string    `json:"colour"`
	Kind        string    `json:"kind"`
	Rules       *Rules    `json:"rules"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type Suppression struct {
	ID        string    `json:"id"`
	Channel   string    `json:"channel"`
	Address   string    `json:"address"`
	Reason    string    `json:"reason"`
	Note      string    `json:"note"`
	CreatedAt time.Time `json:"created_at"`
	CreatedBy string    `json:"created_by"`
}

type History struct {
	ID             string    `json:"id"`
	ContactID      string    `json:"contact_id"`
	At             time.Time `json:"at"`
	Kind           string    `json:"kind"`
	Actor          string    `json:"actor"`
	Fields         []string  `json:"fields"`
	Channel        *string   `json:"channel"`
	Status         string    `json:"status"`
	Source         string    `json:"source"`
	BroadcastID    string    `json:"broadcast_id"`
	BroadcastTitle string    `json:"broadcast_title"`
	Text           string    `json:"text"`
}

type Variant struct {
	Language       string `json:"language"`
	EmailSubject   string `json:"email_subject"`
	EmailBody      string `json:"email_body"`
	WhatsAppBody   string `json:"whatsapp_body"`
	SMSBody        string `json:"sms_body"`
	TelegramBody   string `json:"telegram_body"`
	WhatsAppStatus string `json:"whatsapp_approval"`
	WhatsAppReason string `json:"whatsapp_reason"`
	// When it was submitted to WhatsApp, while pending.
	WASubmittedAt *time.Time `json:"wa_submitted_at,omitempty"`
	// WARef is WhatsApp's id of the submitted template.
	WARef string `json:"wa_ref,omitempty"`
}

type Review struct {
	By       string    `json:"by"`
	At       time.Time `json:"at"`
	Comment  string    `json:"comment"`
	Decision string    `json:"decision"`
}

type VersionNote struct {
	Version int       `json:"version"`
	At      time.Time `json:"at"`
	By      string    `json:"by"`
	Note    string    `json:"note"`
}

type Template struct {
	ID          string        `json:"id"`
	DisplayName string        `json:"display_name"`
	Purpose     string        `json:"purpose"`
	Priority    string        `json:"priority"`
	Status      string        `json:"status"`
	Version     int           `json:"version"`
	Variants    []Variant     `json:"variants"`
	Review      *Review       `json:"review"`
	Versions    []VersionNote `json:"versions"`
	UpdatedAt   time.Time     `json:"updated_at"`
	UpdatedBy   string        `json:"updated_by"`
}

type LastTest struct {
	At     time.Time `json:"at"`
	To     string    `json:"to"`
	OK     bool      `json:"ok"`
	Detail string    `json:"detail"`
}

type Channel struct {
	ID             string            `json:"id"`
	Status         string            `json:"status"`
	StatusDetail   string            `json:"status_detail"`
	Config         map[string]string `json:"config"`
	DailyQuota     int               `json:"daily_quota"`
	RatePerMinute  int               `json:"rate_per_minute"`
	CostPerMessage float64           `json:"cost_per_message"`
	Currency       string            `json:"currency"`
	RequiresOptIn  bool              `json:"requires_opt_in"`
	LastTest       *LastTest         `json:"last_test"`
	UpdatedAt      time.Time         `json:"updated_at"`
	X              channelState      `json:"x"`
}

type channelState struct {
	// Secrets by name: sealed with the service's key, or a reference to where the value is kept.
	Secrets map[string]storedSecret `json:"secrets"`
	// Pace is when the channel may send its next message, at its rate.
	Pace time.Time `json:"pace"`
	// Used is how many messages (SMS segments) left on UsedDay, the local calendar day.
	UsedDay string `json:"used_day"`
	Used    int    `json:"used"`
}

type QuietHours struct {
	Enabled  bool   `json:"enabled"`
	Start    string `json:"start"`
	End      string `json:"end"`
	Timezone string `json:"timezone"`
}

type Settings struct {
	QuietHours         QuietHours `json:"quiet_hours"`
	ApprovalPriorities []string   `json:"approval_priorities"`
	DefaultTimezone    string     `json:"default_timezone"`
	RetentionDays      int        `json:"retention_days"`
	StopKeywords       []string   `json:"stop_keywords"`
	AckKeywords        []string   `json:"ack_keywords"`
}

func defaultSettings() *Settings {
	return &Settings{
		QuietHours:         QuietHours{Enabled: true, Start: "21:00", End: "06:00", Timezone: "Asia/Jakarta"},
		ApprovalPriorities: []string{"advisory", "warning", "emergency"},
		DefaultTimezone:    "Asia/Jakarta",
		RetentionDays:      365,
		StopKeywords:       []string{"STOP", "BERHENTI", "UNSUBSCRIBE"},
		AckKeywords:        []string{"1", "OK", "YA", "DITERIMA", "RECEIVED"},
	}
}

type Cap struct {
	Event       string     `json:"event"`
	Severity    string     `json:"severity"`
	Urgency     string     `json:"urgency"`
	Certainty   string     `json:"certainty"`
	Area        string     `json:"area"`
	Expires     *time.Time `json:"expires"`
	Instruction string     `json:"instruction"`
}

type Audience struct {
	Groups        []string `json:"groups"`
	Organisations []string `json:"organisations"`
	Contacts      []string `json:"contacts"`
	Exclude       []string `json:"exclude"`
}

type Exclusion struct {
	ContactID   string `json:"contact_id"`
	DisplayName string `json:"display_name"`
	Channel     string `json:"channel"`
	Reason      string `json:"reason"`
}

type Broadcast struct {
	ID              string            `json:"id"`
	Title           string            `json:"title"`
	Priority        string            `json:"priority"`
	Cap             *Cap              `json:"cap"`
	Audience        Audience          `json:"audience"`
	Channels        []string          `json:"channels"`
	FallbackSMS     bool              `json:"fallback_sms"`
	TemplateID      *string           `json:"template_id"`
	TemplateVersion *int              `json:"template_version"`
	LanguageMode    string            `json:"language_mode"`
	Content         []Variant         `json:"content"`
	Variables       map[string]string `json:"variables"`
	RequestAck      bool              `json:"request_ack"`
	ScheduledAt     *time.Time        `json:"scheduled_at"`
	Timezone        string            `json:"timezone"`
	CreatedAt       time.Time         `json:"created_at"`
	CreatedBy       string            `json:"created_by"`
	UpdatedAt       time.Time         `json:"updated_at"`
	SubmittedAt     *time.Time        `json:"submitted_at"`
	SubmittedBy     string            `json:"submitted_by"`
	Review          *Review           `json:"review"`
	SentAt          *time.Time        `json:"sent_at"`
	SentBy          string            `json:"sent_by"`
	CancelledAt     *time.Time        `json:"cancelled_at"`
	CancelledBy     string            `json:"cancelled_by"`
	Phase           string            `json:"phase"`
	// Page marks an internal page (POST /v1/pages): sent at once to named staff, without approval or quiet hours.
	Page *Page          `json:"page,omitempty"`
	X    broadcastState `json:"x"`
}

type Page struct {
	// Ref is the sender's reference, such as the alarm the page is about.
	Ref       string   `json:"ref"`
	Unmatched []string `json:"unmatched"`
}

// broadcastState is the delivery bookkeeping, kept up to date as recipients change so listing broadcasts reads no
// recipient.
type broadcastState struct {
	// Start is when sending begins: the requested time, or the end of the quiet hours it fell in.
	Start *time.Time `json:"start"`
	// Requested is the time asked for (the schedule, or when sent), to tell whether quiet hours moved it.
	Requested *time.Time `json:"requested"`
	// Counts holds, per channel, how many recipients are in each status now.
	Counts    map[string]map[string]int `json:"counts"`
	Excluded  []Exclusion               `json:"excluded"`
	Unsettled int                       `json:"unsettled"`
	Acked     int                       `json:"acked"`
	Replies   int                       `json:"replies"`
}

type Event struct {
	At     time.Time `json:"at"`
	Status string    `json:"status"`
	Detail string    `json:"detail"`
}

type Recipient struct {
	ID               string         `json:"id"`
	BroadcastID      string         `json:"broadcast_id"`
	ContactID        string         `json:"contact_id"`
	DisplayName      string         `json:"display_name"`
	OrganisationName string         `json:"organisation_name"`
	Channel          string         `json:"channel"`
	Address          string         `json:"address"`
	Language         string         `json:"language"`
	Status           string         `json:"status"`
	Reason           string         `json:"reason"`
	Retryable        bool           `json:"retryable"`
	Attempt          int            `json:"attempt"`
	FallbackOf       *string        `json:"fallback_of"`
	AcknowledgedAt   *time.Time     `json:"acknowledged_at"`
	UpdatedAt        *time.Time     `json:"updated_at"`
	Events           []Event        `json:"events"`
	CreatedAt        time.Time      `json:"created_at"`
	X                recipientState `json:"x"`
}

// Dispatcher states: wait (queued until Due), claimed (being sent; Due is when the claim lapses), open (sent, with
// provider events still to come at Due), done.
const (
	stWait    = "wait"
	stClaimed = "claimed"
	stOpen    = "open"
	stDone    = "done"
)

type recipientState struct {
	State string    `json:"state"`
	Due   time.Time `json:"due"`
	// Ref is the provider's message id, which receipts name.
	Ref     string    `json:"ref"`
	SentAt  time.Time `json:"sent_at"`
	Settled bool      `json:"settled"`
	// Values fill the contact's {{variables}}, as they were when the broadcast was sent.
	Values map[string]string `json:"values"`
	// SMS fallback for a WhatsApp or Telegram message: where to send it, or why it cannot be.
	FallbackAddress string `json:"fallback_address"`
	AckExpected     bool   `json:"ack_expected"`
	Segments        int    `json:"segments"`
	// Sim holds the simulated provider's events still to come.
	Sim []simEvent `json:"sim"`
}

type simEvent struct {
	At     time.Time `json:"at"`
	Kind   string    `json:"kind"` // delivered, read, failed, reply
	Detail string    `json:"detail"`
}

type Reply struct {
	ID          string     `json:"id"`
	BroadcastID string     `json:"broadcast_id"`
	ContactID   string     `json:"contact_id"`
	Channel     string     `json:"channel"`
	Text        string     `json:"text"`
	Kind        string     `json:"kind"`
	ReceivedAt  time.Time  `json:"received_at"`
	Handled     bool       `json:"handled"`
	HandledBy   string     `json:"handled_by"`
	HandledAt   *time.Time `json:"handled_at"`
}

type Daily struct {
	Day    string `json:"day"`
	Sent   int    `json:"sent"`
	Failed int    `json:"failed"`
}

func nameOf(typ string, ids ...string) string {
	n, _ := resname.Build(typ, ids...)
	return n
}

func strPtr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func timePtr(t time.Time) *time.Time { return &t }

func nonNil[T any](s []T) []T {
	if s == nil {
		return []T{}
	}
	return s
}
