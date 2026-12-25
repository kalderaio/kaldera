// Package linkprobe checks the links between the office and the field from a gateway.
//
// Each probe connects over TCP to an address beyond a link (usually the far radio's management port) every interval,
// and keeps the last 30 results: the link is up when any of the last 3 attempts succeeded, so one lost SYN is not an
// outage. Where a radio has an SNMP v2c agent, the probe also reads its signal levels (OIDs from the configuration;
// the community string comes from the environment, never from the registry).
package linkprobe

import (
	"context"
	"net"
	"sort"
	"sync"
	"time"
)

// Probe is one link to check.
type Probe struct {
	LinkID string            `json:"link_id"`
	Target string            `json:"target"`         // host:port
	SNMP   string            `json:"snmp,omitempty"` // host:port of the radio's SNMP agent
	OIDs   map[string]string `json:"oids,omitempty"` // name -> OID, e.g. "rssi_dbm": "1.3.6.1.4.1.41112.1.4.5.1.5.1"
}

// Status is a link as the gateway sees it.
type Status struct {
	LinkID     string             `json:"link_id"`
	Target     string             `json:"target"`
	Up         bool               `json:"up"`
	Since      time.Time          `json:"since"` // when Up last changed
	RTTms      float64            `json:"rtt_ms,omitempty"`
	Loss       float64            `json:"loss"` // fraction of the last 30 attempts that failed
	LastError  string             `json:"last_error,omitempty"`
	Signal     map[string]float64 `json:"signal,omitempty"` // SNMP readings
	SignalErr  string             `json:"signal_error,omitempty"`
	CheckedAt  time.Time          `json:"checked_at"`
	attempts   []bool
	everProbed bool
}

// Prober runs the probes.
type Prober struct {
	Probes    []Probe
	Community string        // SNMP v2c community
	Interval  time.Duration // default 10 s
	Timeout   time.Duration // default 3 s
	Dial      func(ctx context.Context, network, addr string) (net.Conn, error)

	mu     sync.Mutex
	status map[string]*Status
}

// Run probes until ctx ends.
func (p *Prober) Run(ctx context.Context) {
	if p.Interval <= 0 {
		p.Interval = 10 * time.Second
	}
	if p.Timeout <= 0 {
		p.Timeout = 3 * time.Second
	}
	t := time.NewTicker(p.Interval)
	defer t.Stop()
	for {
		p.Once(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// Once runs every probe one time, concurrently.
func (p *Prober) Once(ctx context.Context) {
	if p.Timeout <= 0 {
		p.Timeout = 3 * time.Second
	}
	dial := p.Dial
	if dial == nil {
		d := &net.Dialer{}
		dial = d.DialContext
	}
	var wg sync.WaitGroup
	for _, pr := range p.Probes {
		wg.Add(1)
		go func(pr Probe) {
			defer wg.Done()
			cctx, cancel := context.WithTimeout(ctx, p.Timeout)
			start := time.Now()
			c, err := dial(cctx, "tcp", pr.Target)
			rtt := time.Since(start)
			cancel()
			if err == nil {
				c.Close()
			}
			var signal map[string]float64
			var serr error
			if pr.SNMP != "" && len(pr.OIDs) > 0 && p.Community != "" {
				signal, serr = snmpGet(ctx, pr.SNMP, p.Community, pr.OIDs, p.Timeout)
			}
			p.record(pr, err, rtt, signal, serr)
		}(pr)
	}
	wg.Wait()
}

func (p *Prober) record(pr Probe, err error, rtt time.Duration, signal map[string]float64, serr error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.status == nil {
		p.status = map[string]*Status{}
	}
	s := p.status[pr.LinkID]
	now := time.Now().UTC()
	if s == nil {
		s = &Status{LinkID: pr.LinkID, Target: pr.Target, Since: now}
		p.status[pr.LinkID] = s
	}
	s.attempts = append(s.attempts, err == nil)
	if len(s.attempts) > 30 {
		s.attempts = s.attempts[len(s.attempts)-30:]
	}
	up := false
	for _, ok := range s.attempts[max(0, len(s.attempts)-3):] {
		up = up || ok
	}
	if up != s.Up || !s.everProbed {
		s.Since = now
	}
	s.Up, s.everProbed, s.CheckedAt = up, true, now
	failed := 0
	for _, ok := range s.attempts {
		if !ok {
			failed++
		}
	}
	s.Loss = float64(failed) / float64(len(s.attempts))
	if err == nil {
		s.RTTms, s.LastError = float64(rtt.Microseconds())/1000, ""
	} else {
		s.LastError = err.Error()
	}
	if signal != nil {
		s.Signal = signal
	}
	s.SignalErr = ""
	if serr != nil {
		s.SignalErr = serr.Error()
	}
}

// Statuses returns every link's status, sorted by link ID.
func (p *Prober) Statuses() []Status {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := make([]Status, 0, len(p.status))
	for _, s := range p.status {
		c := *s
		c.attempts = nil
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].LinkID < out[j].LinkID })
	return out
}
