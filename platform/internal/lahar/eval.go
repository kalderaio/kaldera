package lahar

import (
	"math"
	"slices"
	"sort"
	"time"
)

const (
	// flowHold keeps a river at "flow" this long after a detection unless it is rejected.
	flowHold = 3 * time.Hour
	// historyWindow is the alarm history returned.
	historyWindow = 48 * time.Hour
	// lookback is the rain a river's state is judged on: the antecedent week before the event and a month of
	// effective antecedent rainfall.
	lookback = 31 * 24 * time.Hour
	// A gauge is late after reportLate without data and stopped after reportStopped.
	reportLate    = 20 * time.Minute
	reportStopped = 60 * time.Minute
	// A detector with nothing for detectorQuiet is offline.
	detectorQuiet = 20 * time.Minute
)

func gridStart(t time.Time, step time.Duration) time.Time { return t.UTC().Truncate(step) }

// rainSeries is a source's rain per step over [from, to), missing where it sent nothing.
func rainSeries(t tx, source string, from, to time.Time, step time.Duration) series {
	n := int(to.Sub(from) / step)
	if n < 0 {
		n = 0
	}
	got := t.bucketed(source, from, to, step, false)
	out := make(series, n)
	for i := range out {
		if v, ok := got[from.Add(time.Duration(i)*step).Unix()]; ok {
			out[i] = v
		} else {
			out[i] = missing
		}
	}
	return out
}

func ampSeries(t tx, source string, from, to time.Time, step time.Duration) series {
	n := int(to.Sub(from) / step)
	if n < 0 {
		n = 0
	}
	got := t.bucketed(source, from, to, step, true)
	out := make(series, n)
	for i := range out {
		if v, ok := got[from.Add(time.Duration(i)*step).Unix()]; ok {
			out[i] = v
		} else {
			out[i] = missing
		}
	}
	return out
}

// snapshot evaluates everything at one moment, reading each series once.
type snapshot struct {
	t         tx
	now       time.Time
	from, end time.Time
	rivers    []River
	gauges    []Gauge
	detectors []Detector
	events    []FlowEvent
	points    []Point
	gaugeVals map[string]series
	riverVals map[string]series
}

func newSnapshot(t tx, now time.Time) *snapshot {
	end := gridStart(now, rainStep)
	return &snapshot{t: t, now: now, from: gridStart(now.Add(-lookback), rainStep), end: end, rivers: allRivers(t, ""), gauges: allGauges(t),
		detectors: allDetectors(t, ""), events: allFlowEvents(t, ""), points: allPoints(t, ""), gaugeVals: map[string]series{}, riverVals: map[string]series{}}
}

func (s *snapshot) n() int { return int(s.end.Sub(s.from) / rainStep) }

func (s *snapshot) gaugeValues(id string) series {
	if v, ok := s.gaugeVals[id]; ok {
		return v
	}
	v := rainSeries(s.t, "gauge:"+id, s.from, s.end, rainStep)
	s.gaugeVals[id] = v
	return v
}

func (s *snapshot) riverGauges(r *River) []Gauge {
	var out []Gauge
	for _, g := range s.gauges {
		if g.Active && slices.Contains(g.RiverIDs, r.ID) {
			out = append(out, g)
		}
	}
	return out
}

func (s *snapshot) riverValues(r *River) series {
	if v, ok := s.riverVals[r.ID]; ok {
		return v
	}
	var list []series
	for _, g := range s.riverGauges(r) {
		list = append(list, s.gaugeValues(g.ID))
	}
	v := meanSeries(list, s.n())
	s.riverVals[r.ID] = v
	return v
}

func (s *snapshot) gaugeStatus(g *Gauge) GaugeStatus {
	v := s.gaugeValues(g.ID)
	last := -1
	for i := len(v) - 1; i >= 0; i-- {
		if !isMissing(v[i]) {
			last = i
			break
		}
	}
	st := GaugeStatus{GaugeID: g.ID, Totals: totalsOf(v, s.from, rainStep), State: "stopped"}
	if last >= 0 {
		at := s.from.Add(time.Duration(last+1) * rainStep)
		st.LastAt = &at
		switch age := s.now.Sub(at); {
		case age <= reportLate:
			st.State = "reporting"
		case age <= reportStopped:
			st.State = "late"
		}
	}
	day := lastSteps(v, int(24*time.Hour/rainStep))
	present := 0
	for _, x := range day {
		if !isMissing(x) {
			present++
		}
	}
	st.Completeness24h = round2(float64(present) / float64(24*time.Hour/rainStep))
	return st
}

func (s *snapshot) river(id string) *River {
	for i := range s.rivers {
		if s.rivers[i].ID == id {
			return &s.rivers[i]
		}
	}
	return nil
}

func (s *snapshot) detectorStatus(d *Detector) DetectorStatus {
	from := gridStart(s.now.Add(-detectorQuiet), time.Minute)
	v := ampSeries(s.t, "detector:"+d.ID, from, s.now.Add(time.Second), time.Minute)
	for i := len(v) - 1; i >= 0; i-- {
		if isMissing(v[i]) {
			continue
		}
		at := from.Add(time.Duration(i) * time.Minute)
		st := DetectorStatus{DetectorID: d.ID, State: "quiet", Amplitude: ptr(math.Round(v[i])), LastAt: &at}
		if r := s.river(d.RiverID); r != nil && d.Kind != "water_level" {
			switch {
			case v[i] >= r.Thresholds.Flow.Detection:
				st.State = "flow"
			case v[i] >= r.Thresholds.Flow.Watch:
				st.State = "elevated"
			}
		}
		if !d.Active {
			st.State = "offline"
		}
		return st
	}
	return DetectorStatus{DetectorID: d.ID, State: "offline"}
}

func (s *snapshot) riverStatus(r *River) RiverStatus {
	t := totalsOf(s.riverValues(r), s.from, rainStep)
	return RiverStatus{RiverID: r.ID, Rain: t, Levels: rainLevels(t, r.Thresholds)}
}

// flowAt is the detection that holds a river at "flow" at a moment, if any.
func (s *snapshot) flowAt(river string, at time.Time) *FlowEvent {
	for i := range s.events {
		e := &s.events[i]
		if e.RiverID != river {
			continue
		}
		until := e.DetectedAt.Add(flowHold)
		if e.Status == "rejected" && e.Review != nil {
			until = e.Review.At
		}
		if !at.Before(e.DetectedAt) && at.Before(until) {
			return e
		}
	}
	return nil
}

// rainHistory is the rain level at each step of the history window, from rolling totals and the storm total.
func (s *snapshot) rainHistory(r *River) []string {
	v := s.riverValues(r)
	perHour := int(time.Hour / rainStep)
	r1, r3, r24 := rolling(v, perHour), rolling(v, 3*perHour), rolling(v, 24*perHour)
	startIdx := max(0, len(v)-int(historyWindow/rainStep))
	dryGap := dryHours * perHour
	out := []string{}
	evStart, lastWet, cum := -1, -1, 0.0
	for i := range v {
		x := val(v[i])
		if x*float64(perHour) >= dryMM {
			if evStart < 0 {
				evStart, cum = i, 0
			}
			lastWet = i
		} else if evStart >= 0 && i-lastWet >= dryGap {
			evStart = -1
		}
		if evStart >= 0 {
			cum += x
		}
		if i < startIdx {
			continue
		}
		t := Totals{R1h: val(r1[i]), R3h: val(r3[i]), R24h: val(r24[i])}
		if evStart >= 0 {
			t.EventMM = cum
			t.EventHours = float64(lastWet-evStart+1) * rainStep.Hours()
		}
		lv := rainLevels(t, r.Thresholds)
		out = append(out, worst(lv["rain_1h"], lv["rain_3h"], lv["rain_24h"], lv["event_total"], lv["id_curve"]))
	}
	return out
}

func (s *snapshot) alarm(r *River) Alarm {
	status := s.riverStatus(r)
	reasons := rainReasons(status.Rain, r.Thresholds)
	flow := s.flowAt(r.ID, s.now)
	if flow != nil {
		first := Reason{Kind: "flow", Level: "flow", Threshold: r.Thresholds.Flow.Detection}
		if len(flow.Stations) > 0 {
			first.Value = flow.Stations[0].Peak
			first.DetectorID = ptr(flow.Stations[0].DetectorID)
		}
		reasons = append([]Reason{first}, reasons...)
	}
	levels := make([]string, len(reasons))
	for i, x := range reasons {
		levels[i] = x.Level
	}
	state := worst(levels...)
	rain := s.rainHistory(r)
	t0 := s.from.Add(time.Duration(len(s.riverValues(r))-len(rain)) * rainStep)
	history := []StateAt{}
	for i, lv := range rain {
		at := t0.Add(time.Duration(i) * rainStep)
		st := lv
		if s.flowAt(r.ID, at.Add(rainStep-time.Millisecond)) != nil {
			st = "flow"
		}
		if i == len(rain)-1 {
			st = state
		}
		if len(history) == 0 || history[len(history)-1].State != st {
			history = append(history, StateAt{State: st, At: at})
		}
	}
	since := s.now
	if len(history) > 0 {
		since = history[len(history)-1].At
	}
	var rec AlarmRecord
	s.t.get(kAlarms, r.ID, &rec)
	a := Alarm{Name: nameOf("lahar_alarm", r.ID), RiverID: r.ID, State: state, Since: since, Reasons: reasons, History: history, Warnings: nz(rec.Warnings)}
	sort.SliceStable(a.Warnings, func(i, j int) bool { return a.Warnings[i].At.After(a.Warnings[j].At) })
	if rec.Ack != nil && rec.Ack.Since.Equal(since) && state != "normal" {
		a.Acknowledged = &AckOut{By: rec.Ack.By, At: rec.Ack.At, Note: rec.Ack.Note}
	}
	if flow != nil {
		a.FlowEventID = ptr(flow.ID)
	}
	return a
}

// flowEvent fills in what is derived: the front speed and the arrival estimates downstream.
func (s *snapshot) flowEvent(e FlowEvent) FlowEvent {
	km := map[string]float64{}
	for _, d := range s.detectors {
		km[d.ID] = d.DistanceKm
	}
	var sights []sightingAt
	for _, st := range e.Stations {
		if k, ok := km[st.DetectorID]; ok {
			sights = append(sights, sightingAt{km: k, onset: st.Onset})
		}
	}
	sort.SliceStable(sights, func(i, j int) bool { return sights[i].km < sights[j].km })
	var pts []Point
	for _, p := range s.points {
		if p.RiverID == e.RiverID {
			pts = append(pts, p)
		}
	}
	e.Name = nameOf("flow_event", e.ID)
	e.FrontSpeed = frontSpeed(sights)
	e.Arrivals = arrivals(pts, sights, e.FrontSpeed, s.now)
	return e
}

type Overview struct {
	VolcanoID string           `json:"volcano_id"`
	At        time.Time        `json:"at"`
	Rivers    []RiverStatus    `json:"rivers"`
	Alarms    []Alarm          `json:"alarms"`
	Gauges    []GaugeStatus    `json:"gauges"`
	Detectors []DetectorStatus `json:"detectors"`
}

func (s *snapshot) overview(volcano string) Overview {
	o := Overview{VolcanoID: volcano, At: s.now, Rivers: []RiverStatus{}, Alarms: []Alarm{}, Gauges: []GaugeStatus{}, Detectors: []DetectorStatus{}}
	ids := map[string]bool{}
	for i := range s.rivers {
		r := &s.rivers[i]
		if volcano != "" && r.VolcanoID != volcano {
			continue
		}
		if o.VolcanoID == "" {
			o.VolcanoID = r.VolcanoID
		}
		ids[r.ID] = true
		o.Rivers = append(o.Rivers, s.riverStatus(r))
		o.Alarms = append(o.Alarms, s.alarm(r))
	}
	for i := range s.gauges {
		g := &s.gauges[i]
		keep := len(g.RiverIDs) == 0
		for _, id := range g.RiverIDs {
			keep = keep || ids[id]
		}
		if keep {
			o.Gauges = append(o.Gauges, s.gaugeStatus(g))
		}
	}
	for i := range s.detectors {
		if ids[s.detectors[i].RiverID] {
			o.Detectors = append(o.Detectors, s.detectorStatus(&s.detectors[i]))
		}
	}
	return o
}
