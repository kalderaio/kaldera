package ppsd

import (
	"math"
	"sort"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Status is a channel's PPSD state, as QC reports it with the stream.
type Status struct {
	Response string `json:"response"` // full, sensitivity or none
	Units    string `json:"units,omitempty"`
	// LastSegment is when the latest stored hour started.
	LastSegment    *time.Time `json:"last_segment,omitempty"`
	NLNMDistanceDB *float64   `json:"nlnm_distance_db"`
	BelowNLNMPct   *float64   `json:"below_nlnm_pct"`
	AboveNHNMPct   *float64   `json:"above_nhnm_pct"`
}

// ChannelState is a channel's status and flags.
type ChannelState struct {
	SID string `json:"sid"`
	Status
	Flags []Flag `json:"flags"`
}

type half struct {
	start time.Time
	spec  *spectrum
}

type channel struct {
	mu       sync.Mutex
	sid      string
	rate     float64
	n        int
	buf      []float32
	next     time.Time // when the next sample is due; zero without a run
	cur      *half
	prev     *half
	recent   []Segment // the segments of the last FlagHours, oldest first
	status   Status
	deadAt   time.Time
	noisyAt  time.Time
	flags    []Flag
	corr     *corrector
	corrFrom *inventory.Inventory
	factors  []float32 // corr at each FFT bin, for the current window length
}

// Tracker accumulates every seismic channel's records and closes a segment every half hour. Add, Tick, Take and the
// readers are safe for concurrent use.
type Tracker struct {
	mu       sync.Mutex
	cfg      Config
	inv      *inventory.Inventory
	index    *inventory.Index
	channels map[string]*channel
	ready    []Segment
	// Late is how long after a half hour ends it is closed when its last samples have not arrived; default 5 min.
	Late time.Duration
}

func NewTracker(cfg Config) *Tracker {
	cfg.Defaults()
	return &Tracker{cfg: cfg, channels: map[string]*channel{}, Late: 5 * time.Minute}
}

func (t *Tracker) SetConfig(cfg Config) {
	cfg.Defaults()
	t.mu.Lock()
	t.cfg = cfg
	t.mu.Unlock()
}

func (t *Tracker) Config() Config {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.cfg
}

// SetInventory gives the stream epochs and their responses.
func (t *Tracker) SetInventory(inv *inventory.Inventory) {
	t.mu.Lock()
	t.inv, t.index = inv, inventory.NewIndex(inv)
	t.mu.Unlock()
}

// lookup returns the channel for a record, nil when it is not seismic or there is no inventory yet.
func (t *Tracker) lookup(rec *mseed3.Record) (*channel, Config) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.index == nil {
		return nil, t.cfg
	}
	c := t.channels[rec.SID]
	if c != nil && c.corrFrom == t.inv {
		return c, t.cfg
	}
	st, err := t.index.Find(rec.SID, rec.Start)
	if err != nil || st.Kind != inventory.KindWaveform {
		return nil, t.cfg
	}
	corr, kind := correctorFor(st)
	if kind == "" {
		delete(t.channels, rec.SID)
		return nil, t.cfg
	}
	if c == nil {
		c = &channel{sid: rec.SID}
		t.channels[rec.SID] = c
	}
	c.mu.Lock()
	c.corr, c.corrFrom, c.factors = corr, t.inv, nil
	c.status.Response = kind
	c.status.Units = ""
	if corr != nil {
		c.status.Units = corr.units
	}
	c.mu.Unlock()
	return c, t.cfg
}

// Add takes one record.
func (t *Tracker) Add(rec *mseed3.Record) {
	if rec.SampleRate <= 0 || len(rec.Samples) == 0 {
		return
	}
	c, cfg := t.lookup(rec)
	if c == nil {
		return
	}
	segs := c.add(rec, cfg)
	if len(segs) > 0 {
		t.mu.Lock()
		t.ready = append(t.ready, segs...)
		t.mu.Unlock()
	}
}

func (c *channel) add(rec *mseed3.Record, cfg Config) []Segment {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.corr == nil {
		return nil
	}
	if rec.SampleRate != c.rate {
		c.rate, c.n, c.factors = rec.SampleRate, windowLength(rec.SampleRate), nil
		c.buf, c.next, c.cur, c.prev = nil, time.Time{}, nil, nil
	}
	period := time.Duration(float64(time.Second) / c.rate)
	tol := period + period/2
	if !c.next.IsZero() {
		switch d := rec.Start.Sub(c.next); {
		case d < -tol:
			return nil // the other gateway's copy, a retry, or a late record: the run has moved past it
		case d > tol:
			c.buf, c.next = c.buf[:0], time.Time{}
		}
	}
	var out []Segment
	for i := 0; i < len(rec.Samples); {
		at := rec.Start.Add(mseed3.SampleOffset(i, c.rate))
		start := at.Truncate(Half)
		if c.cur == nil || !c.cur.start.Equal(start) {
			if c.cur != nil {
				if s, ok := c.close(cfg); ok {
					out = append(out, s)
				}
			}
			c.cur, c.buf = &half{start: start, spec: newSpectrum(c.rate, c.n)}, c.buf[:0]
		}
		j := len(rec.Samples)
		if end := start.Add(Half); rec.End().Add(period / 2).After(end) {
			j = int(math.Ceil(end.Sub(rec.Start).Seconds()*c.rate - 1e-9))
			j = min(max(j, i+1), len(rec.Samples))
		}
		for _, v := range rec.Samples[i:j] {
			c.buf = append(c.buf, float32(v))
		}
		step := c.n / 4
		for len(c.buf) >= c.n {
			c.cur.spec.add(c.buf[:c.n])
			c.buf = c.buf[:copy(c.buf, c.buf[step:])]
		}
		i = j
	}
	c.next = rec.End().Add(period)
	return out
}

func (c *channel) binFactors() []float32 {
	if len(c.factors) != c.n/2+1 {
		c.factors = binFactors(c.corr, c.rate, c.n)
	}
	return c.factors
}

// maxWindows is how many windows a full half hour holds.
func (c *channel) maxWindows() int {
	samples := int(Half.Seconds() * c.rate)
	if samples < c.n {
		return 0
	}
	return (samples-c.n)/(c.n/4) + 1
}

// close ends the current half hour; with the half before it, adjacent, it makes a segment when enough windows were
// taken.
func (c *channel) close(cfg Config) (Segment, bool) {
	cur, prev := c.cur, c.prev
	c.prev, c.cur = cur, nil
	if prev == nil || !prev.start.Add(Half).Equal(cur.start) || cur.spec.n != prev.spec.n {
		return Segment{}, false
	}
	sum := prev.spec.clone()
	sum.merge(cur.spec)
	if float64(sum.count) < cfg.MinCoverage*float64(2*c.maxWindows()) || sum.count == 0 {
		return Segment{}, false
	}
	seg := Segment{SID: c.sid, Start: prev.start, Curve: smooth(sum.density(), c.rate, c.n, c.binFactors()), Response: c.corr.kind, Windows: sum.count}
	c.remember(seg, cfg)
	return seg, true
}

// remember keeps a segment for the flags and judges them again.
func (c *channel) remember(seg Segment, cfg Config) {
	c.recent = append(c.recent, seg)
	sort.Slice(c.recent, func(i, j int) bool { return c.recent[i].Start.Before(c.recent[j].Start) })
	newest := c.recent[len(c.recent)-1].Start
	keep := c.recent[:0]
	for _, s := range c.recent {
		if newest.Sub(s.Start) < time.Duration(cfg.FlagHours)*time.Hour && (len(keep) == 0 || !keep[len(keep)-1].Start.Equal(s.Start)) {
			keep = append(keep, s)
		}
	}
	c.recent = keep
	last := newest
	c.status.LastSegment = &last
	sum := Summarize(c.recent, nil)
	c.status.NLNMDistanceDB, c.status.BelowNLNMPct, c.status.AboveNHNMPct = sum.NLNMDistanceDB, sum.BelowNLNMPct, sum.AboveNHNMPct
	dead, noisy := judge(sum, cfg)
	c.flags = c.flags[:0]
	at := newest.Add(SegmentLength)
	raise := func(kind, sev, detail string, since *time.Time) {
		if detail == "" {
			*since = time.Time{}
			return
		}
		if since.IsZero() {
			*since = at
		}
		c.flags = append(c.flags, Flag{Kind: kind, Severity: sev, Since: *since, Detail: detail})
	}
	raise(FlagDead, "fault", dead, &c.deadAt)
	raise(FlagNoisy, "warning", noisy, &c.noisyAt)
}

// Seed gives a channel the segments stored before a restart, so its flags hold from the start.
func (t *Tracker) Seed(segs []Segment) {
	t.mu.Lock()
	cfg := t.cfg
	t.mu.Unlock()
	for _, s := range segs {
		t.mu.Lock()
		c := t.channels[s.SID]
		if c == nil {
			c = &channel{sid: s.SID}
			c.status.Response = s.Response
			t.channels[s.SID] = c
		}
		t.mu.Unlock()
		c.mu.Lock()
		c.remember(s, cfg)
		c.mu.Unlock()
	}
}

// Tick closes the half hours whose samples stopped coming: Late after their end.
func (t *Tracker) Tick(now time.Time) {
	t.mu.Lock()
	cfg, late := t.cfg, t.Late
	chans := make([]*channel, 0, len(t.channels))
	for _, c := range t.channels {
		chans = append(chans, c)
	}
	t.mu.Unlock()
	var out []Segment
	for _, c := range chans {
		c.mu.Lock()
		if c.cur != nil && now.Sub(c.cur.start.Add(Half)) > late {
			if s, ok := c.close(cfg); ok {
				out = append(out, s)
			}
			c.buf, c.next = c.buf[:0], time.Time{}
		}
		c.mu.Unlock()
	}
	if len(out) > 0 {
		t.mu.Lock()
		t.ready = append(t.ready, out...)
		t.mu.Unlock()
	}
}

// Take returns the segments closed since the last call.
func (t *Tracker) Take() []Segment {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := t.ready
	t.ready = nil
	return out
}

// States lists every seismic channel seen, by SID.
func (t *Tracker) States() []ChannelState {
	t.mu.Lock()
	chans := make([]*channel, 0, len(t.channels))
	for _, c := range t.channels {
		chans = append(chans, c)
	}
	t.mu.Unlock()
	out := make([]ChannelState, 0, len(chans))
	for _, c := range chans {
		c.mu.Lock()
		out = append(out, ChannelState{SID: c.sid, Status: c.status, Flags: append([]Flag{}, c.flags...)})
		c.mu.Unlock()
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SID < out[j].SID })
	return out
}

// Live is a channel's PSD from the windows of the hour still open (the last half hour and the one in progress),
// with how many windows it averages; false when none were taken yet.
func (t *Tracker) Live(sid string) (Curve, int, time.Time, bool) {
	t.mu.Lock()
	c := t.channels[sid]
	t.mu.Unlock()
	if c == nil {
		return Curve{}, 0, time.Time{}, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.corr == nil || c.cur == nil {
		return Curve{}, 0, time.Time{}, false
	}
	sum, from := c.cur.spec.clone(), c.cur.start
	if c.prev != nil && c.prev.start.Add(Half).Equal(c.cur.start) && c.prev.spec.n == sum.n {
		sum.merge(c.prev.spec)
		from = c.prev.start
	}
	if sum.count == 0 {
		return Curve{}, 0, time.Time{}, false
	}
	return smooth(sum.density(), c.rate, c.n, c.binFactors()), sum.count, from, true
}
