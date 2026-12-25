// Package authz decides who may do what, through the authorization model in OpenFGA.
//
// A service checks a named permission (<service>.<resource>.<verb>, from contracts/authz/permissions.yaml) for a
// principal on a resource's full name; the table maps the permission to a relation on the resource's type in the
// model. Answers are cached for a few seconds. When OpenFGA cannot be reached, every check is denied.
//
// A token exchanged for an app is narrowed: the *Token methods, Allowed and Require pass only permissions the app
// declared, even when the person holds more. First-party apps' declarations are compiled in (Apps); external apps
// registered in IAM at runtime are fetched from it (WithExternalApps) and trusted for ExternalAppsTTL.
//
// Environment, read by FromEnv:
//
//	AUTHZ_URL     OpenFGA's HTTP address, e.g. http://localhost:18060
//	AUTHZ_STORE   the store's name (default kaldera)
//	AUTHZ_TOKEN_FILE  OpenFGA's pre-shared key, when it requires one
//	AUTHZ_APPS_URL    IAM's base URL, to narrow tokens of external apps; without it they are refused
//	AUTHZ_APPS_TOKEN_FILE  the service token AUTHZ_APPS_URL is asked with
package authz

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
)

//go:embed permissions.json
var permissionsJSON []byte

type Permission struct {
	Type          string `json:"type,omitempty"`
	Relation      string `json:"relation,omitempty"`
	Authenticated bool   `json:"authenticated,omitempty"`
	// Delegable is false for a permission only first-party code may use; nil means true.
	Delegable *bool `json:"delegable,omitempty"`
}

// IsDelegable reports whether an external app may declare the permission.
func (p Permission) IsDelegable() bool { return p.Delegable == nil || *p.Delegable }

// Delegable reports whether permission exists and an external app may declare it.
func Delegable(permission string) bool {
	p, ok := Permissions[permission]
	return ok && p.IsDelegable()
}

// Permissions is the permissions table compiled into this binary.
var Permissions = func() map[string]Permission {
	var m map[string]Permission
	if err := json.Unmarshal(permissionsJSON, &m); err != nil {
		panic(err)
	}
	return m
}()

const CacheTTL = 10 * time.Second

const DefaultStore = "kaldera"

// Platform is the object every resource is ultimately contained in.
const Platform = "platform:kaldera"

var (
	ErrUnknownPermission = errors.New("authz: unknown permission")
	ErrWrongResource     = errors.New("authz: the permission does not apply to this resource")
)

type Authorizer struct {
	backend  Backend
	model    *Model
	apps     appSet
	external *externalApps
	ttl      time.Duration
	now      func() time.Time

	mu    sync.Mutex
	cache map[cacheKey]cached

	checks, denied, failures, hits atomic.Int64
}

type cacheKey struct{ user, relation, object string }

type cached struct {
	allowed bool
	at      time.Time
}

const maxCache = 50000

func New(b Backend) *Authorizer {
	return &Authorizer{backend: b, model: DefaultModel, apps: defaultApps, ttl: CacheTTL, now: time.Now, cache: map[cacheKey]cached{}}
}

func FromEnv() (*Authorizer, error) {
	u := os.Getenv("AUTHZ_URL")
	if u == "" {
		return nil, errors.New("authz: AUTHZ_URL is required")
	}
	store := os.Getenv("AUTHZ_STORE")
	if store == "" {
		store = DefaultStore
	}
	token := ""
	if f := os.Getenv("AUTHZ_TOKEN_FILE"); f != "" {
		b, err := os.ReadFile(f)
		if err != nil {
			return nil, fmt.Errorf("authz: read token: %w", err)
		}
		token = strings.TrimSpace(string(b))
	}
	a := New(NewClient(u, store, token))
	if apps := os.Getenv("AUTHZ_APPS_URL"); apps != "" {
		a.WithExternalApps(IAMApps{URL: apps, TokenFile: os.Getenv("AUTHZ_APPS_TOKEN_FILE")}, 0)
	}
	return a, nil
}

func (a *Authorizer) Backend() Backend { return a.backend }

func (a *Authorizer) Model() *Model { return a.model }

// Ready reports whether checks can be answered, for a service's readiness probe.
func (a *Authorizer) Ready(ctx context.Context) error { return a.backend.Ready(ctx) }

// Stats returns the number of checks, denials, failures (denied because OpenFGA failed) and cached answers.
func (a *Authorizer) Stats() (checks, denied, failures, cacheHits int64) {
	return a.checks.Load(), a.denied.Load(), a.failures.Load(), a.hits.Load()
}

// Query resolves a permission on a resource to the relation and object to check. The resource is a full name.
func (a *Authorizer) Query(principal, permission, resource string) (Query, error) {
	p, ok := Permissions[permission]
	if !ok {
		return Query{}, fmt.Errorf("%w %q", ErrUnknownPermission, permission)
	}
	if p.Authenticated {
		return Query{User: principal}, nil
	}
	obj, err := resname.Object(resource)
	if err != nil {
		return Query{}, err
	}
	typ, _ := SplitObject(obj)
	if p.Type != "*" && p.Type != typ || p.Relation != "self" && !a.model.HasRelation(typ, p.Relation) {
		return Query{}, fmt.Errorf("%w: %s on %s", ErrWrongResource, permission, resource)
	}
	return Query{User: principal, Relation: p.Relation, Object: obj}, nil
}

// Check reports whether principal holds permission on resource (a full name). An error means the answer is no.
func (a *Authorizer) Check(ctx context.Context, principal, permission, resource string) (bool, error) {
	q, err := a.Query(principal, permission, resource)
	if err != nil {
		return false, err
	}
	out, err := a.checkQueries(ctx, []Query{q})
	if err != nil {
		return false, err
	}
	return out[0], nil
}

type Request struct {
	Permission string `json:"permission"`
	Resource   string `json:"resource"`
}

// BatchCheck answers several requests for one principal. A request that cannot apply (an unknown permission, a
// resource of another type) is false; err is set only when the authorization service failed, and then all are false.
func (a *Authorizer) BatchCheck(ctx context.Context, principal string, reqs []Request) ([]bool, error) {
	out := make([]bool, len(reqs))
	var qs []Query
	var idx []int
	for i, r := range reqs {
		q, err := a.Query(principal, r.Permission, r.Resource)
		if err != nil {
			continue
		}
		qs = append(qs, q)
		idx = append(idx, i)
	}
	res, err := a.checkQueries(ctx, qs)
	if err != nil {
		return make([]bool, len(reqs)), err
	}
	for j, i := range idx {
		out[i] = res[j]
	}
	return out, nil
}

// CheckRelation checks a relation directly, for the services that manage relationships.
func (a *Authorizer) CheckRelation(ctx context.Context, user, relation, object string) (bool, error) {
	out, err := a.checkQueries(ctx, []Query{{User: user, Relation: relation, Object: object}})
	if err != nil {
		return false, err
	}
	return out[0], nil
}

func (a *Authorizer) checkQueries(ctx context.Context, qs []Query) ([]bool, error) {
	out := make([]bool, len(qs))
	var ask []Query
	var idx []int
	now := a.now()
	a.mu.Lock()
	for i, q := range qs {
		a.checks.Add(1)
		switch {
		case q.User == "":
		case q.Relation == "":
			out[i] = true
		case q.Relation == "self":
			out[i] = q.User == q.Object
		default:
			if c, ok := a.cache[cacheKey{q.User, q.Relation, q.Object}]; ok && now.Sub(c.at) < a.ttl {
				out[i] = c.allowed
				a.hits.Add(1)
				continue
			}
			ask = append(ask, q)
			idx = append(idx, i)
		}
	}
	a.mu.Unlock()
	if len(ask) > 0 {
		var res []bool
		var err error
		if len(ask) == 1 {
			var ok bool
			ok, err = a.backend.Check(ctx, ask[0])
			res = []bool{ok}
		} else {
			res, err = a.backend.BatchCheck(ctx, ask)
		}
		if err != nil {
			a.failures.Add(int64(len(ask)))
			a.denied.Add(int64(len(qs)))
			slog.Warn("authz: check failed; denying", "err", err, "user", ask[0].User, "relation", ask[0].Relation, "object", ask[0].Object)
			return make([]bool, len(qs)), err
		}
		a.mu.Lock()
		if len(a.cache) > maxCache {
			a.cache = map[cacheKey]cached{}
		}
		for j, i := range idx {
			out[i] = res[j]
			a.cache[cacheKey{ask[j].User, ask[j].Relation, ask[j].Object}] = cached{res[j], now}
		}
		a.mu.Unlock()
	}
	for _, ok := range out {
		if !ok {
			a.denied.Add(1)
		}
	}
	return out, nil
}

// ListObjects returns the ids of the objects of the permission's type on which principal holds it, such as the
// catalogues one may read.
func (a *Authorizer) ListObjects(ctx context.Context, principal, permission string) ([]string, error) {
	p, ok := Permissions[permission]
	if !ok {
		return nil, fmt.Errorf("%w %q", ErrUnknownPermission, permission)
	}
	if p.Authenticated || p.Type == "*" || p.Relation == "self" {
		return nil, fmt.Errorf("%w: %s lists no objects", ErrWrongResource, permission)
	}
	objs, err := a.backend.ListObjects(ctx, principal, p.Relation, p.Type)
	if err != nil {
		a.failures.Add(1)
		slog.Warn("authz: list failed; denying", "err", err, "user", principal, "permission", permission)
		return nil, err
	}
	ids := make([]string, 0, len(objs))
	for _, o := range objs {
		if _, id := SplitObject(o); id != "" {
			ids = append(ids, id)
		}
	}
	return ids, nil
}

// Write changes relationships and forgets cached answers, so the writer sees its change at once. Other replicas see
// it within CacheTTL.
func (a *Authorizer) Write(ctx context.Context, writes, deletes []Tuple) error {
	err := a.backend.Write(ctx, writes, deletes)
	a.Forget()
	return err
}

func (a *Authorizer) Forget() {
	a.mu.Lock()
	a.cache = map[cacheKey]cached{}
	a.mu.Unlock()
}

// Allowed reports whether the token's principal holds permission on resource, within what the token's app
// declared; failures are logged and deny.
func (a *Authorizer) Allowed(ctx context.Context, t auth.Token, permission, resource string) bool {
	ok, err := a.CheckToken(ctx, t, permission, resource)
	if err != nil && !errors.Is(err, ErrUnavailable) {
		slog.Error("authz: bad check", "permission", permission, "resource", resource, "err", err)
	}
	return ok && err == nil
}

// Require authenticates the request and checks permission on resource, within what the token's app declared. It
// writes 401, 403 or (when the authorization service is unavailable) 503, and returns false on failure.
func (a *Authorizer) Require(w http.ResponseWriter, r *http.Request, store *auth.Store, permission, resource string) (auth.Token, bool) {
	t, ok := store.Require(w, r, func(auth.Token) bool { return true })
	if !ok {
		return t, false
	}
	allowed, err := a.CheckToken(r.Context(), t, permission, resource)
	switch {
	case errors.Is(err, ErrUnavailable):
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return auth.Token{}, false
	case err != nil:
		slog.Error("authz: bad check", "permission", permission, "resource", resource, "err", err)
		http.Error(w, "forbidden", http.StatusForbidden)
		return auth.Token{}, false
	case !allowed:
		http.Error(w, "forbidden", http.StatusForbidden)
		return auth.Token{}, false
	}
	return t, true
}
