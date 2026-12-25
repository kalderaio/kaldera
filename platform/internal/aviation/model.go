package aviation

import (
	"encoding/json"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
)

// Notice is a VONA from draft to sent. Once sent it is never written again: corrections are new notices that point
// at it, and its history, deliveries and corrections live in their own records.
type Notice struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Fields
	Number         *string    `json:"number"`
	IssuedAt       *time.Time `json:"issued_at"`
	PreviousCode   *string    `json:"previous_code"`
	Text           *string    `json:"text"`
	Subject        *string    `json:"subject"`
	Corrects       *string    `json:"corrects"`
	ObservationIDs []string   `json:"observation_ids"`
	CreatedAt      time.Time  `json:"created_at"`
	CreatedBy      string     `json:"created_by"`
	UpdatedAt      time.Time  `json:"updated_at"`
	SubmittedBy    string     `json:"submitted_by"`
	ApprovedBy     string     `json:"approved_by"`
	SentAt         *time.Time `json:"sent_at"`
	SentBy         string     `json:"sent_by"`
	ReturnComment  string     `json:"return_comment"`
}

// noticeOut is a notice as served, with what is kept beside it: who corrected it, its delivery and its history.
type noticeOut struct {
	Name string `json:"name"`
	*Notice
	CorrectedBy *string         `json:"corrected_by"`
	BroadcastID *string         `json:"broadcast_id"`
	Delivery    *DeliveryTotals `json:"delivery"`
	History     []HistoryEntry  `json:"history"`
}

// HistoryEntry is one step in a notice's audit trail; the trail is append-only and outlives a deleted draft.
type HistoryEntry struct {
	ID       string    `json:"-"`
	NoticeID string    `json:"-"`
	At       time.Time `json:"at"`
	By       string    `json:"by"`
	Action   string    `json:"action"`
	Comment  string    `json:"comment"`
}

// historyDoc is how an entry is stored: with its ids, which are not served.
type historyDoc struct {
	ID       string    `json:"id"`
	NoticeID string    `json:"notice_id"`
	At       time.Time `json:"at"`
	By       string    `json:"by"`
	Action   string    `json:"action"`
	Comment  string    `json:"comment"`
	// Seq orders entries written at the same instant.
	Seq int64 `json:"seq"`
}

type DeliveryTotals struct {
	Total     int `json:"total"`
	Delivered int `json:"delivered"`
	Pending   int `json:"pending"`
	Failed    int `json:"failed"`
}

// Delivery is a notice's hand-over to one recipient. Its state changes as the channel reports; the notice does not.
type Delivery struct {
	NoticeID      string          `json:"notice_id"`
	RecipientID   string          `json:"recipient_id"`
	RecipientName string          `json:"recipient_name"`
	Kind          string          `json:"kind"`
	Channel       string          `json:"channel"`
	Address       string          `json:"address"`
	ContactID     *string         `json:"contact_id"`
	BroadcastID   *string         `json:"broadcast_id"`
	Status        string          `json:"status"`
	Reason        string          `json:"reason"`
	Retryable     bool            `json:"retryable"`
	UpdatedAt     *time.Time      `json:"updated_at"`
	Events        []DeliveryEvent `json:"events"`
}

type DeliveryEvent struct {
	At     time.Time `json:"at"`
	Status string    `json:"status"`
	Detail string    `json:"detail"`
}

type Frame struct {
	SID     string `json:"sid"`
	SHA256  string `json:"sha256"`
	Start   string `json:"start"`
	Station string `json:"station"`
}

// Observation is an ash or plume sighting: when, how high, which way, and how it was seen.
type Observation struct {
	ID          string    `json:"id"`
	Volcano     string    `json:"volcano"`
	ObservedAt  time.Time `json:"observed_at"`
	HeightM     *float64  `json:"height_m"`
	HeightRef   string    `json:"height_ref"`
	TopObscured bool      `json:"top_obscured"`
	Direction   string    `json:"direction"`
	Source      string    `json:"source"`
	Colour      string    `json:"colour"`
	Notes       string    `json:"notes"`
	Frames      []Frame   `json:"frames"`
	CreatedBy   string    `json:"created_by"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// Recipient is an addressee of every notice: an email (sent through Broadcast) or an AFTN address.
type Recipient struct {
	ID                 string  `json:"id"`
	DisplayName        string  `json:"display_name"`
	Kind               string  `json:"kind"`
	Channel            string  `json:"channel"`
	Address            string  `json:"address"`
	BroadcastContactID *string `json:"broadcast_contact_id"`
	Active             bool    `json:"active"`
	Notes              string  `json:"notes"`
}

type CarryOver struct {
	Volcano    string `json:"volcano"`
	Year       int    `json:"year"`
	LastNumber int    `json:"last_number"`
}

type Reissue struct {
	YellowDays    *int `json:"yellow_days"`
	OrangeDays    *int `json:"orange_days"`
	RedHours      *int `json:"red_hours"`
	EruptionHours *int `json:"eruption_hours"`
	HonourNextBy  bool `json:"honour_next_by"`
}

type AFTN struct {
	Enabled    bool   `json:"enabled"`
	Originator string `json:"originator"`
	Priority   string `json:"priority"`
}

type Settings struct {
	SVO       string `json:"svo"`
	Contacts  string `json:"contacts"`
	CloudUnit string `json:"cloud_unit"`
	ElevUnit  string `json:"elev_unit"`
	Numbering struct {
		CarryOver []CarryOver `json:"carry_over"`
	} `json:"numbering"`
	Reissue           Reissue    `json:"reissue"`
	TwoPersonRule     bool       `json:"two_person_rule"`
	BroadcastPriority string     `json:"broadcast_priority"`
	AFTN              AFTN       `json:"aftn"`
	EruptionTypes     []string   `json:"eruption_types"`
	UpdatedAt         *time.Time `json:"updated_at"`
	UpdatedBy         string     `json:"updated_by"`
}

func intp(v int) *int { return &v }

// defaultSettings: the ICAO minimum re-issue frequency, the two-person rule on, and nothing about any observatory.
func defaultSettings() *Settings {
	s := &Settings{CloudUnit: "M", ElevUnit: "M", TwoPersonRule: true, BroadcastPriority: "warning", EruptionTypes: []string{},
		Reissue: Reissue{YellowDays: intp(14), OrangeDays: intp(7), RedHours: intp(24), HonourNextBy: true}, AFTN: AFTN{Priority: "FF"}}
	s.Numbering.CarryOver = []CarryOver{}
	return s
}

// VolcanoState is a volcano's aviation colour code as its sent notices set it.
type VolcanoState struct {
	Volcano      string          `json:"volcano"`
	ColourCode   string          `json:"colour_code"`
	PreviousCode *string         `json:"previous_code"`
	Since        *time.Time      `json:"since"`
	LastNotice   *LastNotice     `json:"last_notice"`
	Open         *OpenNotice     `json:"open"`
	Due          Due             `json:"due"`
	History      []CodeTimeEntry `json:"history"`
}

type LastNotice struct {
	ID           string    `json:"id"`
	Number       string    `json:"number"`
	SentAt       time.Time `json:"sent_at"`
	CurrentCode  string    `json:"current_code"`
	Activity     string    `json:"activity"`
	CloudHeightM *float64  `json:"cloud_height_m"`
	CloudRef     string    `json:"cloud_ref"`
	Movement     string    `json:"movement"`
}

type OpenNotice struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

type CodeTimeEntry struct {
	Code     string    `json:"code"`
	Since    time.Time `json:"since"`
	NoticeID string    `json:"notice_id"`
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

type observationOut Observation

func (o observationOut) MarshalJSON() ([]byte, error) {
	type plain Observation
	return named(nameOf("plume_observation", o.ID), plain(o))
}

type recipientOut Recipient

func (r recipientOut) MarshalJSON() ([]byte, error) {
	type plain Recipient
	return named(nameOf("aviation_recipient", r.ID), plain(r))
}
