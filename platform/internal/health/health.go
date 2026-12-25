// Package health locates faults by layer: physical, connectivity, acquisition, streams, data services, applications.
//
// It takes one snapshot of the signals the platform already produces and returns incidents. Each incident has one
// root cause (a resource, its layer, and the evidence) and the resources it impacts. A resource that fails only
// because something below it failed is listed as impacted, never as an incident of its own.
//
// The rules, per stream, compare the watermark at each hop of the data path:
//
//	archive fresh                                      healthy
//	ingest fresh, archive stale                        the archiver (data services)
//	gateway fresh, ingest stale                        ingest if it is not ready, otherwise the gateway's uplink
//	gateway stale, Scream! unreachable from gateways   Scream! (acquisition)
//	gateway stale, canary also stale at the gateway    the gateway (acquisition)
//	gateway stale, Scream! and canary fine             the field side: the station, or the post or link it
//	                                                   routes through when every station behind it is silent
//
// Applications are checked by the freshness of their output streams: stale output with fresh input is the
// application's own fault; stale output with stale input is impacted by the input's root cause.
package health

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// Layers, bottom up.
const (
	LayerField        = "field-infrastructure"
	LayerConnectivity = "connectivity"
	LayerAcquisition  = "acquisition"
	LayerStreams      = "streams"
	LayerDataServices = "data-services"
	LayerApplications = "applications"
)

var layerOrder = map[string]int{LayerField: 1, LayerConnectivity: 2, LayerAcquisition: 3, LayerStreams: 4,
	LayerDataServices: 5, LayerApplications: 6}

// Condition is a gateway condition as the gateway reports it.
type Condition struct {
	Type   string `json:"type"`
	Status bool   `json:"status"`
	Reason string `json:"reason"`
	Cause  string `json:"cause"`
	Layer  string `json:"layer"`
}

// GatewayState is one gateway's status, or Reachable=false when its status endpoint did not answer.
type GatewayState struct {
	ID         string
	Reachable  bool
	Conditions []Condition
	LastEnd    map[string]time.Time // per SID, hop B
	CanarySID  string
}

func (g GatewayState) cond(typ string) (Condition, bool) {
	for _, c := range g.Conditions {
		if c.Type == typ {
			return c, true
		}
	}
	return Condition{}, false
}

// Stream is one stream the platform expects data for.
type Stream struct {
	SID      string
	Network  string
	Station  string
	Interval time.Duration // how often data normally arrives (record length); staleness is a multiple of it
}

// App is an application whose output streams must stay fresh.
type App struct {
	Name      string
	Outputs   []string            // output SIDs
	InputsFor map[string][]string // output SID -> input SIDs
	Freshness time.Duration
}

// Snapshot is everything one evaluation looks at.
type Snapshot struct {
	Now        time.Time
	Services   map[string]bool // data service name -> ready
	Gateways   []GatewayState
	IngestEnd  map[string]time.Time // hop D
	ArchiveEnd map[string]time.Time // hop F
	Streams    []Stream
	Apps       []App
	Topology   *Topology // optional: station routes through posts
	StaleAfter time.Duration
	QC         []QCFinding          // optional: stream quality findings from the qc service
	Links      map[string]LinkProbe // optional: link probes from the gateways, by link ID
	Segments   []SegmentGap         // optional: segment streams missing their latest files
	Cameras    []OfflineCamera      // optional: always-on camera feeds without a picture past the live service's limit
	Versions   map[string]string    // service -> platform release, where it answered
	Builds     map[string]Build     // service -> its last reported build
	Layers     map[string]string    // service -> layer, for every service health reads or the registry declares
}

// OfflineCamera is an always-on live camera feed that has had no picture for longer than the live service allows.
type OfflineCamera struct {
	ID      string    `json:"id"`
	SiteID  string    `json:"site_id"`
	Since   time.Time `json:"since"`
	Minutes int       `json:"-"`
}

// SegmentGap is a segment stream (GNSS RINEX, images) whose latest expected files have not arrived.
type SegmentGap struct {
	SID     string
	Missing []time.Time // missing interval starts, oldest first, among the latest expected
}

// LinkProbe is a link's state as the gateways' probes see it. It is up when any gateway reaches its target.
type LinkProbe struct {
	Up        bool
	Since     time.Time
	Loss      float64
	LastError string
}

// QCFinding is one active QC flag on a stream.
type QCFinding struct {
	SID      string    `json:"sid"`
	Station  string    `json:"station,omitempty"` // NET_STA, for station-level findings (state of health)
	Kind     string    `json:"kind"`              // flatline, dead, clipping, gps-unlocked, incomplete, latency, noise-high, psd-dead, psd-noisy
	Severity string    `json:"severity"`          // fault, warning, info
	Since    time.Time `json:"since"`
	Detail   string    `json:"detail"`
}

// Resource names a node in an incident.
type Resource struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"` // service, gateway, acquisition-server, station, post, stream, application, consumer-group, release, backup
	Layer string `json:"layer"`
}

// Incident is one root cause and what it impacts.
type Incident struct {
	Root     Resource   `json:"root"`
	Reason   string     `json:"reason"`
	Evidence []string   `json:"evidence"`
	Impacted []Resource `json:"impacted"`
}

// Report is the result of one evaluation.
type Report struct {
	At        time.Time      `json:"at"`
	Healthy   bool           `json:"healthy"`
	Incidents []Incident     `json:"incidents"`
	ByLayer   map[string]int `json:"incidents_by_layer"`
	Streams   []StreamHops   `json:"streams"`
}

// StreamHops is the per-hop view of one stream, for the console's stream health page.
type StreamHops struct {
	SID       string      `json:"sid"`
	Gateway   *time.Time  `json:"gateway_last_end,omitempty"`
	Ingest    *time.Time  `json:"ingest_last_end,omitempty"`
	Archive   *time.Time  `json:"archive_last_end,omitempty"`
	StopsAt   string      `json:"stops_at,omitempty"` // first hop that is stale: gateway, ingest, archive
	RootCause string      `json:"root_cause,omitempty"`
	Quality   []QCFinding `json:"quality,omitempty"` // QC flags of a stream whose data does arrive
}

type builder struct {
	incidents map[string]*Incident
	order     []string
}

func (b *builder) root(r Resource, reason string, evidence ...string) *Incident {
	key := r.Kind + "/" + r.ID
	in, ok := b.incidents[key]
	if !ok {
		in = &Incident{Root: r, Reason: reason, Evidence: []string{}, Impacted: []Resource{}}
		b.incidents[key] = in
		b.order = append(b.order, key)
	}
	for _, e := range evidence {
		if !contains(in.Evidence, e) {
			in.Evidence = append(in.Evidence, e)
		}
	}
	return in
}

func (in *Incident) impact(r Resource) {
	for _, x := range in.Impacted {
		if x == r {
			return
		}
	}
	in.Impacted = append(in.Impacted, r)
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// Evaluate applies the rules to one snapshot.
func Evaluate(s Snapshot) Report {
	b := &builder{incidents: map[string]*Incident{}}
	fresh := func(t time.Time, interval time.Duration) bool {
		limit := s.StaleAfter
		if 3*interval > limit {
			limit = 3 * interval
		}
		return !t.IsZero() && s.Now.Sub(t) <= limit
	}

	// Services (layer 5).
	names := make([]string, 0, len(s.Services))
	for n := range s.Services {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		if !s.Services[n] {
			b.root(Resource{ID: n, Kind: "service", Layer: LayerDataServices}, "the service is not ready", n+" /readyz failed")
		}
	}

	// Gateways and Scream! (layer 3).
	reachable, screamDown := 0, 0
	var screamCause string
	for _, g := range s.Gateways {
		gw := Resource{ID: g.ID, Kind: "gateway", Layer: LayerAcquisition}
		if !g.Reachable {
			b.root(gw, "the gateway does not answer", g.ID+" status endpoint unreachable")
			continue
		}
		reachable++
		if c, ok := g.cond("ScreamConnected"); ok && !c.Status {
			screamDown++
			screamCause = c.Cause
		}
	}
	scream := Resource{ID: "scream", Kind: "acquisition-server", Layer: LayerAcquisition}
	if reachable > 0 && screamDown == reachable {
		b.root(scream, "no gateway can reach Scream!", fmt.Sprintf("ScreamConnected=false on %d of %d gateways (%s)", screamDown, reachable, screamCause))
	} else {
		for _, g := range s.Gateways {
			if c, ok := g.cond("ScreamConnected"); g.Reachable && ok && !c.Status {
				b.root(Resource{ID: g.ID, Kind: "gateway", Layer: LayerAcquisition}, "this gateway cannot reach Scream!; others can",
					g.ID+": "+c.Reason)
			}
		}
	}
	// A SeedLink server is read by one gateway; the condition names the first server that is down.
	for _, g := range s.Gateways {
		if c, ok := g.cond("SeedLinkConnected"); g.Reachable && ok && !c.Status && c.Reason != "Starting" {
			id := strings.TrimPrefix(c.Cause, "acquisitionServers/")
			if id == "" {
				id = g.ID
			}
			b.root(Resource{ID: id, Kind: "acquisition-server", Layer: LayerAcquisition}, "the gateway cannot read this SeedLink server",
				g.ID+": "+c.Reason)
		}
	}

	// Per stream: where does data stop?
	var report Report
	silentByStation := map[string][]string{}
	stationStreams := map[string]int{}
	canaryOK := false
	for _, g := range s.Gateways {
		if g.Reachable && g.CanarySID != "" && fresh(g.LastEnd[g.CanarySID], 10*time.Second) {
			canaryOK = true
		}
	}
	streamRoot := map[string]string{}
	for _, st := range s.Streams {
		gwEnd := latest(s.Gateways, st.SID)
		h := StreamHops{SID: st.SID}
		if !gwEnd.IsZero() {
			h.Gateway = ptr(gwEnd)
		}
		if t, ok := s.IngestEnd[st.SID]; ok {
			h.Ingest = ptr(t)
		}
		if t, ok := s.ArchiveEnd[st.SID]; ok {
			h.Archive = ptr(t)
		}
		res := Resource{ID: st.SID, Kind: "stream", Layer: LayerStreams}
		key := st.Network + "." + st.Station
		stationStreams[key]++
		switch {
		case fresh(s.ArchiveEnd[st.SID], st.Interval):
			// healthy
		case fresh(s.IngestEnd[st.SID], st.Interval):
			h.StopsAt = "archive"
			in := b.root(Resource{ID: "wavearchive", Kind: "service", Layer: LayerDataServices},
				"data reaches ingest but not the archive", "archive watermark stale while ingest is fresh")
			in.impact(res)
			h.RootCause = "service/wavearchive"
		case fresh(gwEnd, st.Interval):
			h.StopsAt = "ingest"
			if ready, known := s.Services["ingest"]; known && !ready {
				b.incidents["service/ingest"].impact(res)
				h.RootCause = "service/ingest"
			} else {
				in := b.root(Resource{ID: "uplink", Kind: "gateway-uplink", Layer: LayerConnectivity},
					"gateways hold data that ingest does not receive", uplinkEvidence(s.Gateways)...)
				in.impact(res)
				h.RootCause = "gateway-uplink/uplink"
			}
		default:
			h.StopsAt = "gateway"
			if in, ok := b.incidents["acquisition-server/scream"]; ok {
				in.impact(res)
				h.RootCause = "acquisition-server/scream"
			} else if !canaryOK && reachable < len(s.Gateways) {
				h.RootCause = "gateway"
			} else {
				silentByStation[key] = append(silentByStation[key], st.SID)
			}
		}
		report.Streams = append(report.Streams, h)
		streamRoot[st.SID] = h.RootCause
	}

	// Field side: a station, or the post every silent station routes through.
	silentStations := map[string]bool{}
	for key, sids := range silentByStation {
		if len(sids) == stationStreams[key] {
			silentStations[key] = true
		}
	}
	claimed := map[string]bool{}
	// Links first: a link whose probe fails explains the silent stations behind it more precisely than their post
	// does. When links in a chain fail together, the one nearest the office (most stations behind it) is the cause
	// and the ones beyond it are impacted, since nothing beyond a broken link can answer a probe.
	if s.Topology != nil && len(s.Links) > 0 {
		var down []string
		for id, lp := range s.Links {
			if !lp.Up {
				down = append(down, id)
			}
		}
		sort.Slice(down, func(i, j int) bool {
			a, b := len(s.Topology.StationsVia(down[i])), len(s.Topology.StationsVia(down[j]))
			if a != b {
				return a > b
			}
			return down[i] < down[j]
		})
		linkRoot := map[string]*Incident{} // station -> the link incident that claimed it
		for _, id := range down {
			lp := s.Links[id]
			via := s.Topology.StationsVia(id)
			res := Resource{ID: id, Kind: "link", Layer: LayerConnectivity}
			if len(via) > 0 && linkRoot[via[0]] != nil {
				inside := true
				for _, st := range via {
					if linkRoot[st] != linkRoot[via[0]] {
						inside = false
					}
				}
				if inside {
					linkRoot[via[0]].impact(res)
					continue
				}
			}
			ev := fmt.Sprintf("%s: probe target unreachable since %s, %.0f%% of recent probes lost", s.Topology.LinkName(id),
				lp.Since.UTC().Format("15:04 UTC"), lp.Loss*100)
			if lp.LastError != "" {
				ev += " (" + lp.LastError + ")"
			}
			silent := 0
			for _, st := range via {
				if silentStations[st] {
					silent++
				}
			}
			if silent == 0 {
				b.root(res, "the link fails its probe while data behind it still arrives: a backup path carries it, or the probe target is wrong", ev)
				continue
			}
			in := b.root(res, "the link from the office is down", ev)
			for _, st := range via {
				if !silentStations[st] {
					continue
				}
				claimed[st], linkRoot[st] = true, in
				in.impact(Resource{ID: st, Kind: "station", Layer: LayerField})
				for _, sid := range silentByStation[st] {
					in.impact(Resource{ID: sid, Kind: "stream", Layer: LayerStreams})
					streamRoot[sid] = "link/" + id
				}
			}
		}
	}
	if s.Topology != nil {
		for _, post := range s.Topology.Hubs() {
			behind := s.Topology.StationsBehind(post)
			if len(behind) < 2 {
				continue
			}
			all := true
			for _, st := range behind {
				if !silentStations[st] || claimed[st] {
					all = false
					break
				}
			}
			if !all {
				continue
			}
			in := b.root(Resource{ID: post, Kind: "post", Layer: LayerConnectivity},
				"every station routed through this site is silent",
				fmt.Sprintf("%d stations behind %s silent: %s (its power or its link)", len(behind), s.Topology.Name(post), strings.Join(behind, ", ")))
			for _, st := range behind {
				claimed[st] = true
				in.impact(Resource{ID: st, Kind: "station", Layer: LayerField})
				for _, sid := range silentByStation[st] {
					in.impact(Resource{ID: sid, Kind: "stream", Layer: LayerStreams})
					streamRoot[sid] = "post/" + post
				}
			}
		}
	}
	stationKeys := make([]string, 0, len(silentByStation))
	for k := range silentByStation {
		stationKeys = append(stationKeys, k)
	}
	sort.Strings(stationKeys)
	for _, key := range stationKeys {
		if claimed[key] {
			continue
		}
		sids := silentByStation[key]
		var in *Incident
		if silentStations[key] {
			in = b.root(Resource{ID: key, Kind: "station", Layer: LayerField}, "every stream of this station stopped before Scream!",
				"Scream! connected and the canary is fresh, so the platform side is healthy: check the station's power and its link")
		} else {
			in = b.root(Resource{ID: key, Kind: "station", Layer: LayerField}, "some channels of this station stopped",
				"other channels of the station still arrive: check the sensor, the digitizer channel or the stream mapping")
		}
		for _, sid := range sids {
			in.impact(Resource{ID: sid, Kind: "stream", Layer: LayerStreams})
			streamRoot[sid] = "station/" + key
		}
	}
	for i := range report.Streams {
		report.Streams[i].RootCause = streamRoot[report.Streams[i].SID]
	}

	// Stream quality, for streams whose data arrives: a stopped stream already has its root cause, and a
	// quality flag on it would only repeat that. Faults become incidents on the station (GPS) or the channel
	// (flatline, dead sensor, persistent clipping), both physical, so in the field layer.
	qcBySID := map[string][]QCFinding{}
	for _, f := range s.QC {
		if f.SID != "" {
			qcBySID[f.SID] = append(qcBySID[f.SID], f)
		}
	}
	// State of health: a station whose battery is critically low will stop; one that has already
	// stopped gets the reading as evidence, which names the likely cause of its silence.
	for _, f := range s.QC {
		if f.Station == "" || f.Severity != "fault" {
			continue
		}
		key := strings.Replace(f.Station, "_", ".", 1)
		res := Resource{ID: key, Kind: "station", Layer: LayerField}
		ev := fmt.Sprintf("%s: %s: %s (%s)", key, f.Kind, f.Detail, f.Since.UTC().Format("15:04 UTC"))
		if in, ok := b.incidents["station/"+key]; ok {
			in.Evidence = append(in.Evidence, ev)
			continue
		}
		reason := "the station's state of health is failing (" + f.Kind + ")"
		if f.Kind == "battery-low" {
			reason = "the station's battery is critically low: it will stop when it runs out"
		}
		in := b.root(res, reason, ev)
		for _, st := range s.Streams {
			if st.Network+"."+st.Station == key {
				in.impact(Resource{ID: st.SID, Kind: "stream", Layer: LayerStreams})
			}
		}
	}
	for i := range report.Streams {
		h := &report.Streams[i]
		if h.RootCause != "" {
			continue
		}
		var stream Resource
		var station string
		for _, st := range s.Streams {
			if st.SID == h.SID {
				stream = Resource{ID: st.SID, Kind: "stream", Layer: LayerStreams}
				station = st.Network + "." + st.Station
			}
		}
		for _, f := range qcBySID[h.SID] {
			h.Quality = append(h.Quality, f)
			if f.Severity != "fault" || station == "" {
				continue
			}
			since := " (since " + f.Since.UTC().Format("15:04 UTC") + ")"
			switch f.Kind {
			case "gps-unlocked":
				in := b.root(Resource{ID: station, Kind: "station", Layer: LayerField},
					"the digitiser's GPS is not locked: sample times may drift", station+": "+f.Detail+since)
				in.impact(stream)
				h.RootCause = "station/" + station
			default:
				reason := map[string]string{
					"flatline": "the channel records a constant value: sensor, cable or digitiser channel",
					"dead":     "the channel's signal is far below its own baseline: sensor disconnected or failed",
					"clipping": "the channel is clipping persistently: gain too high or a sensor fault",
					"psd-dead": "the channel's noise PSD sits below the low noise model: sensor dead, disconnected or a wrong response",
				}[f.Kind]
				if reason == "" {
					reason = "the channel fails quality control (" + f.Kind + ")"
				}
				in := b.root(Resource{ID: h.SID, Kind: "channel", Layer: LayerField}, reason, f.Kind+": "+f.Detail+since)
				in.impact(stream)
				h.RootCause = "channel/" + h.SID
			}
		}
	}

	// Applications (layer 6).
	for _, app := range s.Apps {
		ar := Resource{ID: app.Name, Kind: "application", Layer: LayerApplications}
		for _, out := range app.Outputs {
			// An application's freshness is its own declared limit, not a multiple of a sampling interval.
			if t := s.ArchiveEnd[out]; !t.IsZero() && s.Now.Sub(t) <= app.Freshness {
				continue
			}
			inputStale := ""
			for _, inSID := range app.InputsFor[out] {
				if r := streamRoot[inSID]; r != "" {
					inputStale = r
					break
				}
			}
			if inputStale != "" {
				if parts := strings.SplitN(inputStale, "/", 2); len(parts) == 2 {
					if in, ok := b.incidents[inputStale]; ok {
						in.impact(ar)
						continue
					}
				}
			}
			b.root(ar, "the application's output is stale while its inputs are fresh",
				fmt.Sprintf("%s has no data within %s", out, app.Freshness))
		}
	}

	// Segment streams: the latest expected files are missing.
	for _, g := range s.Segments {
		if len(g.Missing) == 0 {
			continue
		}
		since := g.Missing[0].UTC().Format("2006-01-02 15:04 UTC")
		b.root(Resource{ID: g.SID, Kind: "stream", Layer: LayerStreams}, "the stream's latest files have not arrived",
			fmt.Sprintf("%s: %d expected file(s) missing since %s; check the receiver and the station agent's collector",
				g.SID, len(g.Missing), since))
	}

	// Always-on camera feeds the relay cannot pull.
	for _, cam := range s.Cameras {
		b.root(Resource{ID: cam.ID, Kind: "camera-feed", Layer: LayerStreams}, "an always-on camera feed has no picture",
			fmt.Sprintf("feed %s at %s: no picture since %s (limit %d min); check the camera, its link and the relay",
				cam.ID, cam.SiteID, cam.Since.UTC().Format("2006-01-02 15:04 UTC"), cam.Minutes))
	}

	report.At = s.Now
	report.ByLayer = map[string]int{}
	report.Incidents = []Incident{}
	if report.Streams == nil {
		report.Streams = []StreamHops{}
	}
	for _, k := range b.order {
		in := b.incidents[k]
		sort.Slice(in.Impacted, func(i, j int) bool { return in.Impacted[i].ID < in.Impacted[j].ID })
		report.Incidents = append(report.Incidents, *in)
		report.ByLayer[in.Root.Layer]++
	}
	sort.SliceStable(report.Incidents, func(i, j int) bool {
		return layerOrder[report.Incidents[i].Root.Layer] < layerOrder[report.Incidents[j].Root.Layer]
	})
	report.Healthy = len(report.Incidents) == 0
	return report
}

func uplinkEvidence(gs []GatewayState) []string {
	var ev []string
	for _, g := range gs {
		if c, ok := g.cond("PlatformReachable"); g.Reachable && ok && !c.Status {
			ev = append(ev, g.ID+": PlatformReachable=false ("+c.Reason+")")
		}
	}
	if len(ev) == 0 {
		ev = append(ev, "gateway watermarks are fresh and ingest watermarks are stale")
	}
	return ev
}

func latest(gs []GatewayState, sid string) time.Time {
	var t time.Time
	for _, g := range gs {
		if g.Reachable && g.LastEnd[sid].After(t) {
			t = g.LastEnd[sid]
		}
	}
	return t
}

func ptr(t time.Time) *time.Time { return &t }
