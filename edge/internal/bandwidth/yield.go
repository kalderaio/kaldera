package bandwidth

import (
	"encoding/json"
	"io"
	"net/http"
	"sync"
	"time"
)

// DefaultThreshold is the backlog of observations above which bulk uploads pause.
const DefaultThreshold = 256 << 10

// Yield reports busy while the agent's own observation buffer, or a gateway sharing the link (its GET /v1/status
// with buffer_pending_bytes), has more than Threshold bytes waiting. A status URL that does not answer is not busy.
type Yield struct {
	Local     func() (int64, error)
	URLs      []string
	Threshold int64
	Client    *http.Client
	Every     time.Duration // how often each URL is asked at most, default 5 s

	mu     sync.Mutex
	probes map[string]probe
	now    func() time.Time
}

type probe struct {
	at   time.Time
	busy bool
}

func (y *Yield) threshold() int64 {
	if y.Threshold > 0 {
		return y.Threshold
	}
	return DefaultThreshold
}

func (y *Yield) Busy() bool {
	if y.Local != nil {
		if p, err := y.Local(); err == nil && p > y.threshold() {
			return true
		}
	}
	for _, u := range y.URLs {
		if y.remoteBusy(u) {
			return true
		}
	}
	return false
}

func (y *Yield) remoteBusy(url string) bool {
	now := time.Now()
	if y.now != nil {
		now = y.now()
	}
	every := y.Every
	if every <= 0 {
		every = 5 * time.Second
	}
	y.mu.Lock()
	p, ok := y.probes[url]
	y.mu.Unlock()
	if ok && now.Sub(p.at) < every {
		return p.busy
	}
	busy := y.ask(url)
	y.mu.Lock()
	if y.probes == nil {
		y.probes = map[string]probe{}
	}
	y.probes[url] = probe{at: now, busy: busy}
	y.mu.Unlock()
	return busy
}

func (y *Yield) ask(url string) bool {
	client := y.Client
	if client == nil {
		client = &http.Client{Timeout: 2 * time.Second}
	}
	resp, err := client.Get(url)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	var st struct {
		Pending int64 `json:"buffer_pending_bytes"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&st) != nil {
		return false
	}
	return st.Pending > y.threshold()
}
