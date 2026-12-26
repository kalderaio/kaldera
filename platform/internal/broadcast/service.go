// Package broadcast keeps the contacts the platform warns and informs (with their organisations, groups, segments
// and consent per channel), reviewed message templates, the channels messages leave by, and broadcasts: who gets
// them, their approval, sending at each channel's rate, delivery, replies and acknowledgements.
// contracts/openapi/broadcast.yaml is its contract.
package broadcast

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// platformName is what every broadcast permission is checked on: the permissions are platform-wide.
var platformName = resname.MustBuild("platform")

type Service struct {
	Store Store
	Auth  *auth.Store
	Authz *authz.Authorizer
	// Providers send each channel's messages; a channel without one uses the simulated provider.
	Providers map[string]Provider
	// Sealer encrypts the channel secrets written through the API. Nil: only references to secrets are accepted.
	Sealer *Sealer
	// Resolver reads referenced secrets (ref:env:…, ref:file:…).
	Resolver SecretResolver
	// Webhooks holds the shared secrets inbound provider callbacks are verified with.
	Webhooks WebhookSecrets
	Now      func() time.Time

	routes   []Route
	wakeCh   chan struct{}
	wakeOnce sync.Once
}

// Route is one operation: its method and path, and the permission it needs on the platform ("" for a public
// route that verifies its caller itself, such as a provider's signed callback).
type Route struct{ Method, Path, Permission string }

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

// apiError is a refused request. Validation panics with one, deep in the rules, and the handler answers with it
// after the transaction is rolled back; this keeps the rules as short as the contract that states them.
type apiError struct {
	code int
	msg  string
}

func (e *apiError) Error() string { return e.msg }

func fail(code int, msg string) { panic(&apiError{code, msg}) }

func bad(format string, a ...any) { fail(http.StatusUnprocessableEntity, fmt.Sprintf(format, a...)) }

func conflict(format string, a ...any) { fail(http.StatusConflict, fmt.Sprintf(format, a...)) }

func notFound(what string) { fail(http.StatusNotFound, what+" not found") }

func forbidden(msg string) { fail(http.StatusForbidden, msg) }

// call is one request: the caller, read from its token, and the request's body.
type call struct {
	s     *Service
	w     http.ResponseWriter
	r     *http.Request
	token auth.Token
	actor string
	now   time.Time
	// after runs once the request's transaction committed (deliveries to wake, tests to send).
	after []func()
}

func (c *call) ctx() context.Context { return c.r.Context() }

func (c *call) path(name string) string { return c.r.PathValue(name) }

// handle registers a route that needs permission on the platform.
func (s *Service) handle(mux *http.ServeMux, pattern, permission string, fn func(c *call)) {
	method, path, _ := strings.Cut(pattern, " ")
	s.routes = append(s.routes, Route{method, path, permission})
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		c, ok := s.begin(w, r, permission)
		if !ok || (stepUp[pattern] && !auth.RequireRecentMFA(w, c.token)) {
			return
		}
		defer c.recover()
		fn(c)
		for _, f := range c.after {
			f()
		}
	})
}

// public registers a route with no token: the handler verifies the caller (a provider's signature).
func (s *Service) public(mux *http.ServeMux, pattern string, fn func(c *call)) {
	method, path, _ := strings.Cut(pattern, " ")
	s.routes = append(s.routes, Route{method, path, ""})
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		c := &call{s: s, w: w, r: r, now: s.now(), actor: "system"}
		defer c.recover()
		fn(c)
		for _, f := range c.after {
			f()
		}
	})
}

func (s *Service) begin(w http.ResponseWriter, r *http.Request, permission string) (*call, bool) {
	t, ok := s.Auth.Authenticate(r)
	if !ok {
		w.Header().Set("WWW-Authenticate", `Bearer realm="kaldera"`)
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return nil, false
	}
	allowed, err := s.Authz.CheckToken(r.Context(), t, permission, platformName)
	switch {
	case errors.Is(err, authz.ErrUnavailable):
		writeError(w, http.StatusServiceUnavailable, "authorization unavailable")
		return nil, false
	case err != nil:
		slog.Error("broadcast: bad check", "permission", permission, "err", err)
	}
	if !allowed || err != nil {
		writeError(w, http.StatusForbidden, "forbidden")
		return nil, false
	}
	return &call{s: s, w: w, r: r, token: t, actor: actorOf(t.Principal), now: s.now()}, true
}

// stepUp are the routes that need a person's recent second factor: sending a public warning or a page.
var stepUp = map[string]bool{"POST /v1/broadcasts/{id}/send": true, "POST /v1/pages": true}

// actorOf is how people appear in the records: by email. Other principals keep their kind (service:…).
func actorOf(principal string) string {
	if e, ok := strings.CutPrefix(principal, "user:"); ok {
		return e
	}
	return principal
}

func (c *call) recover() {
	v := recover()
	if v == nil {
		return
	}
	switch e := v.(type) {
	case *apiError:
		writeError(c.w, e.code, e.msg)
	case storeError:
		slog.Error("broadcast: storage", "err", e.err, "method", c.r.Method, "path", c.r.URL.Path)
		writeError(c.w, http.StatusServiceUnavailable, "the broadcast service's storage is unavailable")
	default:
		panic(v)
	}
}

func (c *call) read(fn func(t tx)) { c.run(c.s.Store.Read, fn) }

func (c *call) write(fn func(t tx)) { c.run(c.s.Store.Write, fn) }

func (c *call) run(through func(context.Context, func(tx) error) error, fn func(t tx)) {
	err := through(c.ctx(), func(t tx) error {
		fn(t)
		return nil
	})
	if err != nil {
		var se storeError
		if errors.As(err, &se) {
			panic(se)
		}
		panic(storeError{err})
	}
}

func (c *call) audit(action, name string, attrs ...any) {
	audittrail.Describe(c.r.Context(), name, attrs...)
	by := c.token.Principal
	if by == "" {
		by = c.actor
	}
	slog.Info("broadcast: "+action, append(append([]any{"audit", true, "name", name}, auth.AuditWho(by, c.token.Actor)...), attrs...)...)
}

func (c *call) reply(status int, v any) { writeJSON(c.w, status, v) }

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if status != http.StatusNoContent && v != nil {
		_ = json.NewEncoder(w).Encode(v)
	}
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

const maxBody = 8 << 20

func (c *call) rawBody() []byte {
	b, err := io.ReadAll(http.MaxBytesReader(c.w, c.r.Body, maxBody))
	if err != nil {
		fail(http.StatusRequestEntityTooLarge, "the body is too large")
	}
	return b
}

// decode reads the body as a JSON object; an empty body is an empty object when optional.
func (c *call) decode(optional bool) map[string]any {
	b := c.rawBody()
	if len(strings.TrimSpace(string(b))) == 0 && optional {
		return map[string]any{}
	}
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		bad("a JSON object is required")
	}
	return asObj(v, "the body")
}

func asObj(v any, what string) map[string]any {
	m, ok := v.(map[string]any)
	if !ok {
		bad("%s must be a JSON object", what)
	}
	return m
}

func newID(prefix string) string {
	const alphabet = "abcdefghijkmnpqrstuvwxyz23456789"
	b := make([]byte, 10)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = alphabet[int(b[i])%len(alphabet)]
	}
	return prefix + "-" + string(b)
}

// Field readers, with the messages the console shows. Each is lenient about absent and null values, as the
// contract's optional fields are.

func text(v any, field string, maxLen int) string {
	if v == nil {
		return ""
	}
	s, ok := v.(string)
	if !ok {
		bad("%s must be text", field)
	}
	if maxLen > 0 && utf8.RuneCountInString(s) > maxLen {
		bad("%s is longer than %d characters", field, maxLen)
	}
	return strings.TrimSpace(s)
}

func required(v any, field string, maxLen int) string {
	s := text(v, field, maxLen)
	if s == "" {
		bad("%s is required", field)
	}
	return s
}

func oneOf(v any, allowed []string, field string, def string) string {
	if v == nil && def != "" {
		return def
	}
	s, ok := v.(string)
	if !ok || !slices.Contains(allowed, s) {
		bad("%s must be one of %s", field, strings.Join(allowed, ", "))
	}
	return s
}

func strList(v any, field string) []string {
	if v == nil {
		return []string{}
	}
	arr, ok := v.([]any)
	if !ok {
		bad("%s must be a list of text", field)
	}
	out := []string{}
	for _, x := range arr {
		s, ok := x.(string)
		if !ok {
			bad("%s must be a list of text", field)
		}
		out = append(out, s)
	}
	return out
}

func uniq(xs []string) []string {
	out := []string{}
	for _, x := range xs {
		if !slices.Contains(out, x) {
			out = append(out, x)
		}
	}
	return out
}

func objList(v any, field string) []map[string]any {
	if v == nil {
		return nil
	}
	arr, ok := v.([]any)
	if !ok {
		bad("%s must be a list", field)
	}
	out := make([]map[string]any, len(arr))
	for i, x := range arr {
		m, ok := x.(map[string]any)
		if !ok {
			bad("%s[%d] must be an object", field, i)
		}
		out[i] = m
	}
	return out
}

func intIn(v any, field string, lo, hi int, msg string) int {
	f, ok := v.(float64)
	if !ok || math.IsNaN(f) || f != math.Trunc(f) || f < float64(lo) || f > float64(hi) {
		bad("%s", msg)
	}
	return int(f)
}

func timeField(v any, field string) *time.Time {
	if v == nil || v == "" {
		return nil
	}
	s, ok := v.(string)
	if !ok {
		bad("%s is not a time", field)
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		bad("%s is not a time", field)
	}
	t = t.UTC()
	return &t
}

// Routes registers every operation of the contract.
func (s *Service) Routes(mux *http.ServeMux) []Route {
	s.routes = nil
	s.contactRoutes(mux)
	s.templateRoutes(mux)
	s.channelRoutes(mux)
	s.broadcastRoutes(mux)
	s.pageRoutes(mux)
	s.webhookRoutes(mux)
	return s.routes
}
