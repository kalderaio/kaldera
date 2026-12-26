// Package lahar watches the rivers that drain a volcano for lahars: rain over their catchments against
// thresholds, flow detectors along them, the alarm state of each river, flow detections and their review, and the
// log of past lahars. contracts/openapi/lahar.yaml is its contract.
package lahar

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
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

var platformName = resname.MustBuild("platform")

type Service struct {
	Store Store
	Auth  *auth.Store
	Authz *authz.Authorizer
	Now   func() time.Time
	// SeasonStartMonth is the month (1–12) a rainy season starts in; lahars are counted per season.
	SeasonStartMonth int

	routes []Route
}

type Route struct{ Method, Path, Permission string }

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

func (s *Service) seasonStart() int {
	if s.SeasonStartMonth < 1 || s.SeasonStartMonth > 12 {
		return 1
	}
	return s.SeasonStartMonth
}

// apiError is a refused request; rules panic with one and the handler answers with it after rolling back.
type apiError struct {
	code int
	msg  string
}

func (e *apiError) Error() string { return e.msg }

func fail(code int, msg string) { panic(&apiError{code, msg}) }

func bad(format string, a ...any) { fail(http.StatusBadRequest, fmt.Sprintf(format, a...)) }

func conflict(format string, a ...any) { fail(http.StatusConflict, fmt.Sprintf(format, a...)) }

func notFound(what, id string) { fail(http.StatusNotFound, what+" "+id+" not found") }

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

func (c *call) query(name string) string { return strings.TrimSpace(c.r.URL.Query().Get(name)) }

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
	allowed, err := s.Authz.CheckToken(r.Context(), t, permission, platformName)
	switch {
	case errors.Is(err, authz.ErrUnavailable):
		writeError(w, http.StatusServiceUnavailable, "authorization unavailable")
		return nil, false
	case err != nil:
		slog.Error("lahar: bad check", "permission", permission, "err", err)
	}
	if !allowed || err != nil {
		writeError(w, http.StatusForbidden, "forbidden")
		return nil, false
	}
	return &call{s: s, w: w, r: r, token: t, actor: actorOf(t.Principal), now: s.now()}, true
}

// actorOf: people appear in the records by email; other principals keep their kind (service:…).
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
		slog.Error("lahar: storage", "err", e.err, "method", c.r.Method, "path", c.r.URL.Path)
		writeError(c.w, http.StatusServiceUnavailable, "the lahar service's storage is unavailable")
	default:
		panic(v)
	}
}

func (c *call) read(fn func(t tx)) { run(c.ctx(), c.s.Store.Read, fn) }

func (c *call) write(fn func(t tx)) { run(c.ctx(), c.s.Store.Write, fn) }

func run(ctx context.Context, through func(context.Context, func(tx) error) error, fn func(t tx)) {
	err := through(ctx, func(t tx) error {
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
	slog.Info("lahar: "+action, append(append([]any{"audit", true, "name", name}, c.token.AuditWho()...), attrs...)...)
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

const maxBody = 4 << 20

// body reads the request as a JSON object; an empty body is an empty object when optional.
func (c *call) body(optional bool) obj {
	b, err := io.ReadAll(http.MaxBytesReader(c.w, c.r.Body, maxBody))
	if err != nil {
		fail(http.StatusRequestEntityTooLarge, "the body is too large")
	}
	if len(strings.TrimSpace(string(b))) == 0 && optional {
		return obj{}
	}
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		bad("the body must be a JSON object")
	}
	return asObj(v, "the body")
}

type obj map[string]any

func asObj(v any, what string) obj {
	m, ok := v.(map[string]any)
	if !ok {
		bad("%s must be a JSON object", what)
	}
	return m
}

func (b obj) has(key string) bool {
	_, ok := b[key]
	return ok
}

func (b obj) sub(key string) obj {
	v, ok := b[key]
	if !ok || v == nil {
		bad("%s is required", key)
	}
	return asObj(v, key)
}

// text reads a string field: nil when absent or null (an error when required), trimmed.
func (b obj) text(key string, maxLen int, required bool) *string {
	v, ok := b[key]
	if !ok || v == nil {
		if required {
			bad("%s is required", key)
		}
		return nil
	}
	s, ok := v.(string)
	if !ok {
		bad("%s must be text", key)
	}
	s = strings.TrimSpace(s)
	if required && s == "" {
		bad("%s is required", key)
	}
	if utf8.RuneCountInString(s) > maxLen {
		bad("%s must be at most %d characters", key, maxLen)
	}
	return &s
}

// optText is an optional reference: absent keeps cur, null or "" clears it.
func (b obj) optText(key string, maxLen int, cur *string) *string {
	if !b.has(key) {
		return cur
	}
	s := b.text(key, maxLen, false)
	if s == nil || *s == "" {
		return nil
	}
	return s
}

// number reads a numeric field in [lo, hi]: nil when absent or null (an error when required).
func (b obj) number(key string, lo, hi float64, required bool) *float64 {
	v, ok := b[key]
	if !ok || v == nil {
		if required {
			bad("%s is required", key)
		}
		return nil
	}
	f, ok := v.(float64)
	if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
		bad("%s must be a number", key)
	}
	if f < lo || f > hi {
		bad("%s must be between %s and %s", key, fnum(lo), fnum(hi))
	}
	return &f
}

// optNumber: absent keeps cur, null clears it.
func (b obj) optNumber(key string, lo, hi float64, cur *float64) *float64 {
	if !b.has(key) {
		return cur
	}
	return b.number(key, lo, hi, false)
}

func fnum(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

func (b obj) oneOf(key string, list []string, required bool) *string {
	v, ok := b[key]
	if !ok {
		if required {
			bad("%s is required", key)
		}
		return nil
	}
	s, _ := v.(string)
	if !slices.Contains(list, s) {
		bad("%s must be one of %s", key, strings.Join(list, ", "))
	}
	return &s
}

func (b obj) boolean(key string, cur bool) bool {
	v, ok := b[key]
	if !ok {
		return cur
	}
	x, ok := v.(bool)
	if !ok {
		bad("%s must be true or false", key)
	}
	return x
}

// time reads an RFC 3339 time no more than five minutes ahead.
func (c *call) time(b obj, key string, required bool) *time.Time {
	v, ok := b[key]
	if !ok || v == nil {
		if required {
			bad("%s is required", key)
		}
		return nil
	}
	s, _ := v.(string)
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		bad("%s must be an RFC 3339 time", key)
	}
	if t.After(c.now.Add(5 * time.Minute)) {
		bad("%s cannot be in the future", key)
	}
	t = t.UTC()
	return &t
}

func (b obj) strings(key string, maxN int) []string {
	v, ok := b[key]
	if !ok {
		return nil
	}
	arr, ok := v.([]any)
	if !ok || len(arr) > maxN {
		bad("%s must be a list of at most %d ids", key, maxN)
	}
	out := []string{}
	for _, x := range arr {
		s, ok := x.(string)
		if !ok {
			bad("%s must be a list of at most %d ids", key, maxN)
		}
		if !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

func (b obj) coords(key string, polygon bool) []Coord {
	v, ok := b[key]
	if !ok {
		return nil
	}
	msg := key + " must be a line of at least 2 [lon, lat] positions"
	minN := 2
	if polygon {
		msg = key + " must be a closed ring of at least 4 [lon, lat] positions"
		minN = 4
	}
	arr, ok := v.([]any)
	if !ok || len(arr) < minN || len(arr) > 5000 {
		bad("%s", msg)
	}
	out := make([]Coord, len(arr))
	for i, x := range arr {
		p, ok := x.([]any)
		if !ok || len(p) != 2 {
			bad("%s", msg)
		}
		lon, ok1 := p[0].(float64)
		lat, ok2 := p[1].(float64)
		if !ok1 || !ok2 || math.Abs(lon) > 180 || math.Abs(lat) > 90 {
			bad("%s", msg)
		}
		out[i] = Coord{lon, lat}
	}
	if polygon && out[0] != out[len(out)-1] {
		bad("%s must end where it starts", key)
	}
	return out
}

func (b obj) url(key string, cur *string) *string {
	if !b.has(key) {
		return cur
	}
	s := b.text(key, 500, false)
	if s == nil || *s == "" {
		return nil
	}
	u, err := url.Parse(*s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || strings.ContainsAny(*s, " \t\n") {
		bad("%s must be an http or https address", key)
	}
	return s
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

func itoa(i int) string { return strconv.Itoa(i) }

// Routes registers every operation of the contract.
func (s *Service) Routes(mux *http.ServeMux) []Route {
	s.routes = nil
	s.configRoutes(mux)
	s.dataRoutes(mux)
	s.alarmRoutes(mux)
	s.laharRoutes(mux)
	return s.routes
}
