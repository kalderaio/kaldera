package authz

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// ExternalAppsTTL bounds how long a service trusts its copy of the external apps registered in IAM: registering,
// changing, disabling or removing an app takes effect in every service within it. When IAM cannot be reached once
// the copy is older, every external app is denied until IAM answers again.
const ExternalAppsTTL = 30 * time.Second

// externalRetry is how long a failed fetch is remembered before IAM is asked again.
const externalRetry = 5 * time.Second

// ExternalAppSource lists the enabled external apps by id, with the permissions each was approved for.
type ExternalAppSource interface {
	ExternalApps(ctx context.Context) (map[string][]string, error)
}

type externalApps struct {
	src ExternalAppSource
	ttl time.Duration
	now func() time.Time

	fetching sync.Mutex
	snap     atomic.Pointer[externalSnap]
	fetches  atomic.Int64
}

type externalSnap struct {
	apps    appSet
	expires time.Time
}

// WithExternalApps makes the apps src lists usable as token audiences, beside the compiled ones; a compiled app's
// id always wins. src is asked at most once per ttl (ExternalAppsTTL when ttl is 0), and only when a token names an
// app that is not compiled in. It returns a.
func (a *Authorizer) WithExternalApps(src ExternalAppSource, ttl time.Duration) *Authorizer {
	if ttl <= 0 {
		ttl = ExternalAppsTTL
	}
	a.external = &externalApps{src: src, ttl: ttl, now: func() time.Time { return a.now() }}
	return a
}

// ForgetExternalApps drops the copy of the external apps, so the next lookup asks the source again.
func (a *Authorizer) ForgetExternalApps() {
	if a.external != nil {
		a.external.snap.Store(nil)
	}
}

// ExternalAppFetches returns how many times the external apps were fetched.
func (a *Authorizer) ExternalAppFetches() int64 {
	if a.external == nil {
		return 0
	}
	return a.external.fetches.Load()
}

func (e *externalApps) lookup(id string) (map[string]bool, bool) {
	if s := e.snap.Load(); s != nil && e.now().Before(s.expires) {
		set, ok := s.apps[id]
		return set, ok
	}
	e.fetching.Lock()
	defer e.fetching.Unlock()
	if s := e.snap.Load(); s != nil && e.now().Before(s.expires) {
		set, ok := s.apps[id]
		return set, ok
	}
	// The copy is as old as the moment the fetch started, so a change made during the fetch is still bounded.
	start := e.now()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	e.fetches.Add(1)
	apps, err := e.src.ExternalApps(ctx)
	if err != nil {
		slog.Warn("authz: external apps unavailable; denying them", "err", err)
		e.snap.Store(&externalSnap{apps: appSet{}, expires: start.Add(min(externalRetry, e.ttl))})
		return nil, false
	}
	s := &externalSnap{apps: newAppSet(nil), expires: start.Add(e.ttl)}
	for id, ps := range apps {
		s.apps[id] = map[string]bool{}
		for _, p := range ps {
			if Delegable(p) {
				s.apps[id][p] = true
			}
		}
	}
	e.snap.Store(s)
	set, ok := s.apps[id]
	return set, ok
}

// IAMApps fetches the enabled external apps from IAM's GET /v1/apps?kind=external, with a service token.
type IAMApps struct {
	// URL is IAM's base URL, such as http://iam.
	URL string
	// Token is the bearer token; TokenFile, when set, is read on every fetch instead, so a rotated token is used.
	Token     string
	TokenFile string
	Client    *http.Client
}

func (s IAMApps) ExternalApps(ctx context.Context) (map[string][]string, error) {
	tok := s.Token
	if s.TokenFile != "" {
		b, err := os.ReadFile(s.TokenFile)
		if err != nil {
			return nil, err
		}
		tok = strings.TrimSpace(string(b))
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(s.URL, "/")+"/v1/apps?kind=external", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	c := s.Client
	if c == nil {
		c = http.DefaultClient
	}
	resp, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("authz: IAM apps: %s", resp.Status)
	}
	var body struct {
		Apps []struct {
			ID          string   `json:"id"`
			Kind        string   `json:"kind"`
			Enabled     bool     `json:"enabled"`
			Permissions []string `json:"permissions"`
		} `json:"apps"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&body); err != nil {
		return nil, fmt.Errorf("authz: IAM apps: %w", err)
	}
	out := map[string][]string{}
	for _, a := range body.Apps {
		if a.Kind == "external" && a.Enabled {
			out[a.ID] = a.Permissions
		}
	}
	return out, nil
}
