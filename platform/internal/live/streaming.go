package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// HealthWindow is the span of sessions the health figures cover.
const HealthWindow = 24 * time.Hour

// warmRoom tells whether the site has room for one more warm feed besides id.
func (s *Service) warmRoom(ctx context.Context, id, siteID string) (string, bool) {
	st, err := s.Store.Settings(ctx)
	if err != nil {
		return "settings unavailable", false
	}
	feeds, err := s.Store.List(ctx)
	if err != nil {
		return "feeds unavailable", false
	}
	n := 0
	for _, f := range feeds {
		if f.Warm && f.SiteID == siteID && f.ID != id {
			n++
		}
	}
	if n >= st.WarmPerSite {
		return fmt.Sprintf("this place already has %d always-on feeds, the most the live settings allow; turn one off first", n), false
	}
	return "", true
}

type feedHealth struct {
	ID           string     `json:"id"`
	Name         string     `json:"name"`
	Warm         bool       `json:"warm"`
	WarmHeld     bool       `json:"warm_held"`
	Kbps         *float64   `json:"kbps"`
	SubKbps      *float64   `json:"sub_kbps"`
	OfflineSince *time.Time `json:"offline_since"`
	Health
}

func rounded(r Rate, ok bool) *float64 {
	if !ok {
		return nil
	}
	v := math.Round(r.Kbps)
	return &v
}

// health: the feeds the caller manages, with their sessions over HealthWindow and the relay's view of them.
func (s *Service) health(w http.ResponseWriter, r *http.Request) {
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
	sessions, err := s.Store.Sessions(r.Context(), time.Now().Add(-HealthWindow))
	if err != nil {
		http.Error(w, "sessions unavailable", http.StatusServiceUnavailable)
		return
	}
	byFeed := map[string][]Session{}
	for _, x := range sessions {
		byFeed[x.FeedID] = append(byFeed[x.FeedID], x)
	}
	warm := warmSet(all, st.WarmPerSite)
	out := []feedHealth{}
	for i, f := range feeds {
		if !manage[i] {
			continue
		}
		h := feedHealth{ID: f.ID, Name: feedName(f.ID), Warm: f.Warm, WarmHeld: warm[f.ID], Health: Summarize(byFeed[f.ID])}
		h.Kbps = rounded(s.Monitor.Rate(f.Path()))
		if f.SubPath() != "" {
			h.SubKbps = rounded(s.Monitor.Rate(f.SubPath()))
		}
		if t, ok := s.Monitor.OfflineSince(f.ID); ok {
			h.OfflineSince = &t
		}
		out = append(out, h)
	}
	writeJSON(w, http.StatusOK, map[string]any{"window_hours": int(HealthWindow.Hours()), "offline_warn_minutes": st.OfflineWarnMinutes,
		"keyframe_limit_ms": KeyframeLimitMs, "feeds": out})
}

// offline: warm feeds without a picture for longer than the settings allow, for the health service.
func (s *Service) offline(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok || !s.permit(w, r, tok, authz.Request{Permission: "live.feeds.offline", Resource: platformName}) {
		return
	}
	st, err := s.Store.Settings(r.Context())
	if err != nil {
		http.Error(w, "settings unavailable", http.StatusServiceUnavailable)
		return
	}
	feeds, err := s.Store.List(r.Context())
	if err != nil {
		http.Error(w, "feeds unavailable", http.StatusServiceUnavailable)
		return
	}
	type offlineFeed struct {
		ID     string    `json:"id"`
		SiteID string    `json:"site_id"`
		Since  time.Time `json:"since"`
	}
	out := []offlineFeed{}
	limit := time.Duration(st.OfflineWarnMinutes) * time.Minute
	for _, f := range feeds {
		if t, ok := s.Monitor.OfflineSince(f.ID); ok && time.Since(t) >= limit {
			out = append(out, offlineFeed{ID: f.ID, SiteID: f.SiteID, Since: t})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"minutes": st.OfflineWarnMinutes, "feeds": out})
}

// report keeps one player session; anyone who may watch the feed may report on it.
func (s *Service) report(w http.ResponseWriter, r *http.Request) {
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
	if !s.permit(w, r, tok, authz.Request{Permission: "live.feeds.watch", Resource: feedName(id)}) {
		return
	}
	var x Session
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&x); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	if err := x.Check(); err != nil {
		http.Error(w, strings.TrimPrefix(err.Error(), ErrInvalid.Error()+": "), http.StatusBadRequest)
		return
	}
	x.FeedID, x.At = id, time.Now().UTC()
	if x.Warm = f.Warm; x.Warm {
		st, err := s.Store.Settings(r.Context())
		all, lerr := s.Store.List(r.Context())
		x.Warm = err == nil && lerr == nil && warmSet(all, st.WarmPerSite)[id]
	}
	if err := s.Store.AddSession(r.Context(), x); err != nil {
		slog.Warn("live: session not kept", "feed", feedName(id), "err", err)
		http.Error(w, "the session could not be kept", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) getSettings(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok || !s.permit(w, r, tok, authz.Request{Permission: "live.settings.read", Resource: platformName}) {
		return
	}
	st, err := s.Store.Settings(r.Context())
	if err != nil {
		http.Error(w, "settings unavailable", http.StatusServiceUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Service) putSettings(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok || !s.permit(w, r, tok, authz.Request{Permission: "live.settings.update", Resource: platformName}) {
		return
	}
	var st Settings
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&st); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	if err := st.Check(); err != nil {
		http.Error(w, strings.TrimPrefix(err.Error(), ErrInvalid.Error()+": "), http.StatusBadRequest)
		return
	}
	now := time.Now().UTC()
	st.UpdatedAt, st.UpdatedBy = &now, tok.Subject
	if err := s.Store.PutSettings(r.Context(), st); err != nil {
		http.Error(w, "the settings could not be saved", http.StatusInternalServerError)
		return
	}
	slog.Info("live: settings saved", "by", tok.Principal, "warm_per_site", st.WarmPerSite, "offline_warn_minutes", st.OfflineWarnMinutes,
		"page_sessions", st.PageSessions)
	if err := s.Sync(r.Context()); err != nil {
		slog.Warn("live: relay not in sync", "err", err)
	}
	writeJSON(w, http.StatusOK, st)
}
