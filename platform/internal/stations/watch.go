package stations

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// FromRegistry reads the stations of a network document: every station place that is not retired, by its station
// code, with the telemetry channels of the instruments installed there.
func FromRegistry(d *wire.NetworkDocument) []Station {
	sites := map[string]string{} // site id -> station code
	for _, s := range d.Sites {
		if s.Kind == wire.SiteStation && s.Code != "" && !s.Retired() {
			sites[s.ID] = s.Code
		}
	}
	instrumentAt := map[string]string{}
	for _, in := range d.Instruments {
		if code, ok := sites[in.SiteID]; ok {
			instrumentAt[in.ID] = code
		}
	}
	channels := map[string][]wire.Channel{}
	seen := map[[2]string]bool{}
	for _, c := range d.SensorChannels {
		code, ok := instrumentAt[c.InstrumentID]
		if !ok || c.TelemetryChannelID == "" || seen[[2]string{code, c.TelemetryChannelID}] {
			continue
		}
		seen[[2]string{code, c.TelemetryChannelID}] = true
		channels[code] = append(channels[code], wire.Channel{ID: c.TelemetryChannelID, Unit: c.Unit})
	}
	out := make([]Station, 0, len(sites))
	for _, code := range sites {
		out = append(out, Station{ID: code, Channels: channels[code]})
	}
	return out
}

// Watch reads the registry service's stations into r now, before it returns, and then every interval until ctx
// ends. When the registry cannot be reached the last stations read are kept: the data path never waits on it.
func Watch(ctx context.Context, r *Registry, baseURL, token string, interval time.Duration) {
	client := &http.Client{Timeout: 10 * time.Second}
	read := func() error {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(baseURL, "/")+"/v1/network", nil)
		if err != nil {
			return err
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := client.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("registry: HTTP %d", resp.StatusCode)
		}
		var d wire.NetworkDocument
		if err := json.NewDecoder(resp.Body).Decode(&d); err != nil {
			return err
		}
		r.SetNetwork(&d)
		return nil
	}
	failing := false
	poll := func() {
		if err := read(); err != nil {
			if !failing {
				slog.Warn("stations: registry not read; keeping the stations already known", "err", err)
			}
			failing = true
		} else if failing {
			slog.Info("stations: registry read again")
			failing = false
		}
	}
	poll()
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-time.After(interval):
			}
			poll()
		}
	}()
}

// FromEnv returns the stations of the registry service at STATIONS_REGISTRY_URL (required), read with
// STATIONS_REGISTRY_TOKEN (a token that may read every network) every STATIONS_REGISTRY_INTERVAL (default 30s).
func FromEnv(ctx context.Context) (*Registry, error) {
	url := os.Getenv("STATIONS_REGISTRY_URL")
	if url == "" {
		return nil, errors.New("stations: STATIONS_REGISTRY_URL is required: the registry is the only source of stations")
	}
	interval, err := time.ParseDuration(os.Getenv("STATIONS_REGISTRY_INTERVAL"))
	if err != nil || interval < 5*time.Second {
		interval = 30 * time.Second
	}
	slog.Info("stations: reading the registry's stations", "url", url, "every", interval)
	r := New()
	Watch(ctx, r, url, os.Getenv("STATIONS_REGISTRY_TOKEN"), interval)
	return r, nil
}
