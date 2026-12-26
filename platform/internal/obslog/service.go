// Package obslog keeps the observation log (visual observations by shift observers at observation posts, frozen when
// the shift is signed) and the periodic reports drafted from the platform's data: the author completes the narrative,
// a second person signs, the signed report is immutable and is published through Broadcast. Corrections are new
// versions that name the report they correct. contracts/openapi/obslog.yaml is its contract.
package obslog

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// platformName is what every obslog permission is checked on: the permissions are platform-wide.
var platformName = resname.MustBuild("platform")

type Service struct {
	Store Store
	Auth  *auth.Store
	Authz *authz.Authorizer
	// Sources are the owning services a report's data is read from, as the service's own principal.
	Sources Sources
	// Broadcast publishes signed reports. Nil: publishing fails with broadcast_unavailable and can be retried.
	Broadcast Broadcast
	Now       func() time.Time

	tzCache tzCache
	edits   editLog

	routes []Route
}

// Route is one operation: its method and path, and the permission it needs on the platform.
type Route struct{ Method, Path, Permission string }

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

// apiError is a refused request. Rules panic with one and the handler answers with it after the transaction is
// rolled back.
type apiError struct {
	code int
	msg  string
}

func fail(code int, format string, a ...any) { panic(&apiError{code, fmt.Sprintf(format, a...)}) }

func bad(format string, a ...any) { fail(http.StatusBadRequest, format, a...) }

func invalid(format string, a ...any) { fail(http.StatusUnprocessableEntity, format, a...) }

func conflict(format string, a ...any) { fail(http.StatusConflict, format, a...) }

func forbidden(format string, a ...any) { fail(http.StatusForbidden, format, a...) }

func notFound(format string, a ...any) { fail(http.StatusNotFound, format+" not found", a...) }

type call struct {
	s     *Service
	w     http.ResponseWriter
	r     *http.Request
	token auth.Token
	actor string
	now   time.Time
}

func (c *call) ctx() context.Context { return c.r.Context() }

func (c *call) path(name string) string { return c.r.PathValue(name) }

func (s *Service) handle(mux *http.ServeMux, pattern, permission string, fn func(c *call)) {
	method, path, _ := strings.Cut(pattern, " ")
	s.routes = append(s.routes, Route{method, path, permission})
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		t, ok := s.Auth.Authenticate(r)
		if !ok {
			w.Header().Set("WWW-Authenticate", `Bearer realm="kaldera"`)
			writeError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		allowed, err := s.Authz.CheckToken(r.Context(), t, permission, platformName)
		switch {
		case errors.Is(err, authz.ErrUnavailable):
			writeError(w, http.StatusServiceUnavailable, "authorization unavailable")
			return
		case err != nil:
			slog.Error("obslog: bad check", "permission", permission, "err", err)
		}
		if !allowed || err != nil {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		c := &call{s: s, w: w, r: r, token: t, actor: actorOf(t.Principal), now: s.now()}
		defer c.recover()
		fn(c)
	})
}

// actorOf is how people appear in the log and reports: by email. Other principals keep their kind (service:…).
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
	case handled:
	case *apiError:
		writeError(c.w, e.code, e.msg)
	case storeError:
		slog.Error("obslog: storage", "err", e.err, "method", c.r.Method, "path", c.r.URL.Path)
		writeError(c.w, http.StatusServiceUnavailable, "the obslog service's storage is unavailable")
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
	slog.Info("obslog: "+action, append(append([]any{"audit", true, "name", name}, c.token.AuditWho()...), attrs...)...)
}

// history adds a step to a report's append-only trail.
func (c *call) history(t tx, reportID, action, comment string) {
	id := newID("h")
	t.put(kHistory, id, &historyDoc{ID: id, ReportID: reportID, At: c.now, By: c.actor, Action: action, Comment: comment, Seq: time.Now().UnixNano()})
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

const maxBody = 1 << 20

// decode reads the body as a JSON object; an empty body is an empty object when optional.
func (c *call) decode(optional bool) map[string]any {
	b, err := io.ReadAll(http.MaxBytesReader(c.w, c.r.Body, maxBody))
	if err != nil {
		bad("the body is too large")
	}
	if len(strings.TrimSpace(string(b))) == 0 && optional {
		return map[string]any{}
	}
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		bad("the body must be a JSON object")
	}
	m, ok := v.(map[string]any)
	if !ok {
		bad("the body must be a JSON object")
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

// Routes registers every operation of the contract.
func (s *Service) Routes(mux *http.ServeMux) []Route {
	s.routes = nil
	s.postRoutes(mux)
	s.logRoutes(mux)
	s.reportRoutes(mux)
	s.templateRoutes(mux)
	s.boardRoutes(mux)
	return s.routes
}
