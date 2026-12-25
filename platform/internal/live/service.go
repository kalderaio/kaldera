package live

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

type Service struct {
	Store  Store
	Sealer *Sealer
	Relay  *Relay
	Auth   *auth.Store
	Authz  *authz.Authorizer
	// Places tells which sites are restricted.
	Places *Places
	// HookKey must be in the hook's ?key=, so only the relay can call it.
	HookKey string
	Monitor Monitor
	syncMu  sync.Mutex
}

func (s *Service) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/feeds", s.list)
	mux.HandleFunc("GET /v1/feeds/health", s.health)
	mux.HandleFunc("GET /v1/feeds/offline", s.offline)
	mux.HandleFunc("PUT /v1/feeds/{id}", s.put)
	mux.HandleFunc("DELETE /v1/feeds/{id}", s.remove)
	mux.HandleFunc("POST /v1/feeds/{id}/sessions", s.report)
	mux.HandleFunc("GET /v1/settings", s.getSettings)
	mux.HandleFunc("PUT /v1/settings", s.putSettings)
	mux.HandleFunc("POST /v1/relay/auth", s.hook)
}

// GraceSeconds is how long a player keeps a session after its tile leaves view.
const GraceSeconds = 10

func (s *Service) Sync(ctx context.Context) error {
	s.syncMu.Lock()
	defer s.syncMu.Unlock()
	feeds, err := s.Store.List(ctx)
	if err != nil {
		return err
	}
	st, err := s.Store.Settings(ctx)
	if err != nil {
		return err
	}
	return s.Relay.Sync(ctx, feeds, warmSet(feeds, st.WarmPerSite), s.password)
}

// Sample polls the relay for bitrates and warm feeds without a picture.
func (s *Service) Sample(ctx context.Context) error {
	feeds, err := s.Store.List(ctx)
	if err != nil {
		return err
	}
	st, err := s.Store.Settings(ctx)
	if err != nil {
		return err
	}
	paths, relayErr := s.Relay.Paths(ctx)
	s.Monitor.Observe(time.Now(), paths, feeds, warmSet(feeds, st.WarmPerSite))
	return relayErr
}

// KeepSampling repeats Sample; the relay being down is logged by KeepSynced.
func (s *Service) KeepSampling(ctx context.Context, every time.Duration) {
	for {
		_ = s.Sample(ctx)
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
	}
}

// KeepSynced repeats so a restarted relay gets its paths back.
func (s *Service) KeepSynced(ctx context.Context, every time.Duration) {
	for {
		if err := s.Sync(ctx); err != nil && ctx.Err() == nil {
			slog.Warn("live: relay not in sync", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
	}
}

func (s *Service) password(f Feed) (string, error) {
	if len(f.Password) == 0 {
		return "", nil
	}
	return s.Sealer.Open(f.Password)
}

type streamState struct {
	Ready   bool       `json:"ready"` // a feed pulled on demand is ready only while someone watches
	Viewers int        `json:"viewers"`
	Since   *time.Time `json:"since,omitempty"`
	// Kbps is the incoming bitrate last measured while the relay pulled the stream.
	Kbps *float64 `json:"kbps,omitempty"`
}

type feedState struct {
	streamState
	Sub *streamState `json:"sub,omitempty"`
}

type feedOut struct {
	Name    string     `json:"name"`
	ID      string     `json:"id"`
	SiteID  string     `json:"site_id"`
	AssetID string     `json:"asset_id,omitempty"`
	Label   string     `json:"label"`
	Path    string     `json:"path"`
	SubPath string     `json:"sub_path,omitempty"`
	State   *feedState `json:"state"` // null when the relay cannot be reached
	Warm    bool       `json:"warm"`
	// WarmHeld is false for a warm feed over its site's limit, which is pulled on demand.
	WarmHeld bool   `json:"warm_held"`
	JitterMs int    `json:"jitter_ms"`
	HLS      bool   `json:"hls"`
	StillSID string `json:"still_sid,omitempty"`
	// For those who manage the feed only: the address can name internal hosts.
	SourceURL    string     `json:"source_url,omitempty"`
	SubSourceURL string     `json:"sub_source_url,omitempty"`
	Username     string     `json:"username,omitempty"`
	HasPassword  *bool      `json:"has_password,omitempty"`
	Transport    string     `json:"transport,omitempty"`
	UpdatedAt    *time.Time `json:"updated_at,omitempty"`
	UpdatedBy    string     `json:"updated_by,omitempty"`
}

func (s *Service) streamState(paths map[string]PathState, name string) streamState {
	p := paths[name]
	out := streamState{Ready: p.Ready, Viewers: len(p.Readers), Since: p.ReadyTime}
	if !p.Ready {
		out.Since = nil
	}
	if r, ok := s.Monitor.Rate(name); ok {
		k := math.Round(r.Kbps)
		out.Kbps = &k
	}
	return out
}

// visible are the feeds the caller may watch, with whether they may manage each.
func (s *Service) visible(w http.ResponseWriter, r *http.Request) ([]Feed, []bool, bool) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok {
		return nil, nil, false
	}
	doc, err := s.Places.Doc(r.Context(), bearer(r))
	if err != nil {
		http.Error(w, "the registry could not be reached", http.StatusBadGateway)
		return nil, nil, false
	}
	feeds, err := s.Store.List(r.Context())
	if err != nil {
		http.Error(w, "feeds unavailable", http.StatusServiceUnavailable)
		return nil, nil, false
	}
	var reqs []authz.Request
	for _, f := range feeds {
		reqs = append(reqs, watchRequests(f)...)
		reqs = append(reqs, authz.Request{Permission: "live.feeds.manage", Resource: feedName(f.ID)})
	}
	allowed, err := s.Authz.BatchCheckToken(r.Context(), tok, reqs)
	if err != nil {
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return nil, nil, false
	}
	var out []Feed
	var manage []bool
	for i, f := range feeds {
		ok := allowed[3*i : 3*i+3]
		if !ok[0] || restricted(doc, f.SiteID) && !ok[1] {
			continue
		}
		out = append(out, f)
		manage = append(manage, ok[2])
	}
	return out, manage, true
}

func (s *Service) list(w http.ResponseWriter, r *http.Request) {
	feeds, manage, ok := s.visible(w, r)
	if !ok {
		return
	}
	st, err := s.Store.Settings(r.Context())
	if err != nil {
		http.Error(w, "settings unavailable", http.StatusServiceUnavailable)
		return
	}
	all, err := s.Store.List(r.Context())
	if err != nil {
		http.Error(w, "feeds unavailable", http.StatusServiceUnavailable)
		return
	}
	warm := warmSet(all, st.WarmPerSite)
	paths, relayErr := s.Relay.Paths(r.Context())
	out := []feedOut{}
	for i, f := range feeds {
		o := feedOut{Name: feedName(f.ID), ID: f.ID, SiteID: f.SiteID, AssetID: f.AssetID, Label: f.Label, Path: f.Path(), SubPath: f.SubPath(),
			Warm: f.Warm, WarmHeld: warm[f.ID], JitterMs: f.JitterMs, HLS: f.HLS, StillSID: f.StillSID}
		if relayErr == nil {
			fs := feedState{streamState: s.streamState(paths, f.Path())}
			if f.SubPath() != "" {
				sub := s.streamState(paths, f.SubPath())
				fs.Sub = &sub
			}
			o.State = &fs
		}
		if manage[i] {
			has := len(f.Password) > 0
			at := f.UpdatedAt
			o.SourceURL, o.SubSourceURL, o.Username, o.HasPassword, o.Transport, o.UpdatedAt, o.UpdatedBy = f.SourceURL, f.SubSourceURL, f.Username, &has, transport(f.Transport), &at, f.UpdatedBy
		}
		out = append(out, o)
	}
	resp := map[string]any{"feeds": out, "relay": "ok", "player": map[string]int{"page_sessions": st.PageSessions, "grace_seconds": GraceSeconds}}
	if relayErr != nil {
		resp["relay"] = "unreachable"
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Service) put(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok {
		return
	}
	id := r.PathValue("id")
	var in Input
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	in.Label = strings.TrimSpace(in.Label)
	in.SourceURL = strings.TrimSpace(in.SourceURL)
	in.SubSourceURL = strings.TrimSpace(in.SubSourceURL)
	in.StillSID = strings.TrimSpace(in.StillSID)
	if err := Check(id, in); err != nil {
		http.Error(w, strings.TrimPrefix(err.Error(), ErrInvalid.Error()+": "), http.StatusBadRequest)
		return
	}
	old, err := s.Store.Get(r.Context(), id)
	if err != nil && !errors.Is(err, ErrNotFound) {
		http.Error(w, "feeds unavailable", http.StatusServiceUnavailable)
		return
	}
	// A new feed, or one moved to another site, is created in its site; an existing one is managed on itself.
	var need []authz.Request
	if err == nil {
		need = append(need, authz.Request{Permission: "live.feeds.manage", Resource: feedName(id)})
	}
	if err != nil || old.SiteID != in.SiteID {
		need = append(need, authz.Request{Permission: "live.feeds.create", Resource: siteName(in.SiteID)})
	}
	if !s.permit(w, r, tok, need...) {
		return
	}
	doc, err := s.Places.Doc(r.Context(), bearer(r))
	if err != nil {
		http.Error(w, "the registry could not be reached", http.StatusBadGateway)
		return
	}
	site, ok := siteOf(doc, in.SiteID)
	if !ok || site.Retired() {
		http.Error(w, "no such place, or it is retired", http.StatusBadRequest)
		return
	}
	if in.AssetID != "" {
		a, ok := assetOf(doc, in.AssetID)
		if !ok || a.Kind != "camera" || a.SiteID != in.SiteID {
			http.Error(w, "the asset must be a camera installed at that place", http.StatusBadRequest)
			return
		}
	}
	jitter := DefaultJitterMs
	if in.JitterMs != nil {
		jitter = *in.JitterMs
	}
	if in.Warm && !old.Warm || in.Warm && old.SiteID != in.SiteID {
		if msg, ok := s.warmRoom(r.Context(), id, in.SiteID); !ok {
			http.Error(w, msg, http.StatusConflict)
			return
		}
	}
	f := Feed{ID: id, SiteID: in.SiteID, AssetID: in.AssetID, Label: in.Label, SourceURL: in.SourceURL, Username: in.Username,
		Transport: transport(in.Transport), UpdatedAt: time.Now().UTC(), UpdatedBy: tok.Subject, Password: old.Password,
		SubSourceURL: in.SubSourceURL, Warm: in.Warm, JitterMs: jitter, HLS: in.HLS, StillSID: in.StillSID}
	if in.Password != nil {
		f.Password = nil
		if *in.Password != "" {
			if f.Password, err = s.Sealer.Seal(*in.Password); err != nil {
				http.Error(w, "the password could not be stored", http.StatusInternalServerError)
				return
			}
		}
	}
	if err := s.Store.Put(r.Context(), f); err != nil {
		http.Error(w, "the feed could not be saved", http.StatusInternalServerError)
		return
	}
	s.relate(r.Context(), f, false)
	slog.Info("live: feed saved", "name", feedName(id), "site", siteName(f.SiteID), "by", tok.Principal, "password_changed", in.Password != nil, "warm", f.Warm)
	s.respondSynced(w, r, map[string]any{"name": feedName(id), "id": id})
}

func (s *Service) remove(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok {
		return
	}
	id := r.PathValue("id")
	f, err := s.Store.Get(r.Context(), id)
	if errors.Is(err, ErrNotFound) {
		http.Error(w, "no such feed", http.StatusNotFound)
		return
	} else if err != nil {
		http.Error(w, "feeds unavailable", http.StatusServiceUnavailable)
		return
	}
	if !s.permit(w, r, tok, authz.Request{Permission: "live.feeds.manage", Resource: feedName(id)}) {
		return
	}
	if err := s.Store.Delete(r.Context(), id); errors.Is(err, ErrNotFound) {
		http.Error(w, "no such feed", http.StatusNotFound)
		return
	} else if err != nil {
		http.Error(w, "the feed could not be removed", http.StatusInternalServerError)
		return
	}
	s.relate(r.Context(), f, true)
	slog.Info("live: feed removed", "name", feedName(id), "by", tok.Principal)
	s.respondSynced(w, r, map[string]any{"name": feedName(id), "id": id})
}

// respondSynced: an unreachable relay does not undo the change; it is retried every minute.
func (s *Service) respondSynced(w http.ResponseWriter, r *http.Request, body map[string]any) {
	if err := s.Sync(r.Context()); err != nil {
		slog.Warn("live: relay not in sync", "err", err)
		body["relay_error"] = "saved, but the relay could not be updated yet; it is retried every minute"
	}
	writeJSON(w, http.StatusOK, body)
}

type hookRequest struct {
	User     string `json:"user"`
	Password string `json:"password"`
	Token    string `json:"token"`
	IP       string `json:"ip"`
	Action   string `json:"action"`
	Path     string `json:"path"`
	Protocol string `json:"protocol"`
}

func (s *Service) hook(w http.ResponseWriter, r *http.Request) {
	if s.HookKey == "" || subtle.ConstantTimeCompare([]byte(r.URL.Query().Get("key")), []byte(s.HookKey)) != 1 {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	var q hookRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&q); err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	allow, why := s.decide(r.Context(), q)
	if !allow {
		slog.Info("live: refused", "action", q.Action, "path", q.Path, "protocol", q.Protocol, "ip", q.IP, "why", why)
		http.Error(w, why, http.StatusUnauthorized)
		return
	}
	w.WriteHeader(http.StatusOK)
}

func (s *Service) decide(ctx context.Context, q hookRequest) (bool, string) {
	if s.Relay.User != "" && q.User == s.Relay.User && subtle.ConstantTimeCompare([]byte(q.Password), []byte(s.Relay.Password)) == 1 {
		return true, ""
	}
	id, _, ok := feedOfPath(q.Path)
	if q.Action != "read" || !ok {
		return false, "only watching a live feed is allowed"
	}
	raw := q.Token
	if raw == "" {
		raw = q.Password // some players send the token as the password
	}
	tok, ok := s.Auth.Verify(raw)
	if !ok {
		return false, "not signed in"
	}
	f, err := s.Store.Get(ctx, id)
	if err != nil {
		return false, "no such feed"
	}
	if q.Protocol == "hls" && !f.HLS {
		return false, "HLS is not allowed for this feed"
	}
	doc, err := s.Places.Doc(ctx, raw)
	if err != nil {
		return false, fmt.Sprintf("registry: %v", err)
	}
	allowed, err := s.Authz.BatchCheckToken(ctx, tok, watchRequests(f))
	if err != nil {
		return false, "authorization unavailable"
	}
	if !allowed[0] || restricted(doc, f.SiteID) && !allowed[1] {
		return false, "not allowed to watch this feed"
	}
	return true, ""
}

// bearer is passed on to the registry, which answers with the sites the caller may see.
func bearer(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if t, ok := strings.CutPrefix(h, "Bearer "); ok {
		return strings.TrimSpace(t)
	}
	return ""
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
