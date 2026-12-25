package kafkastats

import (
	"sort"
	"sync"
	"time"
)

// History keeps the samples of the last Window and turns them into a View: rates come from the difference between
// samples, so a rate needs two of them.
type History struct {
	Window   time.Duration // how much history is served as series; default 30 minutes
	RateOver time.Duration // the span a rate is averaged over; default one minute
	Interval time.Duration // how often the collector samples, served so the console can tell a stale view

	mu        sync.Mutex
	samples   []Sample
	checkedAt time.Time
	err       string
}

// Add records a good sample.
func (h *History) Add(s Sample) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.samples = append(h.samples, s)
	h.checkedAt, h.err = s.At, ""
	cut := s.At.Add(-h.window())
	i := 0
	for i < len(h.samples)-1 && h.samples[i].At.Before(cut) {
		i++
	}
	h.samples = h.samples[i:]
}

// Fail records an attempt that did not get a sample. The last good sample is still served, with the error.
func (h *History) Fail(at time.Time, err error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.checkedAt, h.err = at, err.Error()
}

func (h *History) window() time.Duration {
	if h.Window > 0 {
		return h.Window
	}
	return 30 * time.Minute
}

func (h *History) rateOver() time.Duration {
	if h.RateOver > 0 {
		return h.RateOver
	}
	return time.Minute
}

// View is the latest sample with rates, lag and series.
func (h *History) View() View {
	h.mu.Lock()
	defer h.mu.Unlock()
	v := View{Configured: true, Interval: h.Interval.Seconds(), Error: h.err, Brokers: []Broker{}, Topics: []TopicView{}, Groups: []GroupView{}}
	if !h.checkedAt.IsZero() {
		c := h.checkedAt
		v.CheckedAt = &c
	}
	if len(h.samples) == 0 {
		return v
	}
	last := h.samples[len(h.samples)-1]
	base := h.base()
	at := last.At
	v.At = &at
	v.Brokers = append(v.Brokers, last.Brokers...)

	rates := map[string]*float64{}
	for _, t := range last.Topics {
		tv := TopicView{Name: t.Name, Partitions: t.Partitions, ReplicationFactor: t.ReplicationFactor, UnderReplicated: t.UnderReplicated,
			Offline: t.Offline, RetentionMs: t.RetentionMs, RetentionBytes: t.RetentionBytes, CleanupPolicy: t.CleanupPolicy, Series: []Point{}}
		for p, end := range t.End {
			tv.Written += end
			tv.Retained += max(0, end-t.Start[p])
		}
		if base != nil {
			if b, ok := topicOf(*base, t.Name); ok {
				tv.Rate = rate(sum(b.End), tv.Written, base.At, last.At)
			}
		}
		for i := 1; i < len(h.samples); i++ {
			a, okA := topicOf(h.samples[i-1], t.Name)
			b, okB := topicOf(h.samples[i], t.Name)
			if !okA || !okB {
				continue
			}
			if r := rate(sum(a.End), sum(b.End), h.samples[i-1].At, h.samples[i].At); r != nil {
				tv.Series = append(tv.Series, Point{At: h.samples[i].At, V: *r})
			}
		}
		rates[t.Name] = tv.Rate
		v.Topics = append(v.Topics, tv)
	}

	for _, g := range last.Groups {
		gv := GroupView{ID: g.ID, State: g.State, Members: g.Members, Topics: []GroupTopicView{}}
		topics := make([]string, 0, len(g.Committed))
		for t := range g.Committed {
			topics = append(topics, t)
		}
		sort.Strings(topics)
		for _, name := range topics {
			t, ok := topicOf(last, name)
			if !ok {
				continue
			}
			lag, uncommitted := lagOf(t, g.Committed[name])
			gt := GroupTopicView{Topic: name, Lag: lag, Uncommitted: uncommitted, Expired: expiredOf(t, g.Committed[name]), Series: []Point{}}
			if lag == 0 {
				zero := 0.0
				gt.LagSeconds = &zero
			} else if r := rates[name]; r != nil && *r > 0 {
				s := float64(lag) / *r
				gt.LagSeconds = &s
			}
			if base != nil {
				if bg, ok := groupOf(*base, g.ID); ok {
					gt.Rate = rate(committedSum(bg.Committed[name], g.Committed[name]), committedSum(g.Committed[name], bg.Committed[name]), base.At, last.At)
				}
			}
			for _, s := range h.samples {
				sg, okG := groupOf(s, g.ID)
				st, okT := topicOf(s, name)
				if !okG || !okT || sg.Committed[name] == nil {
					continue
				}
				l, _ := lagOf(st, sg.Committed[name])
				gt.Series = append(gt.Series, Point{At: s.At, V: float64(l)})
			}
			gv.Topics = append(gv.Topics, gt)
		}
		v.Groups = append(v.Groups, gv)
	}
	return v
}

// base is the sample a rate is measured from: the oldest within RateOver of the latest, or else the one before it.
func (h *History) base() *Sample {
	n := len(h.samples)
	if n < 2 {
		return nil
	}
	last := h.samples[n-1].At
	for i := 0; i < n-1; i++ {
		if !h.samples[i].At.Before(last.Add(-h.rateOver())) {
			return &h.samples[i]
		}
	}
	return &h.samples[n-2]
}

func topicOf(s Sample, name string) (TopicSample, bool) {
	for _, t := range s.Topics {
		if t.Name == name {
			return t, true
		}
	}
	return TopicSample{}, false
}

func groupOf(s Sample, id string) (GroupSample, bool) {
	for _, g := range s.Groups {
		if g.ID == id {
			return g, true
		}
	}
	return GroupSample{}, false
}

func sum(m map[int]int64) int64 {
	var n int64
	for _, v := range m {
		n += v
	}
	return n
}

// lagOf is a group's lag on a topic: per partition, the end offset less the committed one. A partition the group has
// never committed (offset -1) is counted apart, not as lag: the group may start from the latest offset. An empty
// partition has nothing to read, so it is not counted at all (a topic keyed by station has many while few send).
func lagOf(t TopicSample, committed map[int]int64) (lag int64, uncommitted int) {
	for p, end := range t.End {
		c, ok := committed[p]
		if !ok || c < 0 {
			if end > t.Start[p] {
				uncommitted++
			}
			continue
		}
		lag += max(0, end-c)
	}
	return lag, uncommitted
}

// expiredOf counts, per partition, the messages between the group's committed offset and the oldest one still kept.
func expiredOf(t TopicSample, committed map[int]int64) int64 {
	var n int64
	for p, c := range committed {
		if s, ok := t.Start[p]; ok && c >= 0 && c < s {
			n += s - c
		}
	}
	return n
}

// committedSum adds a group's committed offsets over the partitions committed in both samples, so a partition that
// starts committing between them is not counted as consumption.
func committedSum(m, other map[int]int64) int64 {
	var n int64
	for p, v := range m {
		if o, ok := other[p]; ok && v >= 0 && o >= 0 {
			n += v
		}
	}
	return n
}

// rate is per second between two counters; nil when time did not pass or the counter went back (a topic recreated).
func rate(from, to int64, a, b time.Time) *float64 {
	dt := b.Sub(a).Seconds()
	if dt <= 0 || to < from {
		return nil
	}
	r := float64(to-from) / dt
	return &r
}
