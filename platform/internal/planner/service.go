// Package planner is the observatory's work plan: tasks, field survey plans with their approval, recurring
// maintenance of the registry's stations and equipment, the people work goes to, plan pages, and each person's
// views and notifications. contracts/openapi/planner.yaml is its contract.
package planner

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
	"time"
	"unicode/utf8"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// platformName is what every planner permission is checked on: the permissions are platform-wide.
var platformName = resname.MustBuild("platform")

type Service struct {
	Store Store
	Auth  *auth.Store
	Authz *authz.Authorizer
	// Registry checks the stations, places and equipment tasks and schedules name, and keeps the maintenance
	// record of visits. Nil: references are refused.
	Registry Registry
	// Directory lists the people who hold roles on the platform, for the people directory and for finding plan
	// reviewers. Nil: the directory is the planner's own.
	Directory Directory
	// Location is the time zone calendar days are counted in. Nil means UTC.
	Location *time.Location
	Now      func() time.Time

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

func (s *Service) today() string {
	loc := s.Location
	if loc == nil {
		loc = time.UTC
	}
	return dayOf(s.now().In(loc))
}

// apiError is a refused request. Validation panics with one, deep in the rules, and the handler answers with it
// after the transaction is rolled back; this keeps the rules as short as the contract that states them.
type apiError struct {
	code int
	msg  string
}

func fail(code int, msg string) { panic(&apiError{code, msg}) }

func bad(format string, a ...any) { fail(http.StatusBadRequest, fmt.Sprintf(format, a...)) }

func conflict(format string, a ...any) { fail(http.StatusConflict, fmt.Sprintf(format, a...)) }

func notFound(what string) { fail(http.StatusNotFound, what+" not found") }

// call is one request: the caller, read from its token, and the request's body.
type call struct {
	s     *Service
	w     http.ResponseWriter
	r     *http.Request
	token auth.Token
	actor string
	body  map[string]any
	now   time.Time
	today string
	// pending are the visits this request recorded, to add to the registry once they are committed.
	pending []pendingVisit
}

func (c *call) ctx() context.Context { return c.r.Context() }

func (c *call) path(name string) string { return c.r.PathValue(name) }

// handle registers a route that needs permission on the platform.
func (s *Service) handle(mux *http.ServeMux, pattern, permission string, fn func(c *call)) {
	method, path, _ := strings.Cut(pattern, " ")
	s.routes = append(s.routes, Route{method, path, permission})
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		c, ok := s.begin(w, r, permission)
		if !ok {
			return
		}
		defer c.recover()
		fn(c)
	})
}

func (s *Service) begin(w http.ResponseWriter, r *http.Request, permission string) (*call, bool) {
	t, ok := s.Auth.Authenticate(r)
	if !ok {
		w.Header().Set("WWW-Authenticate", `Bearer realm="kaldera"`)
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return nil, false
	}
	if !s.allowed(w, r.Context(), t, permission) {
		return nil, false
	}
	now := s.now()
	return &call{s: s, w: w, r: r, token: t, actor: actorOf(t.Principal), now: now, today: s.today()}, true
}

// allowed checks permission on the platform for the token, writing 403 or 503 when it does not pass.
func (s *Service) allowed(w http.ResponseWriter, ctx context.Context, t auth.Token, permission string) bool {
	ok, err := s.Authz.CheckToken(ctx, t, permission, platformName)
	switch {
	case errors.Is(err, authz.ErrUnavailable):
		writeError(w, http.StatusServiceUnavailable, "authorization unavailable")
		return false
	case err != nil:
		slog.Error("planner: bad check", "permission", permission, "err", err)
	}
	if !ok || err != nil {
		writeError(w, http.StatusForbidden, "forbidden")
		return false
	}
	return true
}

// can reports whether the caller also holds another permission, such as approving, for rules inside a route.
func (c *call) can(permission string) bool {
	ok, err := c.s.Authz.CheckToken(c.ctx(), c.token, permission, platformName)
	return ok && err == nil
}

// actorOf is how people appear in the planner: by email. Other principals keep their kind (service:…).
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
	var se storeError
	switch e := v.(type) {
	case *apiError:
		writeError(c.w, e.code, e.msg)
	case storeError:
		se = e
		slog.Error("planner: storage", "err", se.err, "method", c.r.Method, "path", c.r.URL.Path)
		writeError(c.w, http.StatusServiceUnavailable, "the planner's storage is unavailable")
	default:
		panic(v)
	}
}

// read and write run fn in a transaction; a storage failure becomes a 503, a refusal its own status.
func (c *call) read(fn func(t tx)) {
	c.run(c.s.Store.Read, fn)
}

func (c *call) write(fn func(t tx)) {
	c.run(c.s.Store.Write, func(t tx) {
		c.enrol(t)
		fn(t)
	})
}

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

// enrol adds a person to the directory the first time they change something, so the people who use the planner
// can be given work.
func (c *call) enrol(t tx) {
	if !strings.Contains(c.actor, "@") {
		return
	}
	if _, ok := getPerson(t, c.actor); !ok {
		t.put(kPeople, c.actor, newPerson(c.actor))
	}
}

func newPerson(email string) *Person {
	return &Person{Email: email, DisplayName: displayFromEmail(email), CapacityHours: 40, Absences: []Absence{}}
}

// displayFromEmail turns ana.putri@example.org into Ana Putri, until the person's name is known.
func displayFromEmail(email string) string {
	local, _, _ := strings.Cut(email, "@")
	words := strings.FieldsFunc(local, func(r rune) bool { return r == '.' || r == '_' || r == '-' })
	for i, w := range words {
		words[i] = strings.ToUpper(w[:1]) + w[1:]
	}
	return strings.Join(words, " ")
}

func (c *call) audit(action, name string, attrs ...any) {
	audittrail.Describe(c.r.Context(), name, attrs...)
	slog.Info("planner: "+action, append(append([]any{"audit", true, "name", name}, c.token.AuditWho()...), attrs...)...)
}

// feed records a change in the activity feed.
func (c *call) feed(t tx, e FeedEntry) {
	e.ID = newID("f")
	e.At = c.now
	e.By = c.actor
	t.put(kFeed, e.ID, &e)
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
	return asBody(v)
}

func asBody(v any) map[string]any {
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

// Field readers. Each returns whether the field was in the body; a wrong type or value is a 400 with the
// message the contract's clients show.

func onlyFields(b map[string]any, allowed ...string) {
	for k := range b {
		if !slices.Contains(allowed, k) {
			bad("unknown field %s", k)
		}
	}
}

func text(b map[string]any, key string, required bool, max int) (string, bool) {
	v, ok := b[key]
	if !ok {
		if required {
			bad("%s is required", key)
		}
		return "", false
	}
	s, isStr := v.(string)
	if !isStr {
		bad("%s must be a string", key)
	}
	s = strings.TrimSpace(s)
	if required && s == "" {
		bad("%s is required", key)
	}
	if max > 0 && utf8.RuneCountInString(s) > max {
		bad("%s is longer than %d characters", key, max)
	}
	return s, true
}

func oneOf(b map[string]any, key string, values []string) (string, bool) {
	v, ok := b[key]
	if !ok {
		return "", false
	}
	s, isStr := v.(string)
	if !isStr || !slices.Contains(values, s) {
		bad("%s must be one of %s", key, strings.Join(values, ", "))
	}
	return s, true
}

// day reads a calendar day; null or "" clears it.
func day(b map[string]any, key string) (*string, bool) {
	v, ok := b[key]
	if !ok {
		return nil, false
	}
	if v == nil || v == "" {
		return nil, true
	}
	s, isStr := v.(string)
	if !isStr || !isDay(s) {
		bad("%s must be a date (YYYY-MM-DD)", key)
	}
	return &s, true
}

func stringList(b map[string]any, key string) ([]string, bool) {
	v, ok := b[key]
	if !ok {
		return nil, false
	}
	arr, isArr := v.([]any)
	if !isArr {
		bad("%s must be a list of non-empty strings", key)
	}
	out := []string{}
	for _, x := range arr {
		s, isStr := x.(string)
		s = strings.TrimSpace(s)
		if !isStr || s == "" {
			bad("%s must be a list of non-empty strings", key)
		}
		if !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out, true
}

func number(b map[string]any, key string, lo, hi float64) (float64, bool) {
	v, ok := b[key]
	if !ok {
		return 0, false
	}
	f, isNum := v.(float64)
	if !isNum || math.IsNaN(f) || math.IsInf(f, 0) || f < lo || f > hi {
		bad("%s must be a number from %s to %s", key, fmtNum(lo), fmtNum(hi))
	}
	return f, true
}

func fmtNum(f float64) string {
	if f == math.Trunc(f) {
		return fmt.Sprintf("%d", int64(f))
	}
	return fmt.Sprintf("%g", f)
}

func boolean(b map[string]any, key string) (bool, bool) {
	v, ok := b[key]
	if !ok {
		return false, false
	}
	x, isBool := v.(bool)
	if !isBool {
		bad("%s must be true or false", key)
	}
	return x, true
}

func list(b map[string]any, key string, max int, what string) ([]map[string]any, bool) {
	v, ok := b[key]
	if !ok {
		return nil, false
	}
	arr, isArr := v.([]any)
	if !isArr || (max > 0 && len(arr) > max) {
		if max > 0 {
			bad("%s must be a list of at most %d %s", key, max, what)
		}
		bad("%s must be a list", key)
	}
	out := make([]map[string]any, len(arr))
	for i, x := range arr {
		out[i] = asBody(x)
	}
	return out, true
}

// idOr keeps an item's id from the body, or makes one for a new item.
func idOr(b map[string]any, prefix string) string {
	if s, ok := b["id"].(string); ok && s != "" {
		return s
	}
	return newID(prefix)
}

// checkPeople refuses emails that are not in the directory; the caller always is.
func (c *call) checkPeople(t tx, emails []string, key string) {
	var unknown []string
	for _, e := range emails {
		if e == c.actor {
			continue
		}
		if _, ok := getPerson(t, e); !ok {
			unknown = append(unknown, e)
		}
	}
	if len(unknown) > 0 {
		bad("%s: %s is not in the people directory", key, strings.Join(unknown, ", "))
	}
}

// notify tells people about a change, never the person who made it, and keeps each person's latest 500.
func (c *call) notify(t tx, to []string, n Notification) {
	seen := map[string]bool{}
	for _, email := range to {
		if email == "" || email == c.actor || seen[email] {
			continue
		}
		seen[email] = true
		x := n
		x.ID, x.To, x.At, x.By, x.Read = newID("n"), email, c.now, c.actor, false
		t.put(kNotifications, x.ID, &x)
		var old []*Notification
		t.list(kNotifications, query{where: map[string]string{"recipient": email}}, &old)
		if len(old) > 500 {
			ids := make([]string, 0, len(old)-500)
			for _, o := range old[500:] {
				ids = append(ids, o.ID)
			}
			t.del(kNotifications, ids...)
		}
	}
}

// Routes registers every operation of the contract.
func (s *Service) Routes(mux *http.ServeMux) []Route {
	s.routes = nil
	s.taskRoutes(mux)
	s.planRoutes(mux)
	s.maintenanceRoutes(mux)
	s.peopleRoutes(mux)
	s.docRoutes(mux)
	return s.routes
}
