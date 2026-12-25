package assistant

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type conversationOut struct {
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	Title     string     `json:"title"`
	App       string     `json:"app,omitempty"`
	CreatedAt time.Time  `json:"created_at"`
	UpdatedAt time.Time  `json:"updated_at"`
	ExpiresAt *time.Time `json:"expires_at"`
}

func (c *call) conversationOut(v Conversation, r Retention) conversationOut {
	out := conversationOut{ID: v.ID, Name: conversationName(v.ID), Title: v.Title, App: v.App, CreatedAt: v.CreatedAt, UpdatedAt: v.UpdatedAt}
	if r.ConversationsDays > 0 {
		e := v.UpdatedAt.AddDate(0, 0, r.ConversationsDays)
		out.ExpiresAt = &e
	}
	return out
}

type turnOut struct {
	ID         string          `json:"id"`
	Question   string          `json:"question"`
	Context    json.RawMessage `json:"context,omitempty"`
	Blocks     json.RawMessage `json:"blocks"`
	Citations  json.RawMessage `json:"citations"`
	Tools      []toolOut       `json:"tools"`
	Status     string          `json:"status"`
	Stop       string          `json:"stop,omitempty"`
	Model      string          `json:"model,omitempty"`
	Feedback   *string         `json:"feedback"`
	CreatedAt  time.Time       `json:"created_at"`
	FinishedAt *time.Time      `json:"finished_at"`
}

type toolOut struct {
	Call string `json:"call"`
	Tool string `json:"tool"`
	OK   bool   `json:"ok"`
	MS   int64  `json:"ms"`
}

func turnJSON(t TurnRow) turnOut {
	out := turnOut{ID: t.ID, Question: t.Question, Context: t.Context, Blocks: orEmpty(t.Blocks), Citations: orEmpty(t.Citations),
		Tools: []toolOut{}, Status: t.Status, Stop: t.Stop, Model: t.Model, CreatedAt: t.CreatedAt, FinishedAt: t.FinishedAt}
	if t.Feedback != "" {
		f := t.Feedback
		out.Feedback = &f
	}
	for _, r := range t.Tools {
		out.Tools = append(out.Tools, toolOut{Call: r.Call, Tool: r.Tool, OK: r.OK, MS: r.MS})
	}
	return out
}

func orEmpty(b json.RawMessage) json.RawMessage {
	if len(b) == 0 {
		return json.RawMessage("[]")
	}
	return b
}

// ownConversation is the caller's conversation id; anyone else's is not found, so its existence is not told.
func (c *call) ownConversation(id string) Conversation {
	v, err := c.s.Store.Conversation(c.ctx(), id)
	if errors.Is(err, ErrNotFound) || (err == nil && v.Owner != c.token.Principal) {
		notFound("the conversation")
	}
	if err != nil {
		storeFailed(err)
	}
	return v
}

// ownTurn is a turn of the caller's conversation.
func (c *call) ownTurn(conversation, id string) TurnRow {
	c.ownConversation(conversation)
	t, err := c.s.Store.Turn(c.ctx(), id)
	if errors.Is(err, ErrNotFound) || (err == nil && t.Conversation != conversation) {
		notFound("the turn")
	}
	if err != nil {
		storeFailed(err)
	}
	return t
}

var appRe = regexp.MustCompile(`^[a-z][a-z0-9-]{0,63}$`)

func (c *call) listConversations() {
	q := c.r.URL.Query()
	limit := 50
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 200 {
			bad("limit must be 1 to 200")
		}
		limit = n
	}
	var before time.Time
	if v := q.Get("before"); v != "" {
		t, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			bad("before must be a date-time")
		}
		before = t
	}
	text := strings.TrimSpace(q.Get("q"))
	if utf8.RuneCountInString(text) > 200 {
		bad("q is limited to 200 characters")
	}
	list := must(c.s.Store.ListConversations(c.ctx(), c.token.Principal, text, before, limit))
	r := c.s.settings().Retention
	out := make([]conversationOut, 0, len(list))
	for _, v := range list {
		out = append(out, c.conversationOut(v, r))
	}
	c.reply(http.StatusOK, map[string]any{"conversations": out})
}

func (c *call) createConversation() {
	var b struct {
		Title string `json:"title"`
		App   string `json:"app"`
	}
	c.decode(&b, true, 16<<10)
	b.Title = strings.TrimSpace(b.Title)
	if utf8.RuneCountInString(b.Title) > 200 {
		bad("title is limited to 200 characters")
	}
	if b.App != "" && !appRe.MatchString(b.App) {
		bad("app must be an app id")
	}
	v := Conversation{ID: newID("c"), Owner: c.token.Principal, Title: b.Title, App: b.App, CreatedAt: c.now, UpdatedAt: c.now}
	if err := c.s.Store.CreateConversation(c.ctx(), v); err != nil {
		storeFailed(err)
	}
	c.audit("create conversation", conversationName(v.ID), "app", v.App)
	c.reply(http.StatusCreated, c.conversationOut(v, c.s.settings().Retention))
}

func (c *call) getConversation() {
	v := c.ownConversation(c.path("id"))
	turns := must(c.s.Store.Turns(c.ctx(), v.ID))
	out := struct {
		conversationOut
		Turns []turnOut `json:"turns"`
	}{c.conversationOut(v, c.s.settings().Retention), make([]turnOut, 0, len(turns))}
	for _, t := range turns {
		out.Turns = append(out.Turns, turnJSON(t))
	}
	c.reply(http.StatusOK, out)
}

func (c *call) renameConversation() {
	v := c.ownConversation(c.path("id"))
	var b struct {
		Title string `json:"title"`
	}
	c.decode(&b, false, 16<<10)
	b.Title = strings.TrimSpace(b.Title)
	if b.Title == "" || utf8.RuneCountInString(b.Title) > 200 {
		bad("title is 1 to 200 characters")
	}
	if err := c.s.Store.RenameConversation(c.ctx(), v.ID, b.Title, c.now); err != nil {
		storeFailed(err)
	}
	v.Title, v.UpdatedAt = b.Title, c.now
	c.reply(http.StatusOK, c.conversationOut(v, c.s.settings().Retention))
}

func (c *call) deleteConversation() {
	v := c.ownConversation(c.path("id"))
	for _, t := range must(c.s.Store.Turns(c.ctx(), v.ID)) {
		if t.Status == "running" {
			c.s.cancel(c.ctx(), t.ID)
		}
	}
	if err := c.s.Store.DeleteConversation(c.ctx(), v.ID); err != nil && !errors.Is(err, ErrNotFound) {
		storeFailed(err)
	}
	c.audit("delete conversation", conversationName(v.ID))
	c.reply(http.StatusNoContent, nil)
}

func (c *call) rateTurn() {
	t := c.ownTurn(c.path("id"), c.path("turn"))
	var b struct {
		Rating string `json:"rating"`
		Reason string `json:"reason"`
		Note   string `json:"note"`
	}
	c.decode(&b, false, 16<<10)
	if b.Rating != "up" && b.Rating != "down" {
		bad("rating must be up or down")
	}
	switch b.Reason {
	case "", "wrong", "unsupported", "incomplete", "unclear", "other":
	default:
		bad("reason must be wrong, unsupported, incomplete, unclear or other")
	}
	if utf8.RuneCountInString(b.Note) > 1000 {
		bad("note is limited to 1000 characters")
	}
	if err := c.s.Store.RateTurn(c.ctx(), t.ID, b.Rating, b.Reason, b.Note); err != nil {
		storeFailed(err)
	}
	c.reply(http.StatusNoContent, nil)
}

type draftOut struct {
	ID           string          `json:"id"`
	Kind         string          `json:"kind"`
	Op           *string         `json:"op"`
	Title        string          `json:"title"`
	Fields       json.RawMessage `json:"fields"`
	Conversation string          `json:"conversation"`
	Turn         string          `json:"turn"`
	Open         string          `json:"open"`
	SavedAs      *string         `json:"saved_as"`
	SavedHref    *string         `json:"saved_href"`
	SavedAt      *time.Time      `json:"saved_at"`
	CreatedAt    time.Time       `json:"created_at"`
}

func (c *call) ownDraft(id string) DraftRow {
	d, err := c.s.Store.Draft(c.ctx(), id)
	if errors.Is(err, ErrNotFound) || (err == nil && d.Owner != c.token.Principal) {
		notFound("the draft")
	}
	if err != nil {
		storeFailed(err)
	}
	return d
}

func (c *call) getDraft() {
	c.reply(http.StatusOK, c.draftOut(c.ownDraft(c.path("id"))))
}
