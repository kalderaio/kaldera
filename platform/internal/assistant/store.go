package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"sync"
	"time"
)

var (
	ErrNotFound = errors.New("not found")
	// ErrBusy: the person already has a turn running.
	ErrBusy = errors.New("a turn is already running")
)

type Conversation struct {
	ID        string
	Owner     string
	Title     string
	App       string
	CreatedAt time.Time
	UpdatedAt time.Time
}

// TurnRow is a stored turn. Blocks and citations are JSON arrays.
type TurnRow struct {
	ID             string
	Conversation   string
	Owner          string
	Question       string
	Context        json.RawMessage
	Blocks         json.RawMessage
	Citations      json.RawMessage
	Tools          []toolRecord
	Status         string
	Stop           string
	Provider       string
	Model          string
	Feedback       string
	FeedbackReason string
	FeedbackNote   string
	CreatedAt      time.Time
	FinishedAt     *time.Time
}

type DraftRow struct {
	ID           string
	Conversation string
	Turn         string
	Owner        string
	Kind         string
	Op           string
	Title        string
	Target       string
	Fields       json.RawMessage
	SavedAs      string
	SavedAt      *time.Time
	CreatedAt    time.Time
}

// UsageRow is one turn's accounting, or a sum of them. It never holds content.
type UsageRow struct {
	Day       time.Time
	Person    string
	Provider  string
	Model     string
	Turn      string
	Turns     int
	ToolCalls int
	Usage
	Cost float64
}

// Swept counts what a retention pass removed.
type Swept struct {
	Conversations int64
	Usage         int64
	Stale         int64
}

// Store keeps conversations, turns, tool results, drafts and usage.
type Store interface {
	CreateConversation(ctx context.Context, c Conversation) error
	// ListConversations is the owner's, newest first, updated before before (zero: any), whose title or a question
	// holds q.
	ListConversations(ctx context.Context, owner, q string, before time.Time, limit int) ([]Conversation, error)
	Conversation(ctx context.Context, id string) (Conversation, error)
	RenameConversation(ctx context.Context, id, title string, at time.Time) error
	DeleteConversation(ctx context.Context, id string) error
	Turns(ctx context.Context, conversation string) ([]TurnRow, error)
	Turn(ctx context.Context, id string) (TurnRow, error)
	// ToolResults are a turn's stored calls with their results, for its blocks.
	ToolResults(ctx context.Context, turn string) ([]toolRecord, error)
	// StartTurn stores a running turn, unless the owner has one running that started after since (ErrBusy).
	StartTurn(ctx context.Context, t TurnRow, since time.Time) error
	// FinishTurn stores the turn's end, its tool calls with their results, and its usage row.
	FinishTurn(ctx context.Context, t TurnRow, u UsageRow) error
	// AddUsage stores a usage row of work beside a turn, such as its conversation's title.
	AddUsage(ctx context.Context, u UsageRow) error
	RequestCancel(ctx context.Context, turn string) error
	CancelRequested(ctx context.Context, turn string) (bool, error)
	RunningTurn(ctx context.Context, owner string, since time.Time) (string, error)
	RateTurn(ctx context.Context, turn, rating, reason, note string) error
	Draft(ctx context.Context, id string) (DraftRow, error)
	PutDraft(ctx context.Context, d DraftRow) error
	// ClaimDraft holds an unsaved draft for one save until until; false when it is saved or another save holds it.
	ClaimDraft(ctx context.Context, id string, now, until time.Time) (bool, error)
	// SavedDraft records what a claimed draft became; savedAs "" releases the claim.
	SavedDraft(ctx context.Context, id, savedAs string, at time.Time) error
	// Spent is a person's usage and cost on day (UTC); person "" is the whole site's.
	Spent(ctx context.Context, person string, day time.Time) (Usage, float64, error)
	// Usage sums usage rows of days from..to (inclusive) by day, person or model.
	Usage(ctx context.Context, from, to time.Time, by string) ([]UsageRow, error)
	// Sweep deletes what retention lets go and marks turns still running from before staleBefore as failed.
	Sweep(ctx context.Context, now time.Time, r Retention, staleBefore time.Time) (Swept, error)
	// Exclusive runs fn only if no other replica runs the same name now.
	Exclusive(ctx context.Context, name string, fn func(context.Context) error) (bool, error)
	Ping(ctx context.Context) error
}

func day(t time.Time) time.Time {
	y, m, d := t.UTC().Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

// Memory is a Store for one process: development without a database, and tests.
type Memory struct {
	mu            sync.Mutex
	conversations map[string]*Conversation
	turns         map[string]*TurnRow
	cancels       map[string]bool
	drafts        map[string]*DraftRow
	claims        map[string]time.Time
	usage         []UsageRow
	exclusive     map[string]bool
}

func NewMemory() *Memory {
	return &Memory{conversations: map[string]*Conversation{}, turns: map[string]*TurnRow{}, cancels: map[string]bool{},
		drafts: map[string]*DraftRow{}, claims: map[string]time.Time{}, exclusive: map[string]bool{}}
}

func (m *Memory) Ping(context.Context) error { return nil }

func (m *Memory) CreateConversation(_ context.Context, c Conversation) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.conversations[c.ID] = &c
	return nil
}

func (m *Memory) ListConversations(_ context.Context, owner, q string, before time.Time, limit int) ([]Conversation, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	q = strings.ToLower(q)
	out := []Conversation{}
	for _, c := range m.conversations {
		if c.Owner != owner || (!before.IsZero() && !c.UpdatedAt.Before(before)) {
			continue
		}
		if q != "" && !strings.Contains(strings.ToLower(c.Title), q) && !m.asked(c.ID, q) {
			continue
		}
		out = append(out, *c)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].UpdatedAt.Equal(out[j].UpdatedAt) {
			return out[i].UpdatedAt.After(out[j].UpdatedAt)
		}
		return out[i].ID > out[j].ID
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (m *Memory) asked(conversation, q string) bool {
	for _, t := range m.turns {
		if t.Conversation == conversation && strings.Contains(strings.ToLower(t.Question), q) {
			return true
		}
	}
	return false
}

func (m *Memory) Conversation(_ context.Context, id string) (Conversation, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, ok := m.conversations[id]
	if !ok {
		return Conversation{}, ErrNotFound
	}
	return *c, nil
}

func (m *Memory) RenameConversation(_ context.Context, id, title string, at time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, ok := m.conversations[id]
	if !ok {
		return ErrNotFound
	}
	c.Title, c.UpdatedAt = title, at
	return nil
}

func (m *Memory) DeleteConversation(_ context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.conversations[id]; !ok {
		return ErrNotFound
	}
	m.deleteConversation(id)
	return nil
}

func (m *Memory) deleteConversation(id string) {
	delete(m.conversations, id)
	for tid, t := range m.turns {
		if t.Conversation == id {
			delete(m.turns, tid)
			delete(m.cancels, tid)
		}
	}
	for did, d := range m.drafts {
		if d.Conversation == id {
			delete(m.drafts, did)
			delete(m.claims, did)
		}
	}
}

func (m *Memory) Turns(_ context.Context, conversation string) ([]TurnRow, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []TurnRow{}
	for _, t := range m.turns {
		if t.Conversation == conversation {
			out = append(out, *t)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].CreatedAt.Before(out[j].CreatedAt)
		}
		return out[i].ID < out[j].ID
	})
	return out, nil
}

func (m *Memory) ToolResults(_ context.Context, turn string) ([]toolRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.turns[turn]
	if !ok {
		return nil, ErrNotFound
	}
	return append([]toolRecord(nil), t.Tools...), nil
}

func (m *Memory) Turn(_ context.Context, id string) (TurnRow, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.turns[id]
	if !ok {
		return TurnRow{}, ErrNotFound
	}
	return *t, nil
}

func (m *Memory) StartTurn(_ context.Context, t TurnRow, since time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.running(t.Owner, since) != "" {
		return ErrBusy
	}
	c, ok := m.conversations[t.Conversation]
	if !ok {
		return ErrNotFound
	}
	c.UpdatedAt = t.CreatedAt
	m.turns[t.ID] = &t
	return nil
}

func (m *Memory) FinishTurn(_ context.Context, t TurnRow, u UsageRow) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.usage = append(m.usage, u)
	if _, ok := m.turns[t.ID]; !ok {
		return ErrNotFound
	}
	m.turns[t.ID] = &t
	if c, ok := m.conversations[t.Conversation]; ok && t.FinishedAt != nil {
		c.UpdatedAt = *t.FinishedAt
	}
	return nil
}

func (m *Memory) RequestCancel(_ context.Context, turn string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if t, ok := m.turns[turn]; ok && t.Status == "running" {
		m.cancels[turn] = true
	}
	return nil
}

func (m *Memory) CancelRequested(_ context.Context, turn string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.cancels[turn], nil
}

func (m *Memory) RunningTurn(_ context.Context, owner string, since time.Time) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.running(owner, since), nil
}

func (m *Memory) running(owner string, since time.Time) string {
	for _, t := range m.turns {
		if t.Owner == owner && t.Status == "running" && t.CreatedAt.After(since) {
			return t.ID
		}
	}
	return ""
}

func (m *Memory) RateTurn(_ context.Context, turn, rating, reason, note string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.turns[turn]
	if !ok {
		return ErrNotFound
	}
	t.Feedback, t.FeedbackReason, t.FeedbackNote = rating, reason, note
	return nil
}

func (m *Memory) Draft(_ context.Context, id string) (DraftRow, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.drafts[id]
	if !ok {
		return DraftRow{}, ErrNotFound
	}
	return *d, nil
}

func (m *Memory) PutDraft(_ context.Context, d DraftRow) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.turns[d.Turn]; !ok {
		return ErrNotFound
	}
	m.drafts[d.ID] = &d
	return nil
}

func (m *Memory) ClaimDraft(_ context.Context, id string, now, until time.Time) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.drafts[id]
	if !ok {
		return false, ErrNotFound
	}
	if d.SavedAs != "" || m.claims[id].After(now) {
		return false, nil
	}
	m.claims[id] = until
	return true, nil
}

func (m *Memory) SavedDraft(_ context.Context, id, savedAs string, at time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.claims, id)
	d, ok := m.drafts[id]
	if !ok {
		return ErrNotFound
	}
	if savedAs != "" {
		d.SavedAs, d.SavedAt = savedAs, &at
	}
	return nil
}

func (m *Memory) AddUsage(_ context.Context, u UsageRow) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.usage = append(m.usage, u)
	return nil
}

func (m *Memory) Spent(_ context.Context, person string, d time.Time) (Usage, float64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var u Usage
	cost := 0.0
	for _, r := range m.usage {
		if r.Day.Equal(day(d)) && (person == "" || r.Person == person) {
			u.add(r.Usage)
			cost += r.Cost
		}
	}
	return u, cost, nil
}

func (m *Memory) Usage(_ context.Context, from, to time.Time, by string) ([]UsageRow, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var rows []UsageRow
	for _, r := range m.usage {
		if !r.Day.Before(day(from)) && !r.Day.After(day(to)) {
			rows = append(rows, r)
		}
	}
	return sumUsage(rows, by), nil
}

// sumUsage groups usage rows by any of day, person and model ("day,person"), days newest first, then person, then
// provider and model.
func sumUsage(rows []UsageRow, by string) []UsageRow {
	keys := strings.Split(by, ",")
	groups := map[string]*UsageRow{}
	for _, r := range rows {
		var k string
		g := UsageRow{}
		for _, key := range keys {
			switch key {
			case "day":
				k += r.Day.Format(time.DateOnly)
				g.Day = r.Day
			case "person":
				k += "\x00" + r.Person
				g.Person = r.Person
			case "model":
				k += "\x00" + r.Provider + "\x00" + r.Model
				g.Provider, g.Model = r.Provider, r.Model
			}
		}
		x := groups[k]
		if x == nil {
			x = &g
			groups[k] = x
		}
		x.Turns += r.Turns
		x.ToolCalls += r.ToolCalls
		x.Usage.add(r.Usage)
		x.Cost += r.Cost
	}
	out := make([]UsageRow, 0, len(groups))
	for _, g := range groups {
		out = append(out, *g)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if !a.Day.Equal(b.Day) {
			return a.Day.After(b.Day)
		}
		if a.Person != b.Person {
			return a.Person < b.Person
		}
		if a.Provider != b.Provider {
			return a.Provider < b.Provider
		}
		return a.Model < b.Model
	})
	return out
}

func (m *Memory) Sweep(_ context.Context, now time.Time, r Retention, staleBefore time.Time) (Swept, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var s Swept
	for _, t := range m.turns {
		if t.Status == "running" && t.CreatedAt.Before(staleBefore) {
			t.Status, t.Stop = "failed", stopError
			s.Stale++
		}
	}
	if r.ConversationsDays > 0 {
		cut := now.AddDate(0, 0, -r.ConversationsDays)
		for id, c := range m.conversations {
			if c.UpdatedAt.Before(cut) {
				m.deleteConversation(id)
				s.Conversations++
			}
		}
	}
	if r.UsageDays > 0 {
		cut := day(now).AddDate(0, 0, -r.UsageDays)
		kept := m.usage[:0]
		for _, u := range m.usage {
			if u.Day.Before(cut) {
				s.Usage++
				continue
			}
			kept = append(kept, u)
		}
		m.usage = kept
	}
	return s, nil
}

func (m *Memory) Exclusive(ctx context.Context, name string, fn func(context.Context) error) (bool, error) {
	m.mu.Lock()
	if m.exclusive[name] {
		m.mu.Unlock()
		return false, nil
	}
	m.exclusive[name] = true
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		delete(m.exclusive, name)
		m.mu.Unlock()
	}()
	return true, fn(ctx)
}
