package iam

import (
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Login throttling. Failed logins are counted per email address and per client address over a fixed window. A key
// at its limit is refused with 429 until the window ends, before any password check runs.
//
// The counters live in memory, per replica: with N replicas an attacker gets at most N times the limit. A shared
// store (Valkey) would remove that.
const (
	loginWindow       = 15 * time.Minute
	maxFailuresPerKey = 10  // per email address
	maxFailuresPerIP  = 100 // per client address, across addresses
	maxTrackedKeys    = 100000
)

type failureWindow struct {
	start time.Time
	count int
}

type limiter struct {
	mu   sync.Mutex
	keys map[string]*failureWindow
}

func newLimiter() *limiter { return &limiter{keys: map[string]*failureWindow{}} }

// count is how often key failed in the current window.
func (l *limiter) count(key string, now time.Time) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	if w := l.keys[key]; w != nil && now.Sub(w.start) < loginWindow {
		return w.count
	}
	return 0
}

// blocked reports whether key is over limit, and for how long.
func (l *limiter) blocked(key string, limit int, now time.Time) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.keys[key]
	if w == nil || now.Sub(w.start) >= loginWindow {
		return false, 0
	}
	if w.count >= limit {
		return true, w.start.Add(loginWindow).Sub(now)
	}
	return false, 0
}

// fail counts a failure and returns how many there are in the window.
func (l *limiter) fail(key string, now time.Time) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.keys) >= maxTrackedKeys {
		for k, w := range l.keys {
			if now.Sub(w.start) >= loginWindow {
				delete(l.keys, k)
			}
		}
		if len(l.keys) >= maxTrackedKeys {
			// Still full under a flood: drop everything rather than grow without bound. Per-IP limits restart too.
			l.keys = map[string]*failureWindow{}
		}
	}
	w := l.keys[key]
	if w == nil || now.Sub(w.start) >= loginWindow {
		w = &failureWindow{start: now}
		l.keys[key] = w
	}
	w.count++
	return w.count
}

func (l *limiter) reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.keys, key)
}

// clientIP returns the caller's address for throttling. X-Forwarded-For is appended to by each proxy and the client
// controls its left end, so the address used is the entry trustedHops places from the right. IAM_TRUST_PROXY_HOPS
// sets the number of trusted proxies (IAM_TRUST_PROXY=true means one).
func clientIP(r *http.Request) string {
	hops := trustedHops()
	if hops > 0 {
		var parts []string
		for _, h := range r.Header.Values("X-Forwarded-For") {
			for _, p := range strings.Split(h, ",") {
				if p = strings.TrimSpace(p); p != "" {
					parts = append(parts, p)
				}
			}
		}
		if len(parts) >= hops {
			return parts[len(parts)-hops]
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func trustedHops() int {
	if v := os.Getenv("IAM_TRUST_PROXY_HOPS"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 {
			return n
		}
	}
	if strings.EqualFold(os.Getenv("IAM_TRUST_PROXY"), "true") {
		return 1
	}
	return 0
}
