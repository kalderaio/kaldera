// Package api is what every operation of a platform service does around its rules: authenticate the caller, check the
// permission on the platform, read a bounded body, answer in JSON, and record the change for the audit trail.
//
// Rules refuse a request by panicking with an Error (Bad, NotFound, Refuse, ...). A panic leaves the store's
// transaction, which rolls back, before Server.Handle answers it, so a refused request changes nothing. Any other panic
// goes on to the server's own recovery.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

// Platform is the resource name of the platform, which the services' permissions are checked on.
var Platform = resname.MustBuild("platform")

// Route is one operation: its method and path, and the permission it needs on the platform ("" for a public route,
// which verifies its caller itself).
type Route struct{ Method, Path, Permission string }

// Server registers a service's operations.
type Server struct {
	// Name is the service's, for logs.
	Name string
	// Title names it in "<Title>'s storage is unavailable".
	Title string
	Auth  *auth.Store
	Authz *authz.Authorizer
	Now   func() time.Time
	// StepUp are the patterns that also need a person's recent second factor.
	StepUp map[string]bool
	// MaxBody bounds a request's body in bytes; default 1 MiB.
	MaxBody int64
}

// Handle registers an operation that needs permission on the platform.
func (s Server) Handle(mux *http.ServeMux, pattern, permission string, fn func(*Call)) Route {
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		t, ok := s.Auth.Authenticate(r)
		if !ok {
			w.Header().Set("WWW-Authenticate", `Bearer realm="kaldera"`)
			apierr.Write(w, apierr.Unauthenticated, "unauthorized")
			return
		}
		if !s.allowed(w, r, t, permission) || (s.StepUp[pattern] && !auth.RequireRecentMFA(w, t)) {
			return
		}
		s.serve(&Call{W: w, R: r, Token: t, Actor: Person(t.Principal), Now: Clock(s.Now), server: s}, fn)
	})
	return NewRoute(pattern, permission)
}

// Public registers an operation without a token: fn verifies the caller, such as by a provider's signature.
func (s Server) Public(mux *http.ServeMux, pattern string, fn func(*Call)) Route {
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		s.serve(&Call{W: w, R: r, Actor: "system", Now: Clock(s.Now), server: s}, fn)
	})
	return NewRoute(pattern, "")
}

// NewRoute takes a pattern such as "GET /v1/tasks".
func NewRoute(pattern, permission string) Route {
	method, path, _ := strings.Cut(pattern, " ")
	return Route{method, path, permission}
}

func (s Server) allowed(w http.ResponseWriter, r *http.Request, t auth.Token, permission string) bool {
	ok, err := s.Authz.CheckToken(r.Context(), t, permission, Platform)
	if errors.Is(err, authz.ErrUnavailable) {
		apierr.Write(w, apierr.AuthorizationUnavailable, "authorization unavailable")
		return false
	}
	if err != nil {
		slog.Error(s.Name+": bad check", "permission", permission, "err", err)
	}
	if !ok || err != nil {
		apierr.Write(w, apierr.PermissionDenied, "forbidden")
		return false
	}
	return true
}

func (s Server) serve(c *Call, fn func(*Call)) {
	defer func() {
		switch e := recover().(type) {
		case nil:
		case *Error:
			apierr.WriteReply(c.W, e.Code, apierr.Reply{Error: e.Message, Field: e.Field, Details: e.Details})
		case docstore.Error:
			slog.Error(s.Name+": storage", "err", e.Err, "request_id", server.RequestID(c.Ctx()), "method", c.R.Method, "path", c.R.URL.Path)
			apierr.Write(c.W, apierr.StorageUnavailable, s.Title+"'s storage is unavailable")
		default:
			panic(e)
		}
	}()
	fn(c)
	for _, f := range c.after {
		f()
	}
}

// Call is one request and its caller, read from the token.
type Call struct {
	W     http.ResponseWriter
	R     *http.Request
	Token auth.Token
	// Actor is the caller as records name them: see Person.
	Actor string
	Now   time.Time

	server Server
	after  []func()
}

// Job is a Call for work the service does on its own, under its own name.
func (s Server) Job(ctx context.Context, actor string) *Call {
	return &Call{R: (&http.Request{}).WithContext(ctx), Actor: actor, Now: Clock(s.Now), server: s}
}

func (c *Call) Ctx() context.Context { return c.R.Context() }

func (c *Call) Path(name string) string { return c.R.PathValue(name) }

func (c *Call) Query(name string) string { return strings.TrimSpace(c.R.URL.Query().Get(name)) }

func (c *Call) Reply(status int, v any) { WriteJSON(c.W, status, v) }

// After runs f once the operation has succeeded.
func (c *Call) After(f func()) { c.after = append(c.after, f) }

// Can reports whether the caller also holds another permission on the platform. When that cannot be asked, they do not.
func (c *Call) Can(permission string) bool {
	ok, err := c.server.Authz.CheckToken(c.Ctx(), c.Token, permission, Platform)
	return ok && err == nil
}

// Audit records what the operation changed.
func (c *Call) Audit(action, name string, attrs ...any) {
	audittrail.Describe(c.Ctx(), name, attrs...)
	by := c.Token.Principal
	if by == "" {
		by = c.Actor
	}
	line := append([]any{"audit", true, "name", name}, auth.AuditWho(by, c.Token.Actor)...)
	slog.Info(c.server.Name+": "+action, append(line, attrs...)...)
}

// Person is how records name a principal: people by email, others with their kind (service:...).
func Person(principal string) string { return strings.TrimPrefix(principal, "user:") }

// Clock is now's time in UTC, or the system's when now is nil.
func Clock(now func() time.Time) time.Time {
	if now != nil {
		return now().UTC()
	}
	return time.Now().UTC()
}

func WriteJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if status != http.StatusNoContent && v != nil {
		_ = json.NewEncoder(w).Encode(v)
	}
}
