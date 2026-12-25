package qc

import (
	"math"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

const sid = "FDSN:XX_ST01_00_H_H_Z"

var t0 = time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)

// sine returns n samples of a sine with amplitude amp, continuing from sample index off (100 Hz, 1.3 Hz).
func sine(off, n int, amp float64) []int32 {
	s := make([]int32, n)
	for i := range s {
		s[i] = int32(math.Round(amp * math.Sin(2*math.Pi*1.3*float64(off+i)/100)))
	}
	return s
}

func rec(start time.Time, samples []int32) *mseed3.Record {
	return &mseed3.Record{SID: sid, Start: start, SampleRate: 100, Samples: samples}
}

// feedMinute adds one minute of 1-second records starting at m, with amplitude amp, skipping seconds in skip.
func feedMinute(e *Engine, m time.Time, amp float64, latency time.Duration, skip ...int) {
	gone := map[int]bool{}
	for _, s := range skip {
		gone[s] = true
	}
	for s := 0; s < 60; s++ {
		if gone[s] {
			continue
		}
		start := m.Add(time.Duration(s) * time.Second)
		r := rec(start, sine(int(start.Sub(t0)/(10*time.Millisecond)), 100, amp))
		e.Add(r, r.End().Add(latency))
	}
}

func TestMinuteSplitGapsAndDuplicates(t *testing.T) {
	e := New(Config{})
	// A record straddling the minute boundary: 50 samples before 00:01:00 and 50 after.
	straddle := rec(t0.Add(59*time.Second+500*time.Millisecond), sine(5950, 100, 1000))
	for s := 0; s < 59; s++ {
		if s == 20 || s == 21 {
			continue // a 2-second hole
		}
		r := rec(t0.Add(time.Duration(s)*time.Second), sine(s*100, 100, 1000))
		e.Add(r, r.End().Add(time.Second))
		e.Add(r, r.End().Add(2*time.Second)) // the second gateway's copy
	}
	e.Add(rec(t0.Add(59*time.Second), sine(5900, 50, 1000)), t0.Add(time.Minute))
	e.Add(straddle, t0.Add(61*time.Second))

	if ms := e.Finalize(t0.Add(2*time.Minute + 59*time.Second)); len(ms) != 0 {
		t.Fatalf("finalised before the grace ended: %d", len(ms))
	}
	ms := e.Finalize(t0.Add(3 * time.Minute))
	if len(ms) != 1 {
		t.Fatalf("%d minutes, want 1", len(ms))
	}
	m := ms[0]
	if m.Expected != 6000 || m.Samples != 5800 || m.Gaps != 1 {
		t.Fatalf("expected %d samples %d gaps %d", m.Expected, m.Samples, m.Gaps)
	}
	if math.Abs(m.RMS-1000/math.Sqrt2) > 15 || m.Flat || m.Clipped != 0 {
		t.Fatalf("rms %.1f flat %v clipped %d", m.RMS, m.Flat, m.Clipped)
	}
	// The straddling record's other half is in the next minute.
	ms = e.Finalize(t0.Add(4 * time.Minute))
	if len(ms) != 1 || ms[0].Samples != 50 {
		t.Fatalf("next minute: %+v", ms)
	}
	states, _ := e.State(t0.Add(4 * time.Minute))
	if len(states) != 1 || !hasFlag(states[0], FlagIncomplete) {
		t.Fatalf("an incomplete minute should warn: %+v", states)
	}
}

func TestFlatlineAndClipping(t *testing.T) {
	e := New(Config{})
	for s := 0; s < 60; s++ {
		e.Add(rec(t0.Add(time.Duration(s)*time.Second), make([]int32, 100)), t0.Add(time.Duration(s+1)*time.Second))
	}
	e.Finalize(t0.Add(3 * time.Minute))
	st, _ := e.State(t0.Add(3 * time.Minute))
	if !hasFlag(st[0], FlagFlatline) {
		t.Fatalf("flatline not raised: %+v", st[0].Flags)
	}
	m := t0.Add(time.Minute)
	for s := 0; s < 60; s++ {
		samples := sine(s*100, 100, 1000)
		if s == 30 {
			samples[10] = 8388607
		}
		e.Add(rec(m.Add(time.Duration(s)*time.Second), samples), m.Add(time.Duration(s+1)*time.Second))
	}
	e.Finalize(t0.Add(4 * time.Minute))
	st, _ = e.State(t0.Add(4 * time.Minute))
	if hasFlag(st[0], FlagFlatline) || !hasFlag(st[0], FlagClipping) {
		t.Fatalf("flags after recovery and a clipped sample: %+v", st[0].Flags)
	}
}

func TestFlatTopsBelowFullScale(t *testing.T) {
	clipped := func(amp float64, limit int32) int {
		e := New(Config{})
		for s := 0; s < 60; s++ {
			x := sine(s*100, 100, amp)
			for i, v := range x {
				x[i] = max(-limit-1, min(limit, v))
			}
			e.Add(rec(t0.Add(time.Duration(s)*time.Second), x), t0.Add(time.Duration(s+1)*time.Second))
		}
		return e.Finalize(t0.Add(3 * time.Minute))[0].Clipped
	}
	if n := clipped(3000, 2047); n < 1000 {
		t.Errorf("a 12-bit channel cut off at its limit: %d clipped samples", n)
	}
	if n := clipped(3000, 5000); n != 0 {
		t.Errorf("a whole signal: %d clipped samples", n)
	}
	if n := clipped(150, 5000); n != 0 {
		t.Errorf("a small smooth signal, its peaks rounded to whole counts: %d clipped samples", n)
	}
	a := acc{min: -5, max: 5, top: extreme{v: 5, n: 90, peaks: 30}}
	if n := a.flatTopped(); n != 0 {
		t.Errorf("a signal of a few counts: %d clipped samples", n)
	}
}

func TestBaselineDeadAndHighNoise(t *testing.T) {
	e := New(Config{})
	hist := make([]float64, 60)
	for i := range hist {
		hist[i] = 700 // about the RMS of amplitude 1000
	}
	e.SeedHistory(sid, hist)
	m := t0
	step := func(amp float64) StreamState {
		feedMinute(e, m, amp, time.Second)
		m = m.Add(time.Minute)
		e.Finalize(m.Add(2 * time.Minute))
		st, _ := e.State(m)
		return st[0]
	}
	// Volcanic tremor: amplitude 20x. Information only, never a fault.
	st := step(20000)
	if !hasFlag(st, FlagNoiseHigh) || faults(st) != 0 {
		t.Fatalf("high noise: %+v", st.Flags)
	}
	// A disconnected sensor: amplitude 30, under 0.1x baseline. Dead only after 5 minutes.
	for i := 1; i <= 5; i++ {
		st = step(30)
		if got := hasFlag(st, FlagDead); got != (i == 5) {
			t.Fatalf("minute %d: dead=%v", i, got)
		}
	}
	if st.BaselineRMS < 600 {
		t.Fatalf("dead minutes leaked into the baseline: %.1f", st.BaselineRMS)
	}
	st = step(1000)
	if hasFlag(st, FlagDead) {
		t.Fatal("dead flag did not clear")
	}
}

func TestGPS(t *testing.T) {
	e := New(Config{})
	log := func(at time.Time, text string) {
		e.Add(&mseed3.Record{SID: "FDSN:XX_ST01__L_O_G", Start: at, Encoding: mseed3.EncodingText, Text: []byte(text)}, at)
	}
	feedMinute(e, t0, 1000, time.Second)
	e.Finalize(t0.Add(3 * time.Minute))
	log(t0, "Status DL2401\nGPS: no fix, searching\nTemp 31C")
	st, gps := e.State(t0.Add(5 * time.Minute))
	if len(gps) != 1 || gps[0].Locked || hasFlag(st[0], FlagGPSUnlocked) {
		t.Fatalf("unlocked for 5 minutes is not yet a fault: %+v %+v", gps, st[0].Flags)
	}
	st, _ = e.State(t0.Add(11 * time.Minute))
	if !hasFlag(st[0], FlagGPSUnlocked) {
		t.Fatalf("GPS unlocked for 11 minutes: %+v", st[0].Flags)
	}
	log(t0.Add(12*time.Minute), "GPS locked, 9 satellites")
	st, gps = e.State(t0.Add(13 * time.Minute))
	if !gps[0].Locked || hasFlag(st[0], FlagGPSUnlocked) {
		t.Fatalf("after lock: %+v %+v", gps, st[0].Flags)
	}
}

func TestLatencyQuantiles(t *testing.T) {
	e := New(Config{})
	m := t0
	for s := 0; s < 60; s++ {
		lat := time.Second
		if s >= 57 {
			lat = 12 * time.Second // 3 of 60 records late: p95 stays at 1 s, p99 is 15 s
		}
		r := rec(m.Add(time.Duration(s)*time.Second), sine(s*100, 100, 1000))
		e.Add(r, r.End().Add(lat))
	}
	ms := e.Finalize(t0.Add(3 * time.Minute))
	if p95, p99 := Quantile(ms[0].LatencyHist, 0.95), Quantile(ms[0].LatencyHist, 0.99); p95 != 1 || p99 != 15 {
		t.Fatalf("p95 %v p99 %v", p95, p99)
	}
	if ms[0].LatencyMax < 11.9 {
		t.Fatalf("max %v", ms[0].LatencyMax)
	}
}

func hasFlag(st StreamState, kind string) bool {
	for _, f := range st.Flags {
		if f.Kind == kind {
			return true
		}
	}
	return false
}

func faults(st StreamState) int {
	n := 0
	for _, f := range st.Flags {
		if f.Severity == Fault {
			n++
		}
	}
	return n
}

func TestReportCriteria(t *testing.T) {
	hist := func(fast, slow, slower uint32) []uint32 {
		h := make([]uint32, len(LatencyBuckets)+1)
		h[bucket(1)], h[bucket(10)], h[bucket(60)] = fast, slow, slower
		return h
	}
	from := t0
	to := t0.Add(14 * 24 * time.Hour)
	totals := []Totals{
		{SID: "A", Minutes: 100, Samples: 1000, LatencyHist: hist(990, 10, 0)}, // p95 1 s, p99 10 s
		{SID: "B", Minutes: 100, Samples: 1000, LatencyHist: hist(940, 60, 0)}, // p95 10 s
		{SID: "C", Minutes: 100, Samples: 1000, LatencyHist: hist(980, 0, 20)}, // p99 60 s
	}
	expected := map[string]int64{"A": 1_000_000, "B": 1_000_000, "C": 1_000_000, "D": 1_000_000}
	archived := map[string]int64{"A": 999_600, "B": 1_000_000, "C": 1_000_000}
	rep := BuildReport(from, to, totals, archived, expected)
	got := map[string]StreamReport{}
	for _, s := range rep.Streams {
		got[s.SID] = s
	}
	if rep.Pass || !got["A"].Pass || got["B"].Pass || got["C"].Pass || got["D"].Pass {
		t.Fatalf("pass flags: report %v A %v B %v C %v D %v", rep.Pass, got["A"], got["B"], got["C"], got["D"])
	}
	if got["A"].Completeness != 0.9996 || got["B"].LatencyP95 != 10 || got["C"].LatencyP99 != 60 {
		t.Fatalf("figures: %+v %+v %+v", got["A"], got["B"], got["C"])
	}
	if len(got["D"].Failures) == 0 {
		t.Fatal("a stream with no data must fail")
	}
}

// The minute QC first sees a stream in is partly observed (QC started mid-minute): stored, not judged incomplete.
func TestFirstMinuteNotJudged(t *testing.T) {
	e := New(Config{})
	feedMinute(e, t0, 1000, time.Second, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9) // started 10 s into the minute
	e.Finalize(t0.Add(3 * time.Minute))
	st, _ := e.State(t0.Add(3 * time.Minute))
	if hasFlag(st[0], FlagIncomplete) {
		t.Fatalf("first, partly observed minute flagged: %+v", st[0].Flags)
	}
	feedMinute(e, t0.Add(time.Minute), 1000, time.Second, 30, 31, 32, 33, 34, 35) // a real gap later
	e.Finalize(t0.Add(4 * time.Minute))
	st, _ = e.State(t0.Add(4 * time.Minute))
	if !hasFlag(st[0], FlagIncomplete) {
		t.Fatal("a later incomplete minute must still be flagged")
	}
}
