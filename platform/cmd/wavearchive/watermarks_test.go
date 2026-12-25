package main

import (
	"context"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/archive"
)

type fakeMarks struct {
	calls int
	ms    []archive.Mark
}

func (f *fakeMarks) Marks(_ context.Context, since time.Time) ([]archive.Mark, error) {
	f.calls++
	return f.ms, nil
}

func TestWatermarksFromIndex(t *testing.T) {
	end := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	f := &fakeMarks{ms: []archive.Mark{
		{SID: "FDSN:XX_A_00_H_H_Z", Records: 3, Samples: 300, LastEnd: end, LastStored: end.Add(40 * time.Second)},
		{SID: "FDSN:XX_B_00_H_H_Z", Records: 1, LastEnd: end},
	}}
	c := &markCache{src: f}
	ws, err := c.get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(ws) != 2 || ws[0].LatencySec != 40 || ws[0].Records != 3 || !ws[0].LastArrival.Equal(end.Add(40*time.Second)) {
		t.Fatalf("watermarks %+v", ws)
	}
	if ws[1].LatencySec != 0 {
		t.Fatalf("unknown store time must not produce a latency: %+v", ws[1])
	}
	if _, err := c.get(context.Background()); err != nil || f.calls != 1 {
		t.Fatalf("second call within the cache age queried the index again (%d calls)", f.calls)
	}
}
