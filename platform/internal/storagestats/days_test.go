package storagestats

import (
	"testing"
	"time"
)

var now = time.Date(2026, 11, 28, 15, 0, 0, 0, time.UTC)

func TestDaysAndGrowth(t *testing.T) {
	by := map[string]int64{
		"2026-11-28": 500,  // today, partial: not in the growth
		"2026-11-27": 1000, // full days
		"2026-11-26": 3000,
		"2026-10-01": 99, // outside the window
		"2026-11-30": 7,  // ahead of the clock: today
	}
	days, g := Days(by, now)
	if len(days) != Window || days[0].Day != "2026-10-30" || days[Window-1].Day != "2026-11-28" {
		t.Fatalf("window %v … %v", days[0], days[len(days)-1])
	}
	if days[Window-1].Bytes != 507 || days[Window-2].Bytes != 1000 {
		t.Errorf("today %d, yesterday %d", days[Window-1].Bytes, days[Window-2].Bytes)
	}
	// Two full days with data, not seven.
	if g == nil || *g != 2000 {
		t.Errorf("growth %v, want 2000", g)
	}
}

func TestGrowthUnknownWithOnlyToday(t *testing.T) {
	if _, g := Days(map[string]int64{"2026-11-28": 10}, now); g != nil {
		t.Errorf("growth from a partial day: %v", *g)
	}
	// A quiet day inside the span counts as zero growth.
	_, g := Days(map[string]int64{"2026-11-25": 300, "2026-11-27": 300}, now)
	if g == nil || *g != 200 {
		t.Errorf("growth %v, want 200", g)
	}
}

func TestSpreadMonth(t *testing.T) {
	by := map[string]int64{}
	SpreadMonth(by, time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC), 2803, now) // 28 days so far
	if by["2026-11-01"] != 100 || by["2026-11-28"] != 103 || len(by) != 28 {
		t.Errorf("current month %v", by)
	}
	by = map[string]int64{}
	SpreadMonth(by, time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), 310, now)
	if len(by) != 31 || by["2026-10-31"] != 10 {
		t.Errorf("past month %v", by)
	}
}

func TestSegmentGroup(t *testing.T) {
	for format, want := range map[string]string{"jpeg": "camera-stills", "png": "camera-stills", "mp4": "camera-clips", "rinex3-obs": "gnss", "rinex2": "gnss", "doas-spectrum": "doas-spectrum"} {
		if got := SegmentGroup(format); got != want {
			t.Errorf("%s: got %s, want %s", format, got, want)
		}
	}
}
