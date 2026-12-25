package agent

import (
	"context"
	"fmt"
	"sort"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/driver"
)

// A program that stops reporting is shown as failing rather than as healthy forever.
const healthStale = 2 * time.Minute

type healthBoard struct {
	mu      sync.Mutex
	reports map[string]wire.ComponentHealth
	drivers []driver.Driver
	// programs are the supervised programs' components; their own reports through the local API stay separate.
	programs func() []wire.ComponentHealth
	remote   func() wire.ComponentHealth
	now      func() time.Time
}

func newHealthBoard(drivers []driver.Driver) *healthBoard {
	return &healthBoard{reports: map[string]wire.ComponentHealth{}, drivers: drivers, now: time.Now}
}

func (h *healthBoard) report(name string, ok bool, detail string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.reports[name] = wire.ComponentHealth{Name: name, OK: ok, Detail: detail, Reported: h.now().UTC()}
}

func (h *healthBoard) components(ctx context.Context) []wire.ComponentHealth {
	now := h.now().UTC()
	out := make([]wire.ComponentHealth, 0, len(h.drivers)+len(h.reports))
	for _, d := range h.drivers {
		hc, err := d.Health(ctx)
		c := wire.ComponentHealth{Name: "driver:" + d.Name(), OK: hc.OK && err == nil, Detail: hc.Detail, Reported: now}
		if err != nil {
			c.Detail = err.Error()
		}
		out = append(out, c)
	}
	if h.programs != nil {
		out = append(out, h.programs()...)
	}
	if h.remote != nil {
		out = append(out, h.remote())
	}
	h.mu.Lock()
	for _, c := range h.reports {
		if age := now.Sub(c.Reported); age > healthStale {
			c.OK = false
			c.Detail = fmt.Sprintf("no report for %s", age.Round(time.Second))
		}
		out = append(out, c)
	}
	h.mu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}
