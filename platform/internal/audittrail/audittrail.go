// Package audittrail records every change a service makes for a caller and hands it to IAM, which keeps the platform's
// one audit trail. The server records each change by itself, so a new route needs nothing; contracts/openapi names the
// action (operationId) and the calls that change nothing worth keeping (x-audit).
//
//	AUDIT_URL         IAM's base URL; without it changes are only logged
//	AUDIT_TOKEN_FILE  the service token of service:audit-writer
package audittrail

import (
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Writer is the principal IAM takes entries from.
const Writer = "service:audit-writer"

// Entry is one change.
type Entry struct {
	// ID lets IAM keep an entry once however often it is sent.
	ID      string    `json:"id"`
	At      time.Time `json:"at"`
	Service string    `json:"service"`
	Actor   string    `json:"actor"`
	Via     string    `json:"via,omitempty"`
	Action  string    `json:"action"`
	Target  string    `json:"target"`
	Detail  string    `json:"detail,omitempty"`
}

// ActionName is the form of every action: resource.verb, such as catalogue.archive. Anything else about a change
// belongs in its detail.
var ActionName = regexp.MustCompile(`^[a-z][a-z0-9_]{0,59}(\.[a-z][a-z0-9_]{0,59}){1,2}$`)

// Unlisted is the action of a route that is not in the contracts; the detail then names the route.
const Unlisted = "other.change"

type Rule struct {
	Action string `json:"action,omitempty"`
	// Skip is none for a call that changes nothing worth keeping, people when only a person's call is kept.
	Skip string `json:"skip,omitempty"`
}

//go:embed actions_gen.json
var actionsJSON []byte

var actions = func() map[string]Rule {
	out := map[string]Rule{}
	if err := json.Unmarshal(actionsJSON, &out); err != nil {
		panic("audittrail: actions_gen.json: " + err.Error())
	}
	return out
}()

var param = regexp.MustCompile(`\{[^}]*\}`)

// ruleFor finds a route's rule; the device and ingest services share the platform contract.
func ruleFor(service, pattern string) Rule {
	route := param.ReplaceAllString(pattern, "{}")
	for _, contract := range []string{service, "platform"} {
		if r, ok := actions[contract+" "+route]; ok {
			return r
		}
	}
	return Rule{Action: Unlisted}
}

type noteKey struct{}

// note is what the handlers of one request tell the server about it.
type note struct {
	mu     sync.Mutex
	actor  string
	via    string
	target string
	detail string
	kept   bool
}

func noteOf(ctx context.Context) *note {
	n, _ := ctx.Value(noteKey{}).(*note)
	return n
}

// Identify names the verified caller of the request. The auth package calls it.
func Identify(ctx context.Context, principal, via string) {
	if n := noteOf(ctx); n != nil {
		n.mu.Lock()
		n.actor, n.via = principal, via
		n.mu.Unlock()
	}
}

// Describe names what the request changed, with details as slog-style pairs. They are shown to auditors, so never a secret.
func Describe(ctx context.Context, target string, attrs ...any) {
	n := noteOf(ctx)
	if n == nil {
		return
	}
	var parts []string
	for i := 0; i+1 < len(attrs); i += 2 {
		if s := fmt.Sprint(attrs[i+1]); s != "" {
			parts = append(parts, fmt.Sprintf("%v=%s", attrs[i], s))
		}
	}
	n.mu.Lock()
	n.target, n.detail = target, strings.Join(parts, " ")
	n.mu.Unlock()
}

// Unchanged says the request changed nothing after all, such as a dry run.
func Unchanged(ctx context.Context) {
	if n := noteOf(ctx); n != nil {
		n.mu.Lock()
		n.kept = true
		n.mu.Unlock()
	}
}

// Sink takes entries; Add never blocks a request.
type Sink interface{ Add(Entry) }

// Watch prepares a request whose change is to be recorded, and returns what to call with the answer's status and the
// route that matched. For a request that only reads it returns the request as it came.
func Watch(service string, sink Sink, r *http.Request) (*http.Request, func(status int, pattern string)) {
	switch r.Method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
	default:
		return r, func(int, string) {}
	}
	n := &note{}
	r = r.WithContext(context.WithValue(r.Context(), noteKey{}, n))
	return r, func(status int, pattern string) {
		n.mu.Lock()
		defer n.mu.Unlock()
		kind, _, _ := strings.Cut(n.actor, ":")
		if status >= 400 || pattern == "" || n.actor == "" || n.kept || kind == "device" {
			return
		}
		rule := ruleFor(service, pattern)
		if rule.Skip == "none" || rule.Skip == "people" && kind != "user" {
			return
		}
		e := Entry{ID: newID(), At: time.Now().UTC(), Service: service, Actor: n.actor, Via: n.via, Action: rule.Action, Target: n.target, Detail: n.detail}
		if rule.Action == Unlisted {
			e.Detail = strings.TrimSpace(pattern + " " + e.Detail)
		}
		if e.Target == "" {
			e.Target = r.URL.Path
			slog.Info(service+": "+e.Action, "audit", true, "name", e.Target, "by", e.Actor, "via", e.Via)
		}
		if sink != nil {
			sink.Add(e)
		}
	}
}

func newID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}
