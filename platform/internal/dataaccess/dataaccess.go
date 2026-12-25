// Package dataaccess answers which stations and streams a principal may read or write, cheaply enough for every
// request and every packet: one ListObjects per principal and permission per TTL, then set lookups.
package dataaccess

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// TTL is how long a principal's list is reused. A revoked grant stops data reads within it.
const TTL = time.Minute

// retryAfter is how soon a long-lived reader asks again after the authorization service failed.
const retryAfter = 5 * time.Second

// The deployment's ListObjects result limit (OPENFGA_LIST_OBJECTS_MAX_RESULTS); a list that long may be cut short.
const listLimit = 20000

const maxEntries = 20000

// Set holds object ids, such as stream ids. The zero Set is empty.
type Set map[string]struct{}

func (s Set) Has(id string) bool {
	_, ok := s[id]
	return ok
}

// StreamID is a stream's object id: its FDSN source identifier without the FDSN: prefix.
func StreamID(sid string) string { return strings.TrimPrefix(sid, "FDSN:") }

// ValidID reports whether id can be an object id in the authorization model.
func ValidID(id string) bool {
	return id != "" && len(id) <= 200 && !strings.ContainsAny(id, "/:#*? \t\r\n")
}

// Lists caches, per principal, the objects a permission covers.
type Lists struct {
	Authz *authz.Authorizer
	TTL   time.Duration
	Now   func() time.Time

	mu      sync.Mutex
	entries map[key]*entry
	calls   atomic.Int64
}

type key struct{ principal, typ, relation string }

type entry struct {
	done chan struct{}
	ids  Set
	err  error
	at   time.Time
}

func New(a *authz.Authorizer) *Lists { return &Lists{Authz: a} }

func (l *Lists) ttl() time.Duration {
	if l.TTL > 0 {
		return l.TTL
	}
	return TTL
}

func (l *Lists) now() time.Time {
	if l.Now != nil {
		return l.Now()
	}
	return time.Now()
}

// Calls returns how many ListObjects requests reached the authorization service.
func (l *Lists) Calls() int64 { return l.calls.Load() }

// Objects returns the ids of the objects of permission's type on which principal holds it. Concurrent callers for
// the same list share one request. An error means nothing is allowed.
func (l *Lists) Objects(ctx context.Context, principal, permission string) (Set, error) {
	set, _, err := l.objects(ctx, principal, permission)
	return set, err
}

// objects also returns when the list was fetched.
func (l *Lists) objects(ctx context.Context, principal, permission string) (Set, time.Time, error) {
	p, ok := authz.Permissions[permission]
	if !ok {
		return nil, time.Time{}, authz.ErrUnknownPermission
	}
	k := key{principal, p.Type, p.Relation}
	now := l.now()
	l.mu.Lock()
	if l.entries == nil {
		l.entries = map[key]*entry{}
	}
	if e, ok := l.entries[k]; ok {
		select {
		case <-e.done:
			if e.err == nil && now.Sub(e.at) < l.ttl() {
				l.mu.Unlock()
				return e.ids, e.at, nil
			}
		default:
			l.mu.Unlock()
			select {
			case <-e.done:
				return e.ids, e.at, e.err
			case <-ctx.Done():
				return nil, time.Time{}, ctx.Err()
			}
		}
	}
	e := &entry{done: make(chan struct{})}
	if len(l.entries) >= maxEntries {
		l.prune(now)
	}
	l.entries[k] = e
	l.mu.Unlock()

	// One caller giving up must not fail the others waiting for the same list.
	lctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	l.calls.Add(1)
	ids, err := l.Authz.ListObjects(lctx, principal, permission)
	if len(ids) >= listLimit {
		slog.Warn("dataaccess: the list may be cut short by the authorization service's limit", "principal", principal, "permission", permission, "objects", len(ids))
	}
	set := make(Set, len(ids))
	for _, id := range ids {
		set[id] = struct{}{}
	}
	if err != nil {
		set = nil
	}
	e.ids, e.err, e.at = set, err, now
	close(e.done)
	if err != nil {
		l.mu.Lock()
		if l.entries[k] == e {
			delete(l.entries, k)
		}
		l.mu.Unlock()
	}
	return set, now, err
}

func (l *Lists) prune(now time.Time) {
	for k, e := range l.entries {
		select {
		case <-e.done:
			if now.Sub(e.at) >= l.ttl() {
				delete(l.entries, k)
			}
		default:
		}
	}
	if len(l.entries) >= maxEntries {
		l.entries = map[key]*entry{}
	}
}

// ObjectsToken is Objects for the token's principal: nothing when the token's app did not declare permission.
func (l *Lists) ObjectsToken(ctx context.Context, t auth.Token, permission string) (Set, error) {
	if !l.Authz.AppAllows(t, permission) {
		if _, ok := authz.Permissions[permission]; !ok {
			return nil, authz.ErrUnknownPermission
		}
		return Set{}, nil
	}
	return l.Objects(ctx, t.Principal, permission)
}

// Require authenticates the request and returns the objects permission covers for its token (none when the
// token's app did not declare it). It writes 401, or 503 when the authorization service is unavailable, and
// returns false then.
func (l *Lists) Require(w http.ResponseWriter, r *http.Request, store *auth.Store, permission string) (auth.Token, Set, bool) {
	t, ok := store.Require(w, r, func(auth.Token) bool { return true })
	if !ok {
		return t, nil, false
	}
	set, err := l.ObjectsToken(r.Context(), t, permission)
	if err != nil {
		Unavailable(w, err)
		return auth.Token{}, nil, false
	}
	return t, set, true
}

// Unavailable answers a request whose permission could not be decided.
func Unavailable(w http.ResponseWriter, err error) {
	if errors.Is(err, authz.ErrUnavailable) {
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return
	}
	slog.Error("dataaccess: bad permission check", "err", err)
	http.Error(w, "forbidden", http.StatusForbidden)
}

// Check reports whether principal holds permission on the object with id of the permission's type, for one
// resource named by its id rather than its full name (a station or stream an upload names). Answers are cached by
// the Authorizer.
func (l *Lists) Check(ctx context.Context, principal, permission, id string) (bool, error) {
	p, ok := authz.Permissions[permission]
	if !ok || p.Authenticated || p.Type == "*" || p.Relation == "self" {
		return false, authz.ErrUnknownPermission
	}
	if !ValidID(id) {
		return false, nil
	}
	return l.Authz.CheckRelation(ctx, principal, p.Relation, p.Type+":"+id)
}

// CheckToken is Check for the token's principal, narrowed to what the token's app declared.
func (l *Lists) CheckToken(ctx context.Context, t auth.Token, permission, id string) (bool, error) {
	if !l.Authz.AppAllows(t, permission) {
		if _, ok := authz.Permissions[permission]; !ok {
			return false, authz.ErrUnknownPermission
		}
		return false, nil
	}
	return l.Check(ctx, t.Principal, permission, id)
}

// CheckManyToken is CheckMany for the token's principal, narrowed to what the token's app declared.
func (l *Lists) CheckManyToken(ctx context.Context, t auth.Token, permission string, ids []string) ([]bool, error) {
	if !l.Authz.AppAllows(t, permission) {
		if _, ok := authz.Permissions[permission]; !ok {
			return nil, authz.ErrUnknownPermission
		}
		return make([]bool, len(ids)), nil
	}
	return l.CheckMany(ctx, t.Principal, permission, ids)
}

// CheckMany is Check for several ids at once, asked in parallel. err is set when any answer could not be had.
func (l *Lists) CheckMany(ctx context.Context, principal, permission string, ids []string) ([]bool, error) {
	out := make([]bool, len(ids))
	errs := make([]error, len(ids))
	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup
	for i, id := range ids {
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer func() { <-sem; wg.Done() }()
			out[i], errs[i] = l.Check(ctx, principal, permission, id)
		}()
	}
	wg.Wait()
	if err := errors.Join(errs...); err != nil {
		return make([]bool, len(ids)), err
	}
	return out, nil
}

// LiveToken is Live for the token's principal, narrowed to what the token's app declared. The app is asked about
// on every read, so an app disabled during the session loses it within authz.ExternalAppsTTL.
func (l *Lists) LiveToken(ctx context.Context, t auth.Token, permission string) (func(id string) bool, error) {
	if _, ok := authz.Permissions[permission]; !ok {
		return nil, authz.ErrUnknownPermission
	}
	can, err := l.Live(ctx, t.Principal, permission)
	if err != nil {
		return nil, err
	}
	return func(id string) bool { return l.Authz.AppAllows(t, permission) && can(id) }, nil
}

// Live returns a reader for a long-lived session, such as a SeedLink connection: it reports whether principal may
// read the object with id, asking again every TTL so a revoked grant ends the session's access. It is safe for
// concurrent use. The first answer comes from Objects; its error is returned.
func (l *Lists) Live(ctx context.Context, principal, permission string) (func(id string) bool, error) {
	set, at, err := l.objects(ctx, principal, permission)
	if err != nil {
		return nil, err
	}
	type state struct {
		ids  Set
		next time.Time
	}
	var cur atomic.Pointer[state]
	var refreshing sync.Mutex
	cur.Store(&state{set, at.Add(l.ttl())})
	return func(id string) bool {
		s := cur.Load()
		if l.now().Before(s.next) {
			return s.ids.Has(id)
		}
		refreshing.Lock()
		defer refreshing.Unlock()
		if s = cur.Load(); l.now().Before(s.next) {
			return s.ids.Has(id)
		}
		set, at, err := l.objects(context.Background(), principal, permission)
		if err != nil {
			slog.Warn("dataaccess: session access could not be renewed; denying", "principal", principal, "err", err)
			cur.Store(&state{nil, l.now().Add(retryAfter)})
			return false
		}
		cur.Store(&state{set, at.Add(l.ttl())})
		return set.Has(id)
	}, nil
}
