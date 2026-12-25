package main

import (
	"context"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/qc"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// sink is the qc_minute table: one row per stream and minute, a later write replacing an earlier one.
type sink struct {
	rows   map[string]int
	writes int
}

func (s *sink) Insert(_ context.Context, ms []qc.Minute) error {
	for _, m := range ms {
		s.rows[m.SID+m.Minute.Format(time.RFC3339)]++
		s.writes++
	}
	return nil
}

func (s *sink) InsertSOH(context.Context, []qc.SOHReading) error { return nil }

func feed(engines []*qc.Engine, from time.Time, seconds int) {
	for s := 0; s < seconds; s++ {
		start := from.Add(time.Duration(s) * time.Second)
		r := &mseed3.Record{SID: "FDSN:XX_ST01_00_H_H_Z", Start: start, SampleRate: 100, Samples: make([]int32, 100)}
		for _, e := range engines {
			e.Add(r, r.End().Add(time.Second))
		}
	}
}

func TestOnlyTheLeaderStoresAndATakeoverLosesNoMinute(t *testing.T) {
	t0 := time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC)
	keep := 2*time.Minute + 3*time.Minute // grace, the minute itself, and what a follower holds back
	db := &sink{rows: map[string]int{}}
	leader := "a"
	a := &writer{engine: qc.New(qc.Config{}), store: db, leader: func() bool { return leader == "a" }, keep: keep}
	b := &writer{engine: qc.New(qc.Config{}), store: db, leader: func() bool { return leader == "b" }, keep: keep}
	feed([]*qc.Engine{a.engine, b.engine}, t0, 6*60)

	for now := t0.Add(time.Minute); now.Before(t0.Add(5 * time.Minute)); now = now.Add(10 * time.Second) {
		a.tick(context.Background(), now)
		b.tick(context.Background(), now)
	}
	if len(db.rows) != 2 || db.writes != 2 {
		t.Fatalf("%d writes of %d minutes; want minutes 0 and 1, each stored once by the leader", db.writes, len(db.rows))
	}

	// a dies; b finalises minute 2 while still a follower, then takes over and stores it.
	leader = ""
	for now := t0.Add(5 * time.Minute); now.Before(t0.Add(5*time.Minute + 30*time.Second)); now = now.Add(10 * time.Second) {
		b.tick(context.Background(), now)
	}
	leader = "b"
	b.tick(context.Background(), t0.Add(5*time.Minute+30*time.Second))
	// What it held back may be stored again; the table keeps one row per stream and minute.
	if db.rows["FDSN:XX_ST01_00_H_H_Z"+t0.Add(2*time.Minute).Format(time.RFC3339)] != 1 || len(db.rows) != 3 {
		t.Fatalf("after the takeover: rows %v; want minute 2 stored", db.rows)
	}
}
