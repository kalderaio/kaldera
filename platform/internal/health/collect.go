package health

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

// Wiring is where the services the collector reads are: deployment configuration, from the environment.
type Wiring struct {
	Services    map[string]string // name -> base URL; /readyz is probed
	IngestURL   string
	ArchiveURL  string
	RegistryURL string            // optional
	FleetURL    string            // device service; gateway status is read there when set
	QCURL       string            // optional: the qc service
	DataURL     string            // optional: the data API, for segment completeness
	LiveURL     string            // optional: the live service, for always-on camera feeds without a picture
	GatewayURLs map[string]string // by gateway id: its status endpoint on the office LAN, the fallback to FleetURL
	Versions    map[string]string // name -> base URL; /version is read to find version skew (Services report theirs on /readyz)
	// VersionsFile adds name=URL lines to Versions, re-read on every pass, for services that announce themselves.
	VersionsFile string
	// Registered are the services the app registry declares, by name, with their layer. One health has no address
	// for is still listed, as unknown.
	Registered map[string]string
}

// Collector gathers a Snapshot over HTTP.
type Collector struct {
	Wiring Wiring
	Token  string
	HTTP   *http.Client
	// Heartbeats are the builds that workers without an address report; optional.
	Heartbeats Heartbeats

	inv   atomic.Pointer[inventory.Inventory]
	rules atomic.Pointer[Rules]

	mu       sync.Mutex
	last     map[string]Build
	beats    []Heartbeat
	gateways []RegistryGateway
}

// SetRules replaces the rules the next collection applies.
func (c *Collector) SetRules(r Rules) { c.rules.Store(&r) }

func (c *Collector) currentRules() Rules {
	if r := c.rules.Load(); r != nil {
		return *r
	}
	return Rules{}
}

// SetInventory replaces the stream inventory the next collection reads.
func (c *Collector) SetInventory(inv *inventory.Inventory) { c.inv.Store(inv) }

func (c *Collector) inventory() *inventory.Inventory {
	if inv := c.inv.Load(); inv != nil {
		return inv
	}
	return &inventory.Inventory{}
}

func (c *Collector) get(ctx context.Context, url string, auth bool, v any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	if auth && c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: status %d", url, resp.StatusCode)
	}
	if v == nil {
		return nil
	}
	if raw, ok := v.(*[]byte); ok {
		*raw = body
		return nil
	}
	return json.Unmarshal(body, v)
}

// getHeader is get without a body, keeping the response headers (also of a refusal).
func (c *Collector) getHeader(ctx context.Context, url string, hdr *http.Header) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	*hdr = resp.Header
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: status %d", url, resp.StatusCode)
	}
	return nil
}

type watermarks struct {
	Streams []struct {
		SID     string    `json:"sid"`
		LastEnd time.Time `json:"last_end"`
	} `json:"streams"`
}

func (w watermarks) byStream() map[string]time.Time {
	out := map[string]time.Time{}
	for _, s := range w.Streams {
		out[s.SID] = s.LastEnd
	}
	return out
}

// Collect builds one snapshot. A source that does not answer is recorded as such (a service not ready, a gateway
// unreachable, an empty watermark set) rather than failing the whole evaluation.
func (c *Collector) Collect(ctx context.Context, now time.Time) Snapshot {
	rules := c.currentRules()
	stale, err := time.ParseDuration(rules.StaleAfter)
	if err != nil || stale <= 0 {
		stale = time.Minute
	}
	s := Snapshot{Now: now, StaleAfter: stale, Services: map[string]bool{}}
	inv := c.inventory()
	fromReady := map[string]http.Header{}
	for name, url := range c.Wiring.Services {
		var hdr http.Header
		s.Services[name] = c.getHeader(ctx, strings.TrimRight(url, "/")+"/readyz", &hdr) == nil
		fromReady[name] = hdr
	}
	versions := c.Wiring.versionURLs()
	s.Builds = c.builds(ctx, now, fromReady, versions)
	for name, b := range c.heartbeats(ctx, now) {
		if cur, ok := s.Builds[name]; !ok || !cur.Answered {
			s.Builds[name] = b
		}
	}
	s.Layers = c.Wiring.layers(versions)
	s.Versions = releases(s.Builds)
	var ing, arc watermarks
	if err := c.get(ctx, strings.TrimRight(c.Wiring.IngestURL, "/")+"/v1/waveforms/watermarks", true, &ing); err == nil {
		s.IngestEnd = ing.byStream()
	}
	if err := c.get(ctx, strings.TrimRight(c.Wiring.ArchiveURL, "/")+"/v1/watermarks", true, &arc); err == nil {
		s.ArchiveEnd = arc.byStream()
	}
	if s.IngestEnd == nil {
		s.IngestEnd = map[string]time.Time{}
	}
	if s.ArchiveEnd == nil {
		s.ArchiveEnd = map[string]time.Time{}
	}
	canaries := map[string]bool{}
	type statusBody struct {
		Conditions []Condition `json:"conditions"`
		Streams    []struct {
			SID     string    `json:"sid"`
			LastEnd time.Time `json:"last_end"`
		} `json:"streams"`
		Links []struct {
			LinkID    string    `json:"link_id"`
			Up        bool      `json:"up"`
			Since     time.Time `json:"since"`
			Loss      float64   `json:"loss"`
			LastError string    `json:"last_error"`
		} `json:"links"`
	}
	// Gateways push their status to the fleet service; reaching into the office LAN is the fallback.
	fleet := map[string]statusBody{}
	fleetOnline := map[string]bool{}
	fleetOK := false
	if c.Wiring.FleetURL != "" {
		var list struct {
			Gateways []struct {
				ID     string     `json:"id"`
				Online bool       `json:"online"`
				Status statusBody `json:"status"`
			} `json:"gateways"`
		}
		if err := c.get(ctx, strings.TrimRight(c.Wiring.FleetURL, "/")+"/v1/gateways", true, &list); err == nil {
			fleetOK = true
			for _, g := range list.Gateways {
				fleet[g.ID], fleetOnline[g.ID] = g.Status, g.Online
			}
		}
	}
	topology, gateways := c.registry(ctx)
	s.Topology = topology
	for _, g := range gateways {
		if g.CanarySID != "" {
			canaries[g.CanarySID] = true
		}
		gs := GatewayState{ID: g.ID, CanarySID: g.CanarySID, LastEnd: map[string]time.Time{}}
		var st statusBody
		switch {
		case fleetOK:
			st, gs.Reachable = fleet[g.ID], fleetOnline[g.ID]
		case c.Wiring.GatewayURLs[g.ID] != "":
			gs.Reachable = c.get(ctx, strings.TrimRight(c.Wiring.GatewayURLs[g.ID], "/")+"/v1/status", false, &st) == nil
		}
		if gs.Reachable {
			gs.Conditions = st.Conditions
			for _, x := range st.Streams {
				gs.LastEnd[x.SID] = x.LastEnd
			}
			// A link is up if any gateway reaches it; it is down only when every gateway that probes it fails.
			for _, l := range st.Links {
				if s.Links == nil {
					s.Links = map[string]LinkProbe{}
				}
				prev, seen := s.Links[l.LinkID]
				switch {
				case !seen:
					s.Links[l.LinkID] = LinkProbe{Up: l.Up, Since: l.Since, Loss: l.Loss, LastError: l.LastError}
				case l.Up && !prev.Up:
					s.Links[l.LinkID] = LinkProbe{Up: true, Since: l.Since, Loss: l.Loss}
				case !l.Up && !prev.Up && l.Since.Before(prev.Since):
					prev.Since = l.Since
					s.Links[l.LinkID] = prev
				}
			}
		}
		s.Gateways = append(s.Gateways, gs)
	}

	// Streams and applications come from the stream registry.
	present := map[string]bool{}
	for _, n := range inv.Networks {
		for _, st := range n.Stations {
			for _, x := range st.Streams {
				present[x.SID] = true
				if x.Kind != inventory.KindWaveform || canaries[x.SID] || x.End != nil && x.End.Before(now) {
					continue
				}
				interval := time.Second
				if x.SampleRate > 0 && x.SampleRate < 1 {
					interval = time.Duration(float64(time.Second) / x.SampleRate)
				}
				s.Streams = append(s.Streams, Stream{SID: x.SID, Network: n.Code, Station: st.Code, Interval: interval})
			}
		}
	}
	for _, a := range rules.Apps {
		fresh, err := time.ParseDuration(a.Freshness)
		if err != nil {
			fresh = 5 * time.Minute
		}
		app := App{Name: a.Name, Freshness: fresh, InputsFor: map[string][]string{}}
		for _, n := range inv.Networks {
			for _, st := range n.Stations {
				out := fmt.Sprintf("FDSN:%s_%s_%s_%c_%c_%c", n.Code, st.Code, a.OutputLoc, a.OutputChannel[0], a.OutputChannel[1], a.OutputChannel[2])
				if !present[out] {
					continue
				}
				app.Outputs = append(app.Outputs, out)
				for _, x := range st.Streams {
					if x.Channel == a.InputChannel {
						app.InputsFor[out] = append(app.InputsFor[out], x.SID)
					}
				}
			}
		}
		if len(app.Outputs) > 0 {
			s.Apps = append(s.Apps, app)
		}
	}

	if c.Wiring.QCURL != "" {
		var q struct {
			Streams []struct {
				SID   string      `json:"sid"`
				Flags []QCFinding `json:"flags"`
			} `json:"streams"`
			SOH []struct {
				Station string      `json:"station"`
				Flags   []QCFinding `json:"flags"`
			} `json:"soh"`
		}
		if err := c.get(ctx, strings.TrimRight(c.Wiring.QCURL, "/")+"/v1/qc/streams", true, &q); err == nil {
			for _, st := range q.Streams {
				for _, f := range st.Flags {
					f.SID = st.SID
					s.QC = append(s.QC, f)
				}
			}
			for _, st := range q.SOH {
				for _, f := range st.Flags {
					f.Station = st.Station
					s.QC = append(s.QC, f)
				}
			}
		}
	}
	if c.Wiring.DataURL != "" {
		s.Segments = c.segmentGaps(ctx, inv, now)
	}
	if c.Wiring.LiveURL != "" {
		var off struct {
			Minutes int             `json:"minutes"`
			Feeds   []OfflineCamera `json:"feeds"`
		}
		if err := c.get(ctx, strings.TrimRight(c.Wiring.LiveURL, "/")+"/v1/feeds/offline", true, &off); err == nil {
			for _, f := range off.Feeds {
				f.Minutes = off.Minutes
				s.Cameras = append(s.Cameras, f)
			}
		}
	}
	return s
}

// registry reads the network document: the topology, and the gateways with their canaries. When the registry does not
// answer, the gateways it last listed are kept so a registry outage does not hide them.
func (c *Collector) registry(ctx context.Context) (*Topology, []RegistryGateway) {
	var t *Topology
	if c.Wiring.RegistryURL != "" {
		var doc []byte
		if err := c.get(ctx, strings.TrimRight(c.Wiring.RegistryURL, "/")+"/v1/network", true, &doc); err == nil {
			if tp, err := TopologyFromRegistry(doc); err == nil {
				t = tp
			}
			if gs, err := GatewaysFromRegistry(doc); err == nil {
				c.mu.Lock()
				c.gateways = gs
				c.mu.Unlock()
			}
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return t, c.gateways
}

// segmentGaps asks the data API which of each segment stream's two latest due intervals have no file. An interval is
// due once it has ended and a delivery allowance (one interval plus 30 minutes) has passed.
func (c *Collector) segmentGaps(ctx context.Context, inv *inventory.Inventory, now time.Time) []SegmentGap {
	var out []SegmentGap
	for _, n := range inv.Networks {
		for _, st := range n.Stations {
			for _, x := range st.Streams {
				if !inventory.Segmented(x.Kind) || x.SegmentSeconds <= 0 || x.End != nil && x.End.Before(now) {
					continue
				}
				step := time.Duration(x.SegmentSeconds) * time.Second
				to := now.Add(-step - 30*time.Minute).Truncate(step)
				from := to.Add(-2 * step)
				if x.Start != nil && from.Before(*x.Start) {
					continue // too new to judge
				}
				var r struct {
					Missing []time.Time `json:"missing"`
				}
				url := fmt.Sprintf("%s/v1/segments/completeness?sid=%s&from=%s&to=%s&interval_s=%d", strings.TrimRight(c.Wiring.DataURL, "/"),
					x.SID, from.UTC().Format(time.RFC3339), to.UTC().Format(time.RFC3339), x.SegmentSeconds)
				if err := c.get(ctx, url, true, &r); err != nil {
					continue
				}
				if len(r.Missing) == 2 { // both latest due intervals: one late file is not yet an incident
					out = append(out, SegmentGap{SID: x.SID, Missing: r.Missing})
				}
			}
		}
	}
	return out
}
