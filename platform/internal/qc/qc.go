// Package qc measures the quality of each waveform stream per UTC minute.
//
// Per minute it keeps samples received against expected, gaps, min, max, mean, RMS (about the mean), clipped
// samples (at full scale, or at a lower limit that cuts several peaks off flat), flatness, and a histogram of latency from each record's last sample to its arrival. A minute is final
// Grace after it ends; later records still reach the archive but not that minute's QC, so QC measures realtime
// completeness.
//
// Faults: flatline, clipping, dead (RMS far below the stream's own baseline), GPS unlocked. Warnings: incomplete
// minute, high latency. Information: noise above baseline. High amplitude is never a fault: at a volcano it is
// usually the signal. The baseline is the median RMS of the stream's recent normal minutes, so each sensor is
// judged against itself.
package qc

import (
	"math"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/ppsd"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// LatencyBuckets are the upper bounds, in seconds, of the latency histogram; a last bucket counts the rest. 5 and 15
// are edges so the acceptance criteria (p95 at most 5 s, p99 at most 15 s) are decided exactly.
var LatencyBuckets = []float64{0.5, 1, 2, 3, 5, 7.5, 10, 15, 20, 30, 60, 120, 300}

// Severity of a flag.
const (
	Fault   = "fault"
	Warning = "warning"
	Info    = "info"
)

const (
	FlagFlatline    = "flatline"
	FlagClipping    = "clipping"
	FlagDead        = "dead"
	FlagGPSUnlocked = "gps-unlocked"
	FlagIncomplete  = "incomplete"
	FlagLatency     = "latency"
	FlagNoiseHigh   = "noise-high"
)

// Config holds the thresholds. Zero values take the defaults.
type Config struct {
	ClipLevel        int32         // |sample| at or above this is clipped; default 99.5% of 24-bit full scale
	Grace            time.Duration // a minute is final this long after it ends; default 2 min
	BaselineMinutes  int           // history needed before RMS is judged; default 60
	HistoryMinutes   int           // normal minutes kept for the baseline; default 7 days
	DeadFactor       float64       // RMS below this times the baseline is dead; default 0.1
	DeadMinutes      int           // consecutive minutes before dead is raised; default 5
	HighFactor       float64       // RMS above this times the baseline is noise-high; default 5
	LatencyWarn      float64       // seconds; a minute whose p95 is above this warns; default 15
	IncompleteBelow  float64       // availability below this warns; default 0.95
	GPSUnlockedAfter time.Duration // GPS unlocked for longer than this is a fault; default 10 min
	MinRate          float64       // streams sampled slower than this (derived products such as RSAM) are not QC'd; default 1 Hz
	GPSLocked        *regexp.Regexp
	GPSUnlocked      *regexp.Regexp
	SOH              SOHPatterns // state-of-health patterns; zero value takes DefaultSOHPatterns
	SOHLimits        SOHLimits
	Noise            ppsd.Config // the noise PSD's flags and bands, applied by the ppsd tracker
}

func (c *Config) defaults() {
	if c.ClipLevel == 0 {
		c.ClipLevel = 8346663 // 99.5% of 2^23-1, a 24-bit digitiser's full scale
	}
	if c.Grace == 0 {
		c.Grace = 2 * time.Minute
	}
	if c.BaselineMinutes == 0 {
		c.BaselineMinutes = 60
	}
	if c.HistoryMinutes == 0 {
		c.HistoryMinutes = 7 * 24 * 60
	}
	if c.DeadFactor == 0 {
		c.DeadFactor = 0.1
	}
	if c.DeadMinutes == 0 {
		c.DeadMinutes = 5
	}
	if c.HighFactor == 0 {
		c.HighFactor = 5
	}
	if c.LatencyWarn == 0 {
		c.LatencyWarn = 15
	}
	if c.IncompleteBelow == 0 {
		c.IncompleteBelow = 0.95
	}
	if c.MinRate == 0 {
		c.MinRate = 1
	}
	if c.GPSUnlockedAfter == 0 {
		c.GPSUnlockedAfter = 10 * time.Minute
	}
	// Digitiser status text varies by firmware; these match the common wordings and the settings can replace them.
	if c.GPSUnlocked == nil {
		c.GPSUnlocked = regexp.MustCompile(`(?i)gps[^\n]{0,40}?(unlock|not locked|no fix|no lock|lost|searching)`)
	}
	if c.GPSLocked == nil {
		c.GPSLocked = regexp.MustCompile(`(?i)gps[^\n]{0,40}?(locked|lock|fix)`)
	}
	d := DefaultSOHPatterns()
	if c.SOH.Battery == nil {
		c.SOH.Battery = d.Battery
	}
	if c.SOH.Temperature == nil {
		c.SOH.Temperature = d.Temperature
	}
	if c.SOH.MassPosition == nil {
		c.SOH.MassPosition = d.MassPosition
	}
	c.SOHLimits.defaults()
}

// Minute is one stream's QC for one UTC minute.
type Minute struct {
	SID         string    `json:"sid"`
	Minute      time.Time `json:"minute"`
	SampleRate  float64   `json:"sample_rate"`
	Expected    int       `json:"expected"`
	Samples     int       `json:"samples"`
	Gaps        int       `json:"gaps"`
	Min         int32     `json:"min"`
	Max         int32     `json:"max"`
	Mean        float64   `json:"mean"`
	RMS         float64   `json:"rms"`
	Clipped     int       `json:"clipped"`
	Flat        bool      `json:"flat"`
	LatencyHist []uint32  `json:"latency_hist"`
	LatencyMax  float64   `json:"latency_max"`
}

// Availability is the fraction of expected samples received.
func (m Minute) Availability() float64 {
	if m.Expected == 0 {
		return 0
	}
	return math.Min(1, float64(m.Samples)/float64(m.Expected))
}

// Flag is one active finding.
type Flag struct {
	Kind     string    `json:"kind"`
	Severity string    `json:"severity"`
	Since    time.Time `json:"since"`
	Detail   string    `json:"detail"`
}

// StreamState is a stream's latest QC.
type StreamState struct {
	SID         string  `json:"sid"`
	Last        *Minute `json:"last,omitempty"`
	BaselineRMS float64 `json:"baseline_rms,omitempty"`
	LatencyP95  float64 `json:"latency_p95"`
	Flags       []Flag  `json:"flags"`
	// Noise is the channel's PSD state, for seismic channels (set by the service from its ppsd tracker).
	Noise   *ppsd.Status `json:"noise,omitempty"`
	history []float64    // RMS of normal minutes, oldest first
}

// GPSState is a station's GPS lock as its digitiser reports it.
type GPSState struct {
	Station string    `json:"station"` // NET_STA
	Locked  bool      `json:"locked"`
	Since   time.Time `json:"since"`
	Text    string    `json:"text"`
	Seen    time.Time `json:"seen"`
}

type segment struct{ start, end time.Time } // [start, end] times of the first and last sample

type acc struct {
	minute   time.Time
	rate     float64
	n        int
	sum      float64
	sumsq    float64
	min, max int32
	clipped  int
	top      extreme
	bottom   extreme
	segs     []segment
	hist     []uint32
	latMax   float64
}

// extreme follows a minute's largest (or smallest) value: how many samples have it, and on how many peaks it is held
// for two samples or more. near counts the samples one count short of it: a limit gathers samples on one value, a
// rounded peak spreads them over neighbouring ones.
type extreme struct {
	v                   int32
	n, near, run, peaks int
}

func (x *extreme) add(v int32, beyond bool) {
	next := v-x.v == 1 || x.v-v == 1
	switch {
	case x.n == 0 || beyond:
		near := 0
		if next {
			near = x.n
		}
		*x = extreme{v: v, n: 1, near: near, run: 1}
	case v == x.v:
		x.n++
		if x.run++; x.run == 2 {
			x.peaks++
		}
	default:
		x.run = 0
		if next {
			x.near++
		}
	}
}

const (
	flatPeaks    = 3   // peaks cut off at one value before it counts as the digitiser's limit
	minFlatRange = 200 // counts from peak to peak; in a smaller signal equal samples are only its resolution
)

// flatTopped is how many samples sit at a limit that cuts the peaks off, wherever the digitiser's limit is.
func (a *acc) flatTopped() int {
	n := 0
	if int64(a.max)-int64(a.min) < minFlatRange {
		return 0
	}
	for _, x := range []extreme{a.top, a.bottom} {
		if x.peaks >= flatPeaks && x.n > 3*x.near {
			n += x.n
		}
	}
	return n
}

type stream struct {
	state    StreamState
	open     map[int64]*acc      // minute (Unix seconds) -> accumulator
	seen     map[int64]time.Time // record start (Unix ns) -> when, to drop the second gateway's copy
	flat     time.Time           // start of the current flat streak, zero when none
	clip     time.Time
	dead     time.Time
	deadRun  int
	baseline float64
	sinceRec int // minutes since the baseline was recomputed
	// first is the minute this process first saw the stream in. QC starts reading mid-stream (after a restart or a
	// deploy), so that minute is only partly observed; it is stored, but not judged incomplete.
	first time.Time
}

// Engine accumulates records and produces minutes and flags. It is safe for concurrent use.
type Engine struct {
	cfg     Config
	mu      sync.Mutex
	streams map[string]*stream
	gps     map[string]*GPSState
	soh     map[string]*SOHReading
	sohNew  []SOHReading
}

func New(cfg Config) *Engine {
	cfg.defaults()
	return &Engine{cfg: cfg, streams: map[string]*stream{}, gps: map[string]*GPSState{}, soh: map[string]*SOHReading{}}
}

// SetConfig replaces the thresholds and patterns; minutes still open and the baselines are kept.
func (e *Engine) SetConfig(cfg Config) {
	cfg.defaults()
	e.mu.Lock()
	defer e.mu.Unlock()
	e.cfg = cfg
}

// Grace is how long after its end a minute is final.
func (e *Engine) Grace() time.Duration {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.cfg.Grace
}

// Tuning is the configuration in effect, defaults written out.
func (e *Engine) Tuning() Tuning {
	e.mu.Lock()
	defer e.mu.Unlock()
	return TuningOf(e.cfg)
}

func (e *Engine) get(sid string) *stream {
	s := e.streams[sid]
	if s == nil {
		s = &stream{state: StreamState{SID: sid}, open: map[int64]*acc{}, seen: map[int64]time.Time{}}
		e.streams[sid] = s
	}
	return s
}

// SeedHistory loads a stream's recent normal-minute RMS values (from storage, at start), oldest first.
func (e *Engine) SeedHistory(sid string, rms []float64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	s := e.get(sid)
	s.state.history = append(append([]float64(nil), rms...), s.state.history...)
	if over := len(s.state.history) - e.cfg.HistoryMinutes; over > 0 {
		s.state.history = s.state.history[over:]
	}
	s.baseline = median(s.state.history)
}

// Add takes one record and when it arrived on the platform.
func (e *Engine) Add(rec *mseed3.Record, arrived time.Time) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(rec.Samples) == 0 && len(rec.Text) > 0 { // a status (text) record
		e.status(rec)
		return
	}
	if rec.SampleRate < e.cfg.MinRate || len(rec.Samples) == 0 {
		return // derived streams are checked by the health service's freshness rules, not here
	}
	s := e.get(rec.SID)
	if s.first.IsZero() {
		s.first = rec.Start.Truncate(time.Minute)
	}
	key := rec.Start.UnixNano()
	if _, dup := s.seen[key]; dup {
		return // the other gateway's copy, or a retry
	}
	s.seen[key] = arrived
	period := time.Duration(float64(time.Second) / rec.SampleRate)
	lat := arrived.Sub(rec.End()).Seconds()
	first := true
	for i := 0; i < len(rec.Samples); {
		t := rec.Start.Add(mseed3.SampleOffset(i, rec.SampleRate))
		m := t.Truncate(time.Minute)
		// Samples of this record that fall in minute m.
		j := len(rec.Samples)
		if end := m.Add(time.Minute); rec.End().Add(period / 2).After(end) {
			j = int(math.Ceil(end.Sub(rec.Start).Seconds()*rec.SampleRate - 1e-9))
			if j <= i {
				j = i + 1
			}
			if j > len(rec.Samples) {
				j = len(rec.Samples)
			}
		}
		a := s.open[m.Unix()]
		if a == nil {
			if arrived.Sub(m) > 24*time.Hour {
				i = j
				continue // far too late for realtime QC; the archive has it
			}
			a = &acc{minute: m, rate: rec.SampleRate, min: math.MaxInt32, max: math.MinInt32, hist: make([]uint32, len(LatencyBuckets)+1)}
			s.open[m.Unix()] = a
		}
		for _, v := range rec.Samples[i:j] {
			f := float64(v)
			a.n++
			a.sum += f
			a.sumsq += f * f
			a.top.add(v, v > a.top.v)
			a.bottom.add(v, v < a.bottom.v)
			a.min = min(a.min, v)
			a.max = max(a.max, v)
			if v >= e.cfg.ClipLevel || v <= -e.cfg.ClipLevel {
				a.clipped++
			}
		}
		a.segs = append(a.segs, segment{t, rec.Start.Add(mseed3.SampleOffset(j-1, rec.SampleRate))})
		if first { // the record's latency counts once, in the minute it starts in
			a.hist[bucket(lat)]++
			a.latMax = math.Max(a.latMax, lat)
			first = false
		}
		i = j
	}
}

func bucket(sec float64) int {
	for i, b := range LatencyBuckets {
		if sec <= b {
			return i
		}
	}
	return len(LatencyBuckets)
}

// status reads GPS lock from a status record (text) and keeps it per station.
func (e *Engine) status(rec *mseed3.Record) {
	n, err := mseed3.ParseSID(rec.SID)
	if err != nil {
		return
	}
	text := string(rec.Text)
	e.addSOH(rec, n.Network+"_"+n.Station)
	var locked bool
	switch {
	case e.cfg.GPSUnlocked.MatchString(text):
		locked = false
	case e.cfg.GPSLocked.MatchString(text):
		locked = true
	default:
		return // the block says nothing about GPS
	}
	key := n.Network + "_" + n.Station
	g := e.gps[key]
	at := rec.Start
	if g == nil {
		g = &GPSState{Station: key, Locked: locked, Since: at}
		e.gps[key] = g
	} else if g.Locked != locked && !at.Before(g.Since) {
		g.Locked, g.Since = locked, at
	}
	if at.After(g.Seen) {
		g.Seen = at
		g.Text = strings.TrimSpace(firstLine(text, "gps"))
	}
}

func firstLine(text, containing string) string {
	for _, l := range strings.Split(text, "\n") {
		if strings.Contains(strings.ToLower(l), containing) {
			return l
		}
	}
	return text
}

// Finalize closes every minute that ended at least Grace before now, updates the flags, and returns the minutes.
func (e *Engine) Finalize(now time.Time) []Minute {
	e.mu.Lock()
	defer e.mu.Unlock()
	var out []Minute
	for sid, s := range e.streams {
		keys := make([]int64, 0, len(s.open))
		for k, a := range s.open {
			if !a.minute.Add(time.Minute + e.cfg.Grace).After(now) {
				keys = append(keys, k)
			}
		}
		sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
		for _, k := range keys {
			mm := finish(sid, s.open[k])
			delete(s.open, k)
			e.judge(s, mm)
			out = append(out, mm)
		}
		for k, at := range s.seen {
			if now.Sub(time.Unix(0, k)) > e.cfg.Grace+3*time.Minute && now.Sub(at) > e.cfg.Grace {
				delete(s.seen, k)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].Minute.Equal(out[j].Minute) {
			return out[i].Minute.Before(out[j].Minute)
		}
		return out[i].SID < out[j].SID
	})
	return out
}

func finish(sid string, a *acc) Minute {
	m := Minute{SID: sid, Minute: a.minute, SampleRate: a.rate, Expected: int(math.Round(60 * a.rate)), Samples: a.n,
		Clipped: max(a.clipped, a.flatTopped()), LatencyHist: a.hist, LatencyMax: math.Round(a.latMax*1000) / 1000}
	if a.n > 0 {
		m.Min, m.Max = a.min, a.max
		m.Mean = a.sum / float64(a.n)
		m.RMS = math.Sqrt(math.Max(0, a.sumsq/float64(a.n)-m.Mean*m.Mean))
		m.Flat = a.min == a.max && float64(a.n) >= 0.9*float64(m.Expected)
	}
	// Gaps: holes longer than 1.5 sample periods between the samples received, including at the minute's edges.
	period := time.Duration(float64(time.Second) / a.rate)
	tol := period + period/2
	sort.Slice(a.segs, func(i, j int) bool { return a.segs[i].start.Before(a.segs[j].start) })
	cursor := a.minute.Add(-period) // the previous sample would sit one period before the minute
	for _, sg := range a.segs {
		if sg.start.Sub(cursor) > tol {
			m.Gaps++
		}
		if sg.end.After(cursor) {
			cursor = sg.end
		}
	}
	if a.minute.Add(time.Minute).Sub(cursor) > tol {
		m.Gaps++
	}
	return m
}

// judge updates a stream's flags with a newly final minute. Minutes arrive in order per stream.
func (e *Engine) judge(s *stream, m Minute) {
	st := &s.state
	if st.Last != nil && !m.Minute.After(st.Last.Minute) {
		return // a late minute older than the latest; it is stored but does not move the flags back in time
	}
	mc := m
	st.Last = &mc
	st.LatencyP95 = Quantile(m.LatencyHist, 0.95)
	flags := []Flag{}
	keep := func(kind string, since *time.Time, cond bool, sev, detail string) {
		if !cond {
			*since = time.Time{}
			return
		}
		if since.IsZero() {
			*since = m.Minute
		}
		flags = append(flags, Flag{Kind: kind, Severity: sev, Since: *since, Detail: detail})
	}
	keep(FlagFlatline, &s.flat, m.Flat, Fault, "every sample in the minute is "+itoa(int64(m.Min)))
	// A large earthquake clips for seconds; clipping that persists for 10 minutes is a gain or sensor fault.
	clipSev := Warning
	if !s.clip.IsZero() && m.Minute.Sub(s.clip) >= 10*time.Minute {
		clipSev = Fault
	}
	keep(FlagClipping, &s.clip, m.Clipped > 0, clipSev, itoa(int64(m.Clipped))+" samples at the limit")

	normal := !m.Flat && m.Availability() >= 0.9
	judged := len(st.history) >= e.cfg.BaselineMinutes && s.baseline > 0
	low := normal && judged && m.RMS < e.cfg.DeadFactor*s.baseline
	if low {
		s.deadRun++
	} else {
		s.deadRun = 0
	}
	keep(FlagDead, &s.dead, s.deadRun >= e.cfg.DeadMinutes, Fault,
		"RMS "+ftoa(m.RMS)+" is under "+ftoa(e.cfg.DeadFactor)+"× its baseline "+ftoa(s.baseline))
	if a := m.Availability(); a < e.cfg.IncompleteBelow && m.Minute.After(s.first) {
		flags = append(flags, Flag{Kind: FlagIncomplete, Severity: Warning, Since: m.Minute,
			Detail: ftoa(math.Round(a*1000)/10) + "% of samples within " + e.cfg.Grace.String()})
	}
	if st.LatencyP95 > e.cfg.LatencyWarn {
		flags = append(flags, Flag{Kind: FlagLatency, Severity: Warning, Since: m.Minute,
			Detail: "p95 latency above " + ftoa(e.cfg.LatencyWarn) + " s"})
	}
	if normal && judged && m.RMS > e.cfg.HighFactor*s.baseline {
		flags = append(flags, Flag{Kind: FlagNoiseHigh, Severity: Info, Since: m.Minute,
			Detail: "RMS " + ftoa(m.RMS) + " is " + ftoa(math.Round(m.RMS/s.baseline*10)/10) + "× its baseline"})
	}
	st.Flags = flags

	// The baseline learns only from normal minutes that are not themselves dead, and is recomputed every 10.
	if normal && !low {
		st.history = append(st.history, m.RMS)
		if over := len(st.history) - e.cfg.HistoryMinutes; over > 0 {
			st.history = st.history[over:]
		}
		s.sinceRec++
		if s.baseline == 0 || s.sinceRec >= 10 {
			s.baseline, s.sinceRec = median(st.history), 0
		}
	}
	st.BaselineRMS = math.Round(s.baseline*100) / 100
}

// State returns every stream's latest QC and every station's GPS state, with GPS faults added to the stations'
// streams.
func (e *Engine) State(now time.Time) ([]StreamState, []GPSState) {
	e.mu.Lock()
	defer e.mu.Unlock()
	var gps []GPSState
	unlocked := map[string]Flag{}
	for k, g := range e.gps {
		gps = append(gps, *g)
		if !g.Locked && now.Sub(g.Since) > e.cfg.GPSUnlockedAfter {
			unlocked[k] = Flag{Kind: FlagGPSUnlocked, Severity: Fault, Since: g.Since, Detail: g.Text}
		}
	}
	sort.Slice(gps, func(i, j int) bool { return gps[i].Station < gps[j].Station })
	out := make([]StreamState, 0, len(e.streams))
	for sid, s := range e.streams {
		st := s.state
		st.Flags = append([]Flag{}, st.Flags...)
		if n, err := mseed3.ParseSID(sid); err == nil {
			if f, ok := unlocked[n.Network+"_"+n.Station]; ok {
				st.Flags = append(st.Flags, f)
			}
		}
		if st.Last == nil && len(st.Flags) == 0 {
			continue
		}
		st.history = nil
		out = append(out, st)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SID < out[j].SID })
	return out, gps
}

// Quantile returns the latency, in seconds, below which a fraction q of the histogram falls (the bucket's upper
// bound; the overflow bucket reports +Inf).
func Quantile(hist []uint32, q float64) float64 {
	var total uint64
	for _, c := range hist {
		total += uint64(c)
	}
	if total == 0 {
		return 0
	}
	need := uint64(math.Ceil(q * float64(total)))
	var run uint64
	for i, c := range hist {
		run += uint64(c)
		if run >= need {
			if i < len(LatencyBuckets) {
				return LatencyBuckets[i]
			}
			return math.Inf(1)
		}
	}
	return math.Inf(1)
}

func median(xs []float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	c := append([]float64(nil), xs...)
	sort.Float64s(c)
	if len(c)%2 == 1 {
		return c[len(c)/2]
	}
	return (c[len(c)/2-1] + c[len(c)/2]) / 2
}
