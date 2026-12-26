package assistant

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// AppID is the console app the assistant's callers exchange their token for.
const AppID = "assistant"

type Service struct {
	Store     Store
	Settings  *settingsdoc.Store
	Auth      *auth.Store
	Authz     *authz.Authorizer
	Catalogue *Catalogue
	// Delegator gets the person's delegated token for a turn's tools. Nil: turns are offered no read tools.
	Delegator Delegator
	Executor  Executor
	// Provider is the model for the current settings. Nil, or a kind this build has no provider for, is Off.
	Provider func(Settings) Provider
	Now      func() time.Time
	// CancelPoll is how often a running turn looks for a cancel asked on another replica (default 1 s).
	CancelPoll time.Duration

	running sync.Map // turn id -> context.CancelCauseFunc
	capDay  sync.Map // "YYYY-MM-DD" -> true once the site's cost cap was reported that day
	routes  []Route
}

// Route is one operation: its method and path, and the permission it needs on the platform.
type Route struct{ Method, Path, Permission string }

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

func (s *Service) settings() Settings {
	if s.Settings == nil {
		return DefaultSettings()
	}
	return SettingsFrom(s.Settings.Current())
}

func (s *Service) provider(set Settings) Provider {
	if s.Provider == nil {
		return Off{}
	}
	if p := s.Provider(set); p != nil {
		return p
	}
	return Off{}
}

type call struct {
	s     *Service
	w     http.ResponseWriter
	r     *http.Request
	token auth.Token
	now   time.Time
}

func (c *call) ctx() context.Context { return c.r.Context() }

func (c *call) path(name string) string { return c.r.PathValue(name) }

// apiError is a refused request; handlers panic with one and the route answers it.
type apiError struct {
	status int
	code   string
	msg    string
}

func fail(status int, code, msg string) { panic(&apiError{status, code, msg}) }

func bad(msg string) { fail(http.StatusBadRequest, "", msg) }

func notFound(what string) { fail(http.StatusNotFound, "", what+" not found") }

// storeFailed stops a request on a storage error.
func storeFailed(err error) { panic(storeError{err}) }

type storeError struct{ err error }

func must[T any](v T, err error) T {
	if err != nil {
		storeFailed(err)
	}
	return v
}

func (s *Service) handle(mux *http.ServeMux, pattern, permission string, fn func(c *call)) {
	method, path, _ := strings.Cut(pattern, " ")
	s.routes = append(s.routes, Route{method, path, permission})
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		t, ok := s.Auth.Authenticate(r)
		if !ok {
			w.Header().Set("WWW-Authenticate", `Bearer realm="kaldera"`)
			writeError(w, http.StatusUnauthorized, "", "unauthorized")
			return
		}
		// Only the person, through the assistant app: never a delegated token (the assistant itself) or a service.
		if t.Kind != signedtoken.KindExchange || authz.AppID(t.Audience) != AppID {
			writeError(w, http.StatusForbidden, "assistant_token_required", "use a token exchanged for the assistant app")
			return
		}
		allowed, err := s.Authz.CheckToken(r.Context(), t, permission, resname.Platform)
		switch {
		case errors.Is(err, authz.ErrUnavailable):
			writeError(w, http.StatusServiceUnavailable, "", "authorization unavailable")
			return
		case err != nil:
			slog.Error("assistant: bad check", "permission", permission, "err", err)
		}
		if !allowed || err != nil {
			writeError(w, http.StatusForbidden, "", "forbidden")
			return
		}
		c := &call{s: s, w: w, r: r, token: t, now: s.now()}
		defer c.recover()
		fn(c)
	})
}

func (c *call) recover() {
	v := recover()
	if v == nil {
		return
	}
	switch e := v.(type) {
	case *apiError:
		writeError(c.w, e.status, e.code, e.msg)
	case storeError:
		slog.Error("assistant: storage", "err", e.err, "method", c.r.Method, "path", c.r.URL.Path)
		writeError(c.w, http.StatusServiceUnavailable, "", "the assistant's storage is unavailable")
	default:
		panic(v)
	}
}

func (c *call) audit(action, name string, attrs ...any) {
	audittrail.Describe(c.r.Context(), name, attrs...)
	slog.Info("assistant: "+action, append(append([]any{"audit", true, "name", name}, c.token.AuditWho()...), attrs...)...)
}

func (c *call) reply(status int, v any) { writeJSON(c.w, status, v) }

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if status != http.StatusNoContent && v != nil {
		_ = json.NewEncoder(w).Encode(v)
	}
}

func writeError(w http.ResponseWriter, status int, code, msg string) {
	body := map[string]string{"error": msg}
	if code != "" {
		body["code"] = code
	}
	writeJSON(w, status, body)
}

const maxBody = 1 << 20

// decode reads the body into v; an empty body is allowed when optional.
func (c *call) decode(v any, optional bool, limit int64) {
	b, err := io.ReadAll(http.MaxBytesReader(c.w, c.r.Body, limit))
	if err != nil {
		bad("the body is too large")
	}
	if len(strings.TrimSpace(string(b))) == 0 {
		if optional {
			return
		}
		bad("the body must be a JSON object")
	}
	d := json.NewDecoder(strings.NewReader(string(b)))
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		bad("the body is not valid: " + err.Error())
	}
}

func newID(prefix string) string {
	const alphabet = "abcdefghijkmnpqrstuvwxyz23456789"
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = alphabet[int(b[i])%len(alphabet)]
	}
	return prefix + "-" + string(b)
}

const (
	permUse      = "assistant.chat.use"
	permDrafts   = "assistant.drafts.create"
	permUsage    = "assistant.usage.read"
	permSettings = "assistant.settings.read"
	permUpdate   = "assistant.settings.update"
)

// Routes registers every operation of the contract.
func (s *Service) Routes(mux *http.ServeMux) []Route {
	s.routes = nil
	s.handle(mux, "GET /v1/status", permUse, (*call).status)
	s.handle(mux, "GET /v1/tools", permUse, (*call).tools)
	s.handle(mux, "GET /v1/conversations", permUse, (*call).listConversations)
	s.handle(mux, "POST /v1/conversations", permUse, (*call).createConversation)
	s.handle(mux, "GET /v1/conversations/{id}", permUse, (*call).getConversation)
	s.handle(mux, "PATCH /v1/conversations/{id}", permUse, (*call).renameConversation)
	s.handle(mux, "DELETE /v1/conversations/{id}", permUse, (*call).deleteConversation)
	s.handle(mux, "POST /v1/conversations/{id}/turns", permUse, (*call).createTurn)
	s.handle(mux, "POST /v1/conversations/{id}/turns/{turn}/cancel", permUse, (*call).cancelTurn)
	s.handle(mux, "POST /v1/conversations/{id}/turns/{turn}/feedback", permUse, (*call).rateTurn)
	s.handle(mux, "GET /v1/conversations/{id}/blocks/{block}/data", permUse, (*call).blockData)
	s.handle(mux, "GET /v1/conversations/{id}/blocks/{block}/export.csv", permUse, (*call).exportBlock)
	s.handle(mux, "GET /v1/drafts/{id}", permUse, (*call).getDraft)
	s.handle(mux, "POST /v1/conversations/{id}/drafts/{draft}/save", permDrafts, (*call).saveDraft)
	s.handle(mux, "GET /v1/usage", permUsage, (*call).usage)
	s.settingsRoutes(mux)
	return s.routes
}

func (s *Service) settingsRoutes(mux *http.ServeMux) {
	h := &settingsdoc.Handlers{Store: s.Settings, Kind: SettingsKind, Validate: ValidateSettings, Audit: settingsdoc.AuditLog("assistant", "settings")}
	scope := func(c *call) string { return c.path("scope") }
	s.handle(mux, "GET /v1/settings", permSettings, func(c *call) { h.List(c.w, c.r) })
	s.handle(mux, "GET /v1/settings/export", permSettings, func(c *call) { h.Export(c.w, c.r) })
	s.handle(mux, "POST /v1/settings/import", permUpdate, func(c *call) { h.Import(c.w, c.r, c.token.Subject) })
	s.handle(mux, "GET /v1/settings/{scope}", permSettings, func(c *call) { h.Get(c.w, c.r, scope(c)) })
	s.handle(mux, "PUT /v1/settings/{scope}", permUpdate, func(c *call) { h.Put(c.w, c.r, c.token.Subject, scope(c)) })
	s.handle(mux, "GET /v1/settings/{scope}/history", permSettings, func(c *call) { h.History(c.w, c.r, scope(c)) })
	s.handle(mux, "POST /v1/settings/{scope}/rollback", permUpdate, func(c *call) { h.Rollback(c.w, c.r, c.token.Subject, scope(c)) })
}

func conversationName(id string) string {
	n, _ := resname.Build("assistant_conversation", id)
	return n
}

// RunRetention deletes what the settings' retention lets go, on one replica at a time, every interval.
func (s *Service) RunRetention(ctx context.Context, every time.Duration) {
	for {
		s.sweep(ctx)
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
	}
}

// staleAfter is when a turn still marked running was lost with its replica: longer than any turn may run.
const staleAfter = 15 * time.Minute

func (s *Service) sweep(ctx context.Context) {
	set := s.settings()
	now := s.now()
	var got Swept
	ran, err := s.Store.Exclusive(ctx, "retention", func(ctx context.Context) error {
		var err error
		got, err = s.Store.Sweep(ctx, now, set.Retention, now.Add(-staleAfter))
		return err
	})
	switch {
	case err != nil:
		slog.Warn("assistant: retention pass failed", "err", err)
	case ran && (got.Conversations > 0 || got.Usage > 0 || got.Stale > 0):
		slog.Info("assistant: retention", "conversations", got.Conversations, "usage_rows", got.Usage, "stale_turns", got.Stale,
			"conversations_days", set.Retention.ConversationsDays, "usage_days", set.Retention.UsageDays)
	}
}
