package archive

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sort"
	"time"

	"github.com/openkaldera/kaldera/shared/durable"
)

// Archive replication (the archive copy). The national region copies each remote-owned stream from
// its home region's dataselect, hour by hour, into its own archive. Records arrive exactly as the region stores them,
// and Add stores each distinct record once, so a window fetched twice changes nothing. A cursor per stream remembers
// the last complete window, so each run only fetches what is new; windows end Lag before now, so the region's own
// archive (which accepts gateway backfill for a while) is complete before it is copied.

// RawFetcher returns a stream's stored records from a region, as bytes.
type RawFetcher func(ctx context.Context, region, sid string, start, end time.Time) ([][]byte, error)

// Cursors keeps, per region, the end of the last window copied for each stream.
type Cursors interface {
	Load(ctx context.Context, region string) (map[string]time.Time, error)
	Save(ctx context.Context, region string, c map[string]time.Time) error
}

// Replicator copies streams of one region.
type Replicator struct {
	Store    Store
	Fetch    RawFetcher
	Cursors  Cursors
	Window   time.Duration // default 1 h
	Lag      time.Duration // default 2 h
	Lookback time.Duration // where a stream with no cursor starts; default 7 days
}

// ReplicationResult counts one run.
type ReplicationResult struct {
	Region  string            `json:"region"`
	Streams int               `json:"streams"`
	Windows int               `json:"windows"`
	Records int               `json:"records"`
	Failed  map[string]string `json:"failed,omitempty"` // SID -> error; its cursor stays, so the next run retries
}

// Run copies every stream in sids up to now − Lag.
func (r *Replicator) Run(ctx context.Context, region string, sids []string, now time.Time) (ReplicationResult, error) {
	window, lag, back := r.Window, r.Lag, r.Lookback
	if window <= 0 {
		window = time.Hour
	}
	if lag <= 0 {
		lag = 2 * time.Hour
	}
	if back <= 0 {
		back = 7 * 24 * time.Hour
	}
	res := ReplicationResult{Region: region, Failed: map[string]string{}}
	cur, err := r.Cursors.Load(ctx, region)
	if err != nil {
		return res, err
	}
	until := now.Add(-lag).Truncate(window)
	sort.Strings(sids)
	for _, sid := range sids {
		from, ok := cur[sid]
		if !ok {
			from = now.Add(-back).Truncate(window)
		}
		res.Streams++
		for w := from; !w.Add(window).After(until); w = w.Add(window) {
			if ctx.Err() != nil {
				return res, ctx.Err()
			}
			raw, err := r.Fetch(ctx, region, sid, w, w.Add(window))
			if err == nil && len(raw) > 0 {
				err = r.Store.Add(ctx, raw)
			}
			if err != nil {
				res.Failed[sid] = fmt.Sprintf("window %s: %v", w.Format(time.RFC3339), err)
				break
			}
			res.Windows++
			res.Records += len(raw)
			cur[sid] = w.Add(window)
		}
		if err := r.Cursors.Save(ctx, region, cur); err != nil {
			return res, err
		}
	}
	if len(res.Failed) == 0 {
		res.Failed = nil
	}
	return res, nil
}

// FileCursors keeps cursors in one JSON file per region in Dir (development, and the SDS archive).
type FileCursors struct{ Dir string }

func (f FileCursors) path(region string) string { return f.Dir + "/replication-" + region + ".json" }

func (f FileCursors) Load(_ context.Context, region string) (map[string]time.Time, error) {
	c := map[string]time.Time{}
	if err := durable.ReadJSON(f.path(region), &c); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return c, nil
}

func (f FileCursors) Save(_ context.Context, region string, c map[string]time.Time) error {
	if err := os.MkdirAll(f.Dir, 0o750); err != nil {
		return err
	}
	return durable.WriteJSON(f.path(region), c)
}

// ObjectCursors keeps cursors as objects in the archive's own bucket (replication/<region>.json), so the replication
// job needs no volume.
type ObjectCursors struct{ Objects *S3Objects }

func (o ObjectCursors) Load(ctx context.Context, region string) (map[string]time.Time, error) {
	c := map[string]time.Time{}
	rc, err := o.Objects.b.Open(ctx, "replication/"+region+".json")
	if err != nil {
		if isNotFound(err) {
			return c, nil
		}
		return nil, err
	}
	defer rc.Close()
	b, err := io.ReadAll(rc)
	if err != nil {
		return nil, err
	}
	return c, json.Unmarshal(b, &c)
}

func (o ObjectCursors) Save(ctx context.Context, region string, c map[string]time.Time) error {
	b, err := json.Marshal(c)
	if err != nil {
		return err
	}
	return o.Objects.b.Put(ctx, "replication/"+region+".json", b, "application/json")
}
