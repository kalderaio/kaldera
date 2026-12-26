package assistant

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

const (
	draftToolName = "propose_draft"
	// maxDrafts is the most drafts one turn may propose.
	maxDrafts      = 3
	maxDraftFields = 64 << 10
	maxDraftTitle  = 120
)

// draftWithheld are request fields a draft never carries: the person chooses them in the owning app.
var draftWithheld = map[string][]string{
	"broadcast":     {"audience"},
	"obslog_entry":  {"frames"},
	"obslog_report": {"document"},
}

func (c *Catalogue) draftKind(kind string) (*DraftKind, bool) {
	for i := range c.Drafts {
		if c.Drafts[i].Kind == kind {
			return &c.Drafts[i], true
		}
	}
	return nil, false
}

func requestSchema(r *CatalogRoute) map[string]any {
	var s map[string]any
	if r != nil {
		_ = json.Unmarshal(r.RequestSchema, &s)
	}
	if s == nil {
		return map[string]any{}
	}
	return flatSchema(s)
}

// fieldSchema is what a draft of the kind holds: the create route's body, and for a kind whose text is written with
// update after create (an assessment, a report), the update route's fields too; for an open-in-app kind, its schema.
func (k *DraftKind) fieldSchema() map[string]any {
	base := requestSchema(k.Create)
	if k.Create == nil {
		base = requestSchema(k.Schema)
	}
	props := map[string]any{}
	if p, ok := base["properties"].(map[string]any); ok {
		for name, v := range p {
			props[name] = v
		}
	}
	if k.Create != nil && k.Update != nil {
		if p, ok := requestSchema(k.Update)["properties"].(map[string]any); ok {
			for name, v := range p {
				if _, has := props[name]; !has && name != "correction_note" {
					props[name] = v
				}
			}
		}
	}
	for _, name := range draftWithheld[k.Kind] {
		delete(props, name)
	}
	out := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
	if r, ok := base["required"]; ok {
		out["required"] = r
	}
	return out
}

// draftDef is propose_draft for the kinds the person may draft, or false when there are none.
func (c *Catalogue) draftDef(kinds []string) (ToolDef, bool) {
	if len(kinds) == 0 {
		return ToolDef{}, false
	}
	var desc strings.Builder
	desc.WriteString("Propose a draft for the person to review: a VONA notice, a broadcast message, an activity assessment, an " +
		"observation report or an observation log entry. The draft is shown to the person in full; they may open it in its app " +
		"or save it there as a draft. Nothing is saved, submitted, sent or published by this tool, and you cannot do any of " +
		"those. Write only what the tools' results support, in the language the site's templates use. fields holds, by kind:")
	enum := make([]any, 0, len(kinds))
	for _, k := range kinds {
		dk, _ := c.draftKind(k)
		desc.WriteString("\n- " + k + ": " + fieldSummary(dk.fieldSchema()))
		enum = append(enum, k)
	}
	schema := map[string]any{"type": "object", "additionalProperties": false, "required": []any{"kind", "title", "fields"},
		"properties": map[string]any{
			"kind":   map[string]any{"type": "string", "enum": enum},
			"title":  map[string]any{"type": "string", "description": "A short name for the draft, as the person will see it."},
			"fields": map[string]any{"type": "object", "description": "The draft's fields for its kind, as listed above."},
		}}
	b, _ := json.Marshal(schema)
	return ToolDef{Name: draftToolName, Stage: "draft", Description: desc.String(), InputSchema: b}, true
}

// draftTools offers propose_draft for the kinds whose owning create permission the person holds through the app, and
// the open-in-app kinds, whose own app checks the person when they save.
func (c *call) draftTools() []ToolDef {
	cat := c.s.Catalogue
	if cat == nil || len(cat.Drafts) == 0 {
		return nil
	}
	var kinds []string
	var reqs []authz.Request
	var asked []string
	for _, k := range cat.Drafts {
		switch {
		case k.Create == nil:
			kinds = append(kinds, k.Kind)
		case authz.Permissions[k.Create.Permission].Type == "platform":
			reqs = append(reqs, authz.Request{Permission: k.Create.Permission, Resource: resname.Platform})
			asked = append(asked, k.Kind)
		case c.s.Authz.AppAllows(c.token, k.Create.Permission):
			kinds = append(kinds, k.Kind)
		}
	}
	if len(reqs) > 0 {
		ok, err := c.s.Authz.BatchCheckToken(c.ctx(), c.token, reqs)
		if err != nil {
			slog.Warn("assistant: draft permissions", "err", err)
		}
		for i := range reqs {
			if err == nil && ok[i] {
				kinds = append(kinds, asked[i])
			}
		}
	}
	slices.SortStableFunc(kinds, func(a, b string) int {
		return slices.IndexFunc(cat.Drafts, func(k DraftKind) bool { return k.Kind == a }) - slices.IndexFunc(cat.Drafts, func(k DraftKind) bool { return k.Kind == b })
	})
	if d, ok := cat.draftDef(kinds); ok {
		return []ToolDef{d}
	}
	return nil
}

func fillDraftRoute(tmpl, name, value string) string {
	if tmpl == "" || value == "" {
		return ""
	}
	return strings.ReplaceAll(tmpl, "{"+name+"}", url.PathEscape(value))
}

// drafter answers propose_draft in a turn: it checks the draft, stores it in the conversation and places a draft
// block. It never calls a platform route. Every other call goes on to the tool layer.
type drafter struct {
	next  Executor
	tl    *turnTools
	s     *Service
	turn  TurnRow
	emit  emitter
	mu    sync.Mutex
	made  []map[string]any
	tries int
	// others counts the turn's view and classification blocks, which share the answer's block cap with drafts.
	others func() int
}

func (s *Service) drafter(next Executor, tl *turnTools, turn TurnRow, emit emitter) *drafter {
	return &drafter{next: next, tl: tl, s: s, turn: turn, emit: emit}
}

func (d *drafter) Execute(ctx context.Context, token string, c Call) Result {
	if c.Tool.Name != draftToolName {
		return d.next.Execute(ctx, token, c)
	}
	return d.propose(ctx, c)
}

func (d *drafter) propose(ctx context.Context, c Call) Result {
	refuse := func(msg string) Result { return Result{Content: errorContent(msg)} }
	var in struct {
		Kind   string         `json:"kind"`
		Title  string         `json:"title"`
		Fields map[string]any `json:"fields"`
	}
	if err := json.Unmarshal(c.Input, &in); err != nil || in.Fields == nil {
		return refuse("the input must be an object with kind, title and fields")
	}
	if !draftOffered(c.Tool, in.Kind) {
		return refuse("the person may not draft a " + in.Kind)
	}
	kind, ok := d.s.Catalogue.draftKind(in.Kind)
	if !ok {
		return refuse("no such draft kind")
	}
	if d.tl != nil && d.tl.names != nil {
		d.tl.names.revealValue(in.Fields)
		in.Title = d.tl.names.reveal(in.Title)
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" || utf8.RuneCountInString(in.Title) > maxDraftTitle {
		return refuse("title is 1 to 120 characters")
	}
	if err := checkValue(kind.fieldSchema(), any(in.Fields), ""); err != nil {
		return refuse(err.Error())
	}
	fields := marshal(in.Fields)
	if len(fields) > maxDraftFields {
		return refuse("the draft is too long")
	}
	others := 0
	if d.others != nil {
		others = d.others()
	}
	d.mu.Lock()
	if d.tries >= maxDrafts {
		d.mu.Unlock()
		return refuse("a turn may propose at most 3 drafts")
	}
	if d.tries+others >= maxViewBlocks {
		d.mu.Unlock()
		return refuse(fmt.Sprintf("an answer holds at most %d views and drafts", maxViewBlocks))
	}
	d.tries++
	d.mu.Unlock()

	row := DraftRow{ID: newID("d"), Conversation: d.turn.Conversation, Turn: d.turn.ID, Owner: d.turn.Owner, Kind: kind.Kind,
		Title: in.Title, Fields: fields, CreatedAt: d.s.now()}
	if kind.Create != nil {
		row.Op = kind.Create.Op
	}
	if err := d.s.Store.PutDraft(context.WithoutCancel(ctx), row); err != nil {
		slog.Error("assistant: the draft could not be stored", "turn", d.turn.ID, "err", err)
		return refuse("the draft could not be kept; try again")
	}
	block := map[string]any{"kind": "draft", "id": row.ID, "draft": row.ID, "draft_kind": row.Kind, "title": row.Title,
		"open": fillDraftRoute(kind.Open, "draft", row.ID)}
	d.mu.Lock()
	d.made = append(d.made, block)
	d.mu.Unlock()
	d.emit("block", map[string]any{"block": block})
	return Result{OK: true, Route: "propose_draft", Content: string(marshal(map[string]any{"draft": row.ID, "kind": row.Kind,
		"shown": "The person sees this draft in full and may open it in its app or save it there as a draft. You cannot save, submit, send or publish it."}))}
}

// draftOffered tells whether the turn's propose_draft offers the kind.
func draftOffered(t ToolDef, kind string) bool {
	var s struct {
		Properties struct {
			Kind struct {
				Enum []string `json:"enum"`
			} `json:"kind"`
		} `json:"properties"`
	}
	_ = json.Unmarshal(t.InputSchema, &s)
	return slices.Contains(s.Properties.Kind.Enum, kind)
}

// blocks adds the turn's draft blocks after the answer's.
func (d *drafter) blocks(blocks json.RawMessage) json.RawMessage {
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.made) == 0 {
		return blocks
	}
	var all []any
	_ = json.Unmarshal(blocks, &all)
	for _, b := range d.made {
		all = append(all, b)
	}
	return marshal(all)
}

// The person's "Save as draft": the kind's create route (and, for a kind whose text is written after, its update
// route on what was created) with the person's delegated token. Nothing else is called: no submit, send or publish.

func (c *call) draftOut(d DraftRow) draftOut {
	out := draftOut{ID: d.ID, Kind: d.Kind, Title: d.Title, Fields: d.Fields, Conversation: d.Conversation, Turn: d.Turn, SavedAt: d.SavedAt,
		CreatedAt: d.CreatedAt}
	if d.Op != "" {
		out.Op = &d.Op
	}
	if k, ok := c.s.Catalogue.draftKind(d.Kind); ok {
		out.Open = fillDraftRoute(k.Open, "draft", d.ID)
		if d.SavedAs != "" {
			if h := fillDraftRoute(k.Saved, "id", d.SavedAs); h != "" {
				out.SavedHref = &h
			}
		}
	}
	if d.SavedAs != "" {
		out.SavedAs = &d.SavedAs
	}
	return out
}

const saveClaim = 2 * time.Minute

func (c *call) saveDraft() {
	conv := c.ownConversation(c.path("id"))
	d := c.ownDraft(c.path("draft"))
	if d.Conversation != conv.ID {
		notFound("the draft")
	}
	kind, ok := c.s.Catalogue.draftKind(d.Kind)
	if !ok || kind.Create == nil {
		bad("this draft opens in its app only; it is never saved from the assistant")
	}
	if d.SavedAs != "" {
		fail(http.StatusConflict, "already_saved", "this draft is already saved")
	}
	var fields map[string]any
	if err := json.Unmarshal(d.Fields, &fields); err != nil || checkValue(kind.fieldSchema(), any(fields), "") != nil {
		fail(http.StatusUnprocessableEntity, "draft_invalid", "this draft no longer fits its app's form; open it in the app instead")
	}
	tools, _ := c.s.Executor.(*Tools)
	if tools == nil || c.s.Delegator == nil || !tools.Serves(opContract(kind.Create.Op)) {
		fail(http.StatusServiceUnavailable, "draft_unavailable", "drafts cannot be saved from the assistant at this deployment")
	}
	claimed, err := c.s.Store.ClaimDraft(c.ctx(), d.ID, c.now, c.now.Add(saveClaim))
	if err != nil {
		storeFailed(err)
	}
	if !claimed {
		fail(http.StatusConflict, "already_saved", "this draft is being saved or is already saved")
	}
	savedAs := ""
	defer func() {
		if savedAs == "" {
			if err := c.s.Store.SavedDraft(context.WithoutCancel(c.ctx()), d.ID, "", c.now); err != nil {
				slog.Warn("assistant: a draft's save claim was not released", "draft", d.ID, "err", err)
			}
		}
	}()
	token := c.delegate(time.Minute)

	create, text := splitDraft(kind, fields)
	ops := []string{kind.Create.Op}
	created := c.callOwner(tools, token, kind.Create, "", create, "")
	var made struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(created.body, &made) != nil || made.ID == "" {
		slog.Warn("assistant: the owning service answered a create without an id", "op", kind.Create.Op, "status", created.status)
		fail(http.StatusBadGateway, "draft_unavailable", "the app did not say what it saved")
	}
	savedAs = made.ID
	if err := c.s.Store.SavedDraft(context.WithoutCancel(c.ctx()), d.ID, savedAs, c.now); err != nil {
		storeFailed(err)
	}
	var textErr *apiError
	if len(text) > 0 && kind.Update != nil {
		ops = append(ops, kind.Update.Op)
		textErr = catchAPI(func() { c.callOwner(tools, token, kind.Update, made.ID, text, created.etag) })
	}
	c.audit("draft.save", conversationName(conv.ID), "draft", d.ID, "kind", d.Kind, "ops", ops, "saved_as", savedAs, "text_saved", textErr == nil)
	if textErr != nil {
		fail(textErr.status, "text_refused", "the draft was saved in its app without its text: "+textErr.msg)
	}
	d.SavedAs, d.SavedAt = savedAs, &c.now
	c.reply(http.StatusOK, c.draftOut(d))
}

// splitDraft is the create route's body, and the fields only the update route takes.
func splitDraft(kind *DraftKind, fields map[string]any) (map[string]any, map[string]any) {
	props, _ := requestSchema(kind.Create)["properties"].(map[string]any)
	create, text := map[string]any{}, map[string]any{}
	for k, v := range fields {
		if _, ok := props[k]; ok {
			create[k] = v
		} else {
			text[k] = v
		}
	}
	return create, text
}

func opContract(op string) string {
	contract, _, _ := strings.Cut(op, ".")
	return contract
}

func catchAPI(fn func()) (e *apiError) {
	defer func() {
		if v := recover(); v != nil {
			if ae, ok := v.(*apiError); ok {
				e = ae
				return
			}
			panic(v)
		}
	}()
	fn()
	return nil
}

type ownerAnswer struct {
	status int
	body   []byte
	etag   string
}

// callOwner calls one of a draft kind's create or update routes on its service; a refusal stops the request with
// what the person may be told.
func (c *call) callOwner(t *Tools, token string, r *CatalogRoute, id string, body map[string]any, etag string) ownerAnswer {
	path := r.Path
	if id != "" {
		path = strings.ReplaceAll(path, "{id}", url.PathEscape(id))
	}
	ctx, cancel := context.WithTimeout(c.ctx(), 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, r.Method, t.Services[opContract(r.Op)]+path, bytes.NewReader(marshal(body)))
	if err != nil {
		fail(http.StatusServiceUnavailable, "draft_unavailable", "the app is unavailable right now")
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if etag != "" {
		req.Header.Set("If-Match", etag)
	}
	client := t.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	res, err := client.Do(req)
	if err != nil {
		slog.Warn("assistant: a draft's app could not be reached", "op", r.Op, "err", err)
		fail(http.StatusServiceUnavailable, "draft_unavailable", "the app is unavailable right now")
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 200 && res.StatusCode < 300 {
		return ownerAnswer{status: res.StatusCode, body: b, etag: res.Header.Get("ETag")}
	}
	var e struct {
		Error string `json:"error"`
	}
	_ = json.Unmarshal(b, &e)
	msg, _ := cutRunes(strings.TrimSpace(e.Error), 300)
	slog.Info("assistant: a draft's app refused it", "op", r.Op, "status", res.StatusCode)
	switch res.StatusCode {
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		fail(http.StatusUnprocessableEntity, "draft_refused", cmpOr(msg, "the app refused the draft"))
	case http.StatusUnauthorized:
		fail(http.StatusServiceUnavailable, "draft_unavailable", "the app did not accept the assistant's token")
	case http.StatusForbidden:
		fail(http.StatusForbidden, "owning_forbidden", "you may not create this in its app")
	case http.StatusNotFound, http.StatusConflict, http.StatusPreconditionFailed:
		fail(http.StatusConflict, "draft_conflict", cmpOr(msg, "the app has a conflicting record"))
	}
	fail(http.StatusServiceUnavailable, "draft_unavailable", "the app is unavailable right now")
	return ownerAnswer{}
}
