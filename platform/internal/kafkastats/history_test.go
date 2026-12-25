package kafkastats

import (
	"errors"
	"testing"
	"time"
)

var t0 = time.Date(2026, 11, 28, 10, 0, 0, 0, time.UTC)

func sample(at time.Duration, end0, end1, committed0, committed1 int64) Sample {
	return Sample{
		At:      t0.Add(at),
		Brokers: []Broker{{ID: 1, Host: "kafka-0", Controller: true}},
		Topics: []TopicSample{{Name: "waveform.mseed.v1", Partitions: 2, ReplicationFactor: 3, RetentionMs: 604800000,
			Start: map[int]int64{0: 10, 1: 0}, End: map[int]int64{0: end0, 1: end1}}},
		Groups: []GroupSample{{ID: "wavearchive", State: "Stable", Members: 1,
			Committed: map[string]map[int]int64{"waveform.mseed.v1": {0: committed0, 1: committed1}}}},
	}
}

func TestViewRatesLagAndSeries(t *testing.T) {
	h := &History{Interval: 15 * time.Second}
	h.Add(sample(0, 100, 100, 100, 100))
	h.Add(sample(15*time.Second, 160, 140, 130, 140))
	h.Add(sample(30*time.Second, 220, 180, 160, 180))
	v := h.View()

	if !v.Configured || v.At == nil || !v.At.Equal(t0.Add(30*time.Second)) || v.Interval != 15 {
		t.Fatalf("header: %+v", v)
	}
	tp := v.Topics[0]
	if tp.Written != 400 || tp.Retained != 390 {
		t.Errorf("written %d retained %d, want 400 and 390", tp.Written, tp.Retained)
	}
	// 200 messages in 30 s.
	if tp.Rate == nil || *tp.Rate < 6.66 || *tp.Rate > 6.67 {
		t.Errorf("rate %v, want 6.67/s", tp.Rate)
	}
	if len(tp.Series) != 2 || tp.Series[0].V != 100.0/15 {
		t.Errorf("series %+v", tp.Series)
	}

	g := v.Groups[0].Topics[0]
	// Partition 0 is 60 behind, partition 1 is caught up.
	if g.Lag != 60 || g.Uncommitted != 0 {
		t.Errorf("lag %d uncommitted %d, want 60 and 0", g.Lag, g.Uncommitted)
	}
	// 60 messages at 6.67/s is 9 s behind.
	if g.LagSeconds == nil || *g.LagSeconds < 8.9 || *g.LagSeconds > 9.1 {
		t.Errorf("lag seconds %v, want 9", g.LagSeconds)
	}
	// Committed 140 more in 30 s.
	if g.Rate == nil || *g.Rate < 4.66 || *g.Rate > 4.67 {
		t.Errorf("consume rate %v", g.Rate)
	}
	if len(g.Series) != 3 || g.Series[0].V != 0 || g.Series[2].V != 60 {
		t.Errorf("lag series %+v", g.Series)
	}
}

func TestViewBeforeTwoSamplesAndWhenStopped(t *testing.T) {
	h := &History{}
	if v := h.View(); v.At != nil || len(v.Topics) != 0 || !v.Configured {
		t.Fatalf("empty view %+v", v)
	}
	h.Add(sample(0, 100, 100, 40, 100))
	v := h.View()
	if v.Topics[0].Rate != nil || v.Groups[0].Topics[0].LagSeconds != nil {
		t.Errorf("one sample has no rate: %+v", v.Topics[0])
	}
	if v.Groups[0].Topics[0].Lag != 60 {
		t.Errorf("lag %d", v.Groups[0].Topics[0].Lag)
	}

	// Nothing written: a group with lag cannot be timed, a caught-up one is 0 s behind.
	h.Add(sample(15*time.Second, 100, 100, 40, 100))
	if g := h.View().Groups[0].Topics[0]; g.LagSeconds != nil || g.Rate == nil || *g.Rate != 0 {
		t.Errorf("stalled group: %+v", g)
	}

	h.Fail(t0.Add(30*time.Second), errors.New("dial tcp: connection refused"))
	v = h.View()
	if v.Error == "" || !v.CheckedAt.Equal(t0.Add(30*time.Second)) || !v.At.Equal(t0.Add(15*time.Second)) {
		t.Errorf("failed attempt keeps the last sample: %+v", v)
	}
}

func TestUncommittedPartitionsAndRecreatedTopics(t *testing.T) {
	h := &History{}
	s := sample(0, 100, 100, 100, -1)
	h.Add(s)
	recreated := sample(15*time.Second, 5, 5, 100, -1) // the topic was deleted and created again
	h.Add(recreated)
	v := h.View()
	if v.Topics[0].Rate != nil || len(v.Topics[0].Series) != 0 {
		t.Errorf("a counter going back is not a rate: %+v", v.Topics[0])
	}
	if g := v.Groups[0].Topics[0]; g.Uncommitted != 1 || g.Lag != 0 {
		t.Errorf("uncommitted partition: %+v", g)
	}

	// An empty partition has nothing to read: not counted as uncommitted.
	empty := sample(30*time.Second, 5, 0, 5, -1)
	h.Add(empty)
	if g := h.View().Groups[0].Topics[0]; g.Uncommitted != 0 {
		t.Errorf("empty partition counted: %+v", g)
	}
}

func TestHistoryWindow(t *testing.T) {
	h := &History{Window: time.Minute}
	for i := 0; i < 10; i++ {
		h.Add(sample(time.Duration(i)*15*time.Second, int64(100+i), 100, 100, 100))
	}
	if n := len(h.View().Topics[0].Series); n != 4 {
		t.Errorf("series over a minute of 15 s samples has %d points, want 4", n)
	}
}

func TestViewCountsMessagesExpiredUnread(t *testing.T) {
	h := &History{}
	h.Add(sample(0, 100, 50, 4, -1))
	g := h.View().Groups[0].Topics[0]
	// Partition 0 keeps offsets from 10; the group committed 4, so 6 were deleted unread. Partition 1 never committed.
	if g.Expired != 6 || g.Uncommitted != 1 {
		t.Fatalf("expired %d uncommitted %d, want 6 and 1", g.Expired, g.Uncommitted)
	}
	h.Add(sample(15*time.Second, 100, 50, 10, 50))
	if g := h.View().Groups[0].Topics[0]; g.Expired != 0 {
		t.Fatalf("expired %d after catching up", g.Expired)
	}
}
