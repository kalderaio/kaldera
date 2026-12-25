package archive

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

func TestReplicator(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 11, 28, 12, 30, 0, 0, time.UTC)
	sid := "FDSN:XX_ST01_00_H_H_Z"
	// The region holds one record every 10 minutes for the last 6 hours.
	region := map[time.Time][]byte{}
	for t0 := now.Add(-6 * time.Hour).Truncate(time.Hour); t0.Before(now); t0 = t0.Add(10 * time.Minute) {
		b, _ := mseed3.Encode(&mseed3.Record{SID: sid, Start: t0, SampleRate: 100, Samples: []int32{1, 2, 3, int32(t0.Minute())}})
		region[t0] = b
	}
	calls := 0
	fail := time.Time{}
	fetch := func(_ context.Context, _, _ string, start, end time.Time) ([][]byte, error) {
		calls++
		if !fail.IsZero() && !start.Before(fail) {
			return nil, errors.New("region unreachable")
		}
		var out [][]byte
		for t0, b := range region {
			if !t0.Before(start) && t0.Before(end) {
				out = append(out, b)
			}
		}
		return out, nil
	}
	local, _ := OpenSDS(filepath.Join(t.TempDir(), "national"))
	r := &Replicator{Store: local, Fetch: fetch, Cursors: FileCursors{Dir: t.TempDir()}, Lookback: 6 * time.Hour}

	// Windows up to 10:00 (now − 2 h, by the hour): 06:00 to 10:00, four windows, 24 records.
	fail = now.Add(-4 * time.Hour).Truncate(time.Hour) // 08:00 onward fails the first time
	res, err := r.Run(ctx, "id-obs1", []string{sid}, now)
	if err != nil || res.Windows != 2 || res.Failed[sid] == "" {
		t.Fatalf("first run: %+v %v", res, err)
	}
	fail = time.Time{}
	calls = 0
	res, err = r.Run(ctx, "id-obs1", []string{sid}, now)
	if err != nil || res.Windows != 2 || calls != 2 || res.Failed != nil {
		t.Fatalf("retry resumes at the failed window: %+v calls %d %v", res, calls, err)
	}
	calls = 0
	if res, _ = r.Run(ctx, "id-obs1", []string{sid}, now); res.Windows != 0 || calls != 0 {
		t.Fatalf("nothing new: %+v calls %d", res, calls)
	}
	recs, _ := local.ReadRange(ctx, sid, now.Add(-7*time.Hour), now)
	if len(recs) != 24 {
		t.Fatalf("national archive has %d records, want 24 (06:00 to 10:00)", len(recs))
	}
}
