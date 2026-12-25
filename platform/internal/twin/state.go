package twin

import (
	"math"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Poll is one reading of the sources. A source that did not answer keeps its last good reading, so a short outage
// of one service does not make the network disappear; Failed names the sources that did not answer this time.
type Poll struct {
	At       time.Time
	Doc      *wire.NetworkDocument
	Gateways []Gateway
	Stations []StationStatus
	QC       *QCReport
	Failed   map[string]string
}

// World is the twin now: the graph, every node's state, and the poll they were computed from.
type World struct {
	At     time.Time
	Graph  *Graph
	States map[string]NodeState
	Poll   *Poll
	// Limits are quality control's state-of-health limits, for forecasts.
	Limits Limits
}

// Limits are the levels conditions are judged and forecast against. Battery and mass position come from quality
// control; the others are the twin's own settings.
type Limits struct {
	BatteryWarningV, BatteryFaultV     float64
	MassWarningPct, MassFaultPct       float64
	StorageWarningPct, StorageFaultPct float64
	LossWarningPct, LossFaultPct       float64
}

var DefaultLimits = Limits{BatteryWarningV: 12, BatteryFaultV: 11.5, MassWarningPct: 50, MassFaultPct: 90,
	StorageWarningPct: 80, StorageFaultPct: 95, LossWarningPct: 5, LossFaultPct: 20}

func gatewayInfos(gws []Gateway, doc *wire.NetworkDocument) []GatewayInfo {
	codes := map[string]bool{}
	if doc != nil {
		for _, s := range doc.Sites {
			if s.Kind == wire.SiteStation && s.Code != "" {
				codes[s.Code] = true
			}
		}
	}
	out := make([]GatewayInfo, 0, len(gws))
	for _, g := range gws {
		info := GatewayInfo{ID: g.ID, Name: g.Name}
		set := map[string]bool{}
		for _, s := range g.Status.Streams {
			info.Streams = append(info.Streams, s.SID)
			if st := stationOfSID(s.SID); codes[st] {
				set[st] = true
			}
		}
		info.Stations = keys(set)
		out = append(out, info)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// NewWorld builds the graph and computes every node's condition from one poll.
func NewWorld(p *Poll) *World {
	w := &World{At: p.At, Poll: p, States: map[string]NodeState{}, Limits: DefaultLimits}
	if p.QC != nil {
		if p.QC.Limits.BatteryWarningV > 0 {
			w.Limits.BatteryWarningV = p.QC.Limits.BatteryWarningV
		}
		if p.QC.Limits.BatteryFaultV > 0 {
			w.Limits.BatteryFaultV = p.QC.Limits.BatteryFaultV
		}
		if p.QC.Limits.MassWarningPct > 0 {
			w.Limits.MassWarningPct = p.QC.Limits.MassWarningPct
		}
	}
	if p.Doc == nil {
		w.Graph = &Graph{GeneratedAt: p.At.UTC(), Nodes: []Node{}, Edges: []Edge{}}
		return w
	}
	dev := map[string][]string{}
	for _, s := range p.Stations {
		for _, c := range s.Channels {
			dev[s.StationID] = append(dev[s.StationID], c.ID)
		}
	}
	w.Graph = BuildGraph(p.Doc, gatewayInfos(p.Gateways, p.Doc), dev, p.At)
	w.computeStates()
	return w
}

func (w *World) computeStates() {
	g, p := w.Graph, w.Poll
	idx := g.index()
	roots := map[string]string{}
	probes := map[string]GatewayLink{}
	for _, gw := range p.Gateways {
		for _, l := range gw.Status.Links {
			// A link probed by both gateways is down only when neither reaches it.
			if prev, ok := probes[l.LinkID]; !ok || !prev.Up {
				probes[l.LinkID] = l
			}
		}
		if _, ok := idx[gatewayID(gw.ID)]; ok && !gw.Online {
			roots[gatewayID(gw.ID)] = "gateway-offline"
		}
	}
	for id, l := range probes {
		if _, ok := idx[id]; ok && !l.Up {
			roots[id] = "link-down"
		}
	}

	type stationQC struct {
		latency      *float64
		noise        *float64
		completeness *float64
		dead, known  int
		flags        []string
	}
	qcBy := map[string]*stationQC{}
	at := func(st string) *stationQC {
		if qcBy[st] == nil {
			qcBy[st] = &stationQC{}
		}
		return qcBy[st]
	}
	type soh struct {
		battery, temp, mass *float64
		flags               []string
	}
	sohBy := map[string]soh{}
	gpsBy := map[string]bool{}
	if p.QC != nil {
		for _, s := range p.QC.Streams {
			st := stationOfSID(s.SID)
			if _, ok := idx[st]; !ok || strings.HasSuffix(s.SID, "_L_O_G") {
				continue
			}
			q := at(st)
			q.known++
			if s.LatencyP95 != nil && (q.latency == nil || *s.LatencyP95 > *q.latency) {
				q.latency = fptr(*s.LatencyP95)
			}
			if s.Noise != nil && s.Noise.NLNMDistanceDB != nil && (q.noise == nil || *s.Noise.NLNMDistanceDB > *q.noise) {
				q.noise = fptr(*s.Noise.NLNMDistanceDB)
			}
			for _, f := range s.Flags {
				if f.Kind == "dead" && f.Severity == "fault" {
					q.dead++
				} else if f.Severity == "fault" || f.Severity == "warning" {
					q.flags = append(q.flags, "qc:"+f.Kind)
				}
			}
		}
		for _, s := range p.QC.SOH {
			code := s.Station[strings.LastIndex(s.Station, "_")+1:]
			x := soh{battery: s.BatteryV, temp: s.TemperatureC}
			if len(s.MassPct) > 0 {
				m := 0.0
				for _, v := range s.MassPct {
					m = math.Max(m, math.Abs(v))
				}
				x.mass = fptr(m)
			}
			for _, f := range s.Flags {
				if f.Severity == "info" {
					continue
				}
				k := f.Kind
				if k == "battery-low" && f.Severity == "fault" {
					k = "battery-fault"
				}
				x.flags = append(x.flags, k)
			}
			sohBy[code] = x
		}
		for _, s := range p.QC.GPS {
			gpsBy[s.Station[strings.LastIndex(s.Station, "_")+1:]] = s.Locked
		}
	}
	own := map[string][]string{}
	for st, q := range qcBy {
		if q.known > 0 && q.dead == q.known {
			roots[st] = "no-data"
		} else if q.dead > 0 {
			own[st] = append(own[st], "streams-stopped")
		}
		if q.known > 0 {
			q.completeness = fptr(round(100*float64(q.known-q.dead)/float64(q.known), 1))
		}
	}
	devBy := map[string]StationStatus{}
	for _, s := range p.Stations {
		devBy[s.StationID] = s
	}

	failed := keys(roots)
	fx := g.Propagate(failed)
	for _, n := range g.Nodes {
		s := NodeState{ID: n.ID, Condition: OK, Reasons: []string{}}
		if e, ok := fx[n.ID]; ok {
			if e.Effect == Down {
				s.Condition = Down
				if len(e.Path) == 1 {
					s.Reasons = []string{roots[n.ID]}
				} else {
					s.Reasons = []string{"upstream:" + e.Path[len(e.Path)-1]}
				}
			} else {
				s.Condition = Degraded
				s.Reasons = []string{"redundancy:" + e.Path[len(e.Path)-1]}
			}
		}
		switch n.Kind {
		case "station":
			m := &Metrics{}
			x, hasSOH := sohBy[n.Station]
			q := qcBy[n.Station]
			if hasSOH {
				m.BatteryV, m.TemperatureC, m.MassMaxPct = x.battery, x.temp, x.mass
			}
			if q != nil {
				m.LatencyS, m.CompletenessPct, m.NoiseDB = q.latency, q.completeness, q.noise
			}
			if s.Condition == Down {
				m.CompletenessPct = fptr(0)
			}
			var flags []string
			flags = append(flags, own[n.ID]...)
			flags = append(flags, x.flags...)
			if q != nil {
				flags = append(flags, q.flags...)
			}
			if locked, ok := gpsBy[n.Station]; ok && !locked && !slices.Contains(flags, "gps-unlocked") {
				flags = append(flags, "gps-unlocked")
			}
			d, hasDev := devBy[n.Station]
			if hasDev && d.Status == "offline" {
				flags = append(flags, "agent-offline")
			}
			if s.Condition != Down && len(flags) > 0 {
				s.Condition = Degraded
				s.Reasons = append(s.Reasons, dedupe(flags)...)
			}
			if !hasSOH && q == nil && s.Condition == OK && p.QC == nil {
				s.Condition, s.Reasons = Unknown, []string{}
			}
			s.Metrics = m
			if hasDev && d.Status != "never_seen" {
				desiredAgent := d.AgentVersion
				if d.Agent != nil && d.Agent.Version != "" {
					desiredAgent = d.Agent.Version
				}
				chans := make([]string, 0, len(d.Channels))
				for _, c := range d.Channels {
					chans = append(chans, c.ID)
				}
				s.Desired = &StationConfig{AgentVersion: desiredAgent, ConfigVersion: d.DesiredVersion, SampleIntervalMs: d.SampleIntervalMs, Channels: chans}
				// The agent fetches its desired state with every heartbeat: an online agent has the desired version.
				rep := StationConfig{AgentVersion: d.AgentVersion, SampleIntervalMs: d.SampleIntervalMs, Channels: chans}
				if d.Status == "online" {
					rep.ConfigVersion = d.DesiredVersion
				}
				s.Reported = &rep
			}
		case "link":
			m := &Metrics{}
			if l, ok := probes[n.ID]; ok {
				if l.Up && l.RTTMs != nil {
					m.RTTMs = fptr(round(*l.RTTMs, 1))
				}
				if l.Loss != nil {
					m.LossPct = fptr(round(*l.Loss*100, 1))
				}
				if !l.Up {
					m.LossPct = fptr(100)
				}
				if s.Condition == OK && l.Loss != nil && *l.Loss*100 >= w.Limits.LossFaultPct {
					s.Condition, s.Reasons = Degraded, []string{"link-loss"}
				}
			}
			s.Metrics = m
		case "host":
			s.Metrics = &Metrics{}
		}
		w.States[n.ID] = s
	}
}

func dedupe(in []string) []string {
	var out []string
	for _, s := range in {
		if !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}
