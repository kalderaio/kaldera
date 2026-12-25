package lahar

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// Puller copies the platform telemetry of gauges and detectors that name a station and channel into their
// readings, through the data API as the service's own principal. A rain gauge's channel reports the rain since its
// previous sample, in mm; a detector's its amplitude.
type Puller struct {
	URL string
	// TokenFile holds the service token; read on every pass, so it may be rotated.
	TokenFile string
	HTTP      *http.Client

	mu   sync.Mutex
	last map[string]time.Time
}

type pullTarget struct {
	source, station, channel string
}

func (p *Puller) Once(ctx context.Context, s *Service) {
	tok, err := os.ReadFile(p.TokenFile)
	if err != nil || strings.TrimSpace(string(tok)) == "" {
		slog.Warn("lahar: no service token; telemetry is not pulled", "file", p.TokenFile)
		return
	}
	var targets []pullTarget
	err = s.Store.Read(ctx, func(t tx) error {
		for _, g := range allGauges(t) {
			if g.Active && g.Station != nil && g.Channel != nil {
				targets = append(targets, pullTarget{"gauge:" + g.ID, *g.Station, *g.Channel})
			}
		}
		for _, d := range allDetectors(t, "") {
			if d.Active && d.Station != nil && d.Channel != nil {
				targets = append(targets, pullTarget{"detector:" + d.ID, *d.Station, *d.Channel})
			}
		}
		return nil
	})
	if err != nil {
		slog.Error("lahar: pull: storage", "err", err)
		return
	}
	p.mu.Lock()
	if p.last == nil {
		p.last = map[string]time.Time{}
	}
	p.mu.Unlock()
	now := s.now()
	for _, tg := range targets {
		p.mu.Lock()
		from, ok := p.last[tg.source]
		p.mu.Unlock()
		if !ok {
			from = now.Add(-3 * time.Hour)
		}
		rs, err := p.fetch(ctx, strings.TrimSpace(string(tok)), tg, from, now)
		if err != nil {
			slog.Warn("lahar: pull failed", "source", tg.source, "err", err)
			continue
		}
		if len(rs) > 0 {
			if err := s.Store.Write(ctx, func(t tx) error { t.addReadings(tg.source, rs); return nil }); err != nil {
				slog.Error("lahar: pull: storage", "err", err)
				continue
			}
		}
		p.mu.Lock()
		p.last[tg.source] = now
		p.mu.Unlock()
	}
}

func (p *Puller) fetch(ctx context.Context, tok string, tg pullTarget, from, to time.Time) ([]reading, error) {
	q := url.Values{"station": {tg.station}, "channel": {tg.channel}, "from": {from.Format(time.RFC3339)}, "to": {to.Format(time.RFC3339)}, "limit": {"10000"}}
	req, _ := http.NewRequestWithContext(ctx, "GET", strings.TrimRight(p.URL, "/")+"/v1/observations?"+q.Encode(), nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	hc := p.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 15 * time.Second}
	}
	res, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("data API answered %d", res.StatusCode)
	}
	var body struct {
		Items []struct {
			Time  time.Time `json:"time"`
			Value float64   `json:"value"`
		} `json:"items"`
	}
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		return nil, err
	}
	out := make([]reading, 0, len(body.Items))
	for _, it := range body.Items {
		out = append(out, reading{it.Time.UTC(), it.Value})
	}
	return out, nil
}
