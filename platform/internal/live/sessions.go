package live

import (
	"fmt"
	"math"
	"sort"
	"time"
)

// Settings are the live service's own operational settings.
type Settings struct {
	// WarmPerSite caps the feeds per site the relay keeps pulling while nobody watches.
	WarmPerSite int `json:"warm_per_site"`
	// OfflineWarnMinutes: a warm feed without a picture this long is a health incident.
	OfflineWarnMinutes int `json:"offline_warn_minutes"`
	// PageSessions caps the video sessions one console page holds, so a large grid cannot flood a radio link.
	PageSessions int        `json:"page_sessions"`
	UpdatedAt    *time.Time `json:"updated_at,omitempty"`
	UpdatedBy    string     `json:"updated_by,omitempty"`
}

func DefaultSettings() Settings {
	return Settings{WarmPerSite: 2, OfflineWarnMinutes: 10, PageSessions: 6}
}

func (s Settings) Check() error {
	switch {
	case s.WarmPerSite < 0 || s.WarmPerSite > 20:
		return fmt.Errorf("%w: warm feeds per site must be 0 to 20", ErrInvalid)
	case s.OfflineWarnMinutes < 1 || s.OfflineWarnMinutes > 1440:
		return fmt.Errorf("%w: the offline warning must be 1 to 1440 minutes", ErrInvalid)
	case s.PageSessions < 1 || s.PageSessions > 16:
		return fmt.Errorf("%w: video sessions per page must be 1 to 16", ErrInvalid)
	}
	return nil
}

// Session is what one player reports when it stops watching: no viewer is recorded.
type Session struct {
	FeedID    string    `json:"feed_id"`
	At        time.Time `json:"at"`
	Transport string    `json:"transport"` // webrtc or hls
	Stream    string    `json:"stream"`    // main or sub
	// Warm is whether the relay was already pulling the feed, filled in by the service.
	Warm bool `json:"warm"`
	// FirstFrameMs is nil when no picture came.
	FirstFrameMs *int     `json:"first_frame_ms"`
	DurationMs   int      `json:"duration_ms"`
	Stalls       int      `json:"stalls"`
	FreezeMs     int      `json:"freeze_ms"`
	RTTMs        *int     `json:"rtt_ms"`
	FPS          *float64 `json:"fps"`
	Width        int      `json:"width"`
	Height       int      `json:"height"`
	KeyframeMs   *int     `json:"keyframe_ms"`
}

// SessionKeep is how long sessions are kept for the health figures.
const SessionKeep = 7 * 24 * time.Hour

func (s Session) Check() error {
	in := func(p *int, lo, hi int) bool { return p == nil || (*p >= lo && *p <= hi) }
	switch {
	case s.Transport != "webrtc" && s.Transport != "hls":
		return fmt.Errorf("%w: transport must be webrtc or hls", ErrInvalid)
	case s.Stream != "main" && s.Stream != "sub":
		return fmt.Errorf("%w: stream must be main or sub", ErrInvalid)
	case !in(s.FirstFrameMs, 0, 120_000), s.DurationMs < 0 || s.DurationMs > 86_400_000,
		s.Stalls < 0 || s.Stalls > 100_000, s.FreezeMs < 0 || s.FreezeMs > s.DurationMs,
		!in(s.RTTMs, 0, 60_000), !in(s.KeyframeMs, 0, 120_000),
		s.FPS != nil && (math.IsNaN(*s.FPS) || *s.FPS < 0 || *s.FPS > 240),
		s.Width < 0 || s.Width > 16_384 || s.Height < 0 || s.Height > 16_384:
		return fmt.Errorf("%w: a figure is out of range", ErrInvalid)
	}
	return nil
}

// KeyframeLimitMs: a longer key frame interval makes viewers wait for their first picture.
const KeyframeLimitMs = 2000

// Health sums up a feed's recent sessions.
type Health struct {
	Sessions int `json:"sessions"`
	// Failed sessions never showed a picture.
	Failed        int  `json:"failed"`
	FirstFrameP50 *int `json:"first_frame_p50_ms"`
	FirstFrameP95 *int `json:"first_frame_p95_ms"`
	// Split by whether the relay was already pulling, to show what a warm feed saves.
	WarmFirstFrameP50 *int     `json:"warm_first_frame_p50_ms"`
	ColdFirstFrameP50 *int     `json:"cold_first_frame_p50_ms"`
	StallsPerMin      float64  `json:"stalls_per_min"`
	FreezePct         float64  `json:"freeze_pct"`
	RTTMs             *int     `json:"rtt_ms"`
	FPS               *float64 `json:"fps"`
	Width             int      `json:"width"`
	Height            int      `json:"height"`
	KeyframeMs        *int     `json:"keyframe_ms"`
	KeyframeSlow      bool     `json:"keyframe_slow"`
	HLSSessions       int      `json:"hls_sessions"`
}

// Summarize sessions (any order) of one feed.
func Summarize(list []Session) Health {
	sorted := append([]Session(nil), list...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].At.Before(sorted[j].At) })
	h := Health{Sessions: len(sorted)}
	var first, warm, cold, rtt, key []int
	var fps []float64
	var watchedMs, freezeMs, stalls int
	for _, s := range sorted {
		if s.Transport == "hls" {
			h.HLSSessions++
		}
		if s.FirstFrameMs == nil {
			h.Failed++
		} else {
			first = append(first, *s.FirstFrameMs)
			if s.Warm {
				warm = append(warm, *s.FirstFrameMs)
			} else {
				cold = append(cold, *s.FirstFrameMs)
			}
		}
		if s.DurationMs >= 1000 {
			watchedMs += s.DurationMs
			freezeMs += s.FreezeMs
			stalls += s.Stalls
		}
		if s.RTTMs != nil {
			rtt = append(rtt, *s.RTTMs)
		}
		if s.KeyframeMs != nil && *s.KeyframeMs > 0 {
			key = append(key, *s.KeyframeMs)
		}
		if s.FPS != nil {
			fps = append(fps, *s.FPS)
		}
		if s.Width > 0 && s.Stream == "main" {
			h.Width, h.Height = s.Width, s.Height
		}
	}
	h.FirstFrameP50, h.FirstFrameP95 = quantile(first, 0.5), quantile(first, 0.95)
	h.WarmFirstFrameP50, h.ColdFirstFrameP50 = quantile(warm, 0.5), quantile(cold, 0.5)
	h.RTTMs, h.KeyframeMs = quantile(rtt, 0.5), quantile(key, 0.5)
	h.KeyframeSlow = h.KeyframeMs != nil && *h.KeyframeMs > KeyframeLimitMs
	if len(fps) > 0 {
		sort.Float64s(fps)
		v := math.Round(fps[len(fps)/2]*10) / 10
		h.FPS = &v
	}
	if watchedMs > 0 {
		h.StallsPerMin = math.Round(float64(stalls)/(float64(watchedMs)/60_000)*100) / 100
		h.FreezePct = math.Round(float64(freezeMs)/float64(watchedMs)*1000) / 10
	}
	return h
}

// quantile by nearest rank; nil for no values.
func quantile(v []int, q float64) *int {
	if len(v) == 0 {
		return nil
	}
	s := append([]int(nil), v...)
	sort.Ints(s)
	i := int(math.Ceil(q*float64(len(s)))) - 1
	if i < 0 {
		i = 0
	}
	return &s[i]
}
