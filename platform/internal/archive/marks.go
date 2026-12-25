package archive

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"time"
)

// Mark sums up one stream's records stored since a point in time.
type Mark struct {
	SID        string
	Records    int64
	Samples    int64
	LastEnd    time.Time // end of the newest record
	LastStored time.Time // when that record was stored; zero if the index does not know
}

// MarkLister is implemented by indexes that can sum up recent records per stream.
type MarkLister interface {
	Marks(ctx context.Context, since time.Time) ([]Mark, error)
}

// Marks reads the per-stream watermarks from the index, so every archiver replica reports every stream, not only
// those of the partitions it consumes.
func (s *S3) Marks(ctx context.Context, since time.Time) ([]Mark, error) {
	ml, ok := s.Idx.(MarkLister)
	if !ok {
		return nil, errors.New("archive: the index cannot report watermarks")
	}
	return ml.Marks(ctx, since)
}

// Marks counts without FINAL: a record stored twice and not merged yet counts twice, which is close enough for a
// status view and much cheaper.
func (c *CHIndex) Marks(ctx context.Context, since time.Time) ([]Mark, error) {
	out, err := c.DB.Query(ctx, `SELECT sid, toString(count()) AS records, toString(sum(samples)) AS samples,
       toString(toUnixTimestamp64Nano(max(end))) AS end_ns,
       toString(toUnixTimestamp64Milli(argMax(stored_at, end))) AS stored_ms
FROM waveform_index WHERE start >= {since:DateTime64(9, 'UTC')} GROUP BY sid ORDER BY sid`,
		map[string]string{"since": since.UTC().Format(chTime)})
	if err != nil {
		return nil, err
	}
	var ms []Mark
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		if len(bytes.TrimSpace(sc.Bytes())) == 0 {
			continue
		}
		var r struct {
			SID      string `json:"sid"`
			Records  string `json:"records"`
			Samples  string `json:"samples"`
			EndNS    string `json:"end_ns"`
			StoredMS string `json:"stored_ms"`
		}
		if err := json.Unmarshal(sc.Bytes(), &r); err != nil {
			return nil, err
		}
		recs, _ := strconv.ParseInt(r.Records, 10, 64)
		samples, _ := strconv.ParseInt(r.Samples, 10, 64)
		end, _ := strconv.ParseInt(r.EndNS, 10, 64)
		stored, _ := strconv.ParseInt(r.StoredMS, 10, 64)
		ms = append(ms, Mark{SID: r.SID, Records: recs, Samples: samples, LastEnd: time.Unix(0, end).UTC(),
			LastStored: time.UnixMilli(stored).UTC()})
	}
	return ms, sc.Err()
}
