package archive

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
	"github.com/openkaldera/kaldera/platform/internal/objectstore"
)

type S3Config = objectstore.Config

// S3Objects is an ObjectStore on an S3 bucket.
type S3Objects struct{ b *objectstore.Bucket }

// NewS3Objects connects and creates the bucket if it does not exist.
func NewS3Objects(ctx context.Context, c S3Config) (*S3Objects, error) {
	b, err := objectstore.New(ctx, c)
	if err != nil {
		return nil, err
	}
	return &S3Objects{b: b}, nil
}

// Put writes an object. Objects are immutable; writing the same key again writes the same bytes.
func (s *S3Objects) Put(ctx context.Context, key string, data []byte) error {
	return s.b.Put(ctx, key, data, "application/vnd.fdsn.mseed3")
}

// GetRange reads length bytes at offset.
func (s *S3Objects) GetRange(ctx context.Context, key string, offset, length int64) ([]byte, error) {
	return s.b.GetRange(ctx, key, offset, length)
}

// Delete removes an object (compaction).
func (s *S3Objects) Delete(ctx context.Context, key string) error { return s.b.Delete(ctx, key) }

// List returns the objects under prefix (the orphan sweep).
func (s *S3Objects) List(ctx context.Context, prefix string) ([]ListedObject, error) {
	objs, err := s.b.List(ctx, prefix)
	if err != nil {
		return nil, err
	}
	out := make([]ListedObject, len(objs))
	for i, o := range objs {
		out[i] = ListedObject{Key: o.Key, Size: o.Size, Modified: o.Modified}
	}
	return out, nil
}

// PrepareIndex applies the ClickHouse migrations that create the index (0002) in mode "auto" (the default), or only
// checks that the migration Job applied them in mode "check" (clickhouse.PrepareSchema). An index outside
// ClickHouse needs nothing.
func (s *S3) PrepareIndex(ctx context.Context, mode string) error {
	if c, ok := s.Idx.(*CHIndex); ok {
		return c.DB.PrepareSchema(ctx, mode)
	}
	return nil
}

// CHIndex is the index in ClickHouse (table waveform_index).
type CHIndex struct {
	DB *clickhouse.Client
}

const chTime = "2006-01-02 15:04:05.000000000"

type chRow struct {
	SID     string `json:"sid"`
	StartNS string `json:"start_ns"` // Int64 values arrive as strings in JSON output
	EndNS   string `json:"end_ns"`
	Samples uint32 `json:"samples"`
	CRC     uint32 `json:"crc"`
	Object  string `json:"object"`
	Offset  string `json:"offset"`
	Length  uint32 `json:"length"`
}

func (c *CHIndex) query(ctx context.Context, where string, params map[string]string) ([]Entry, error) {
	out, err := c.DB.Query(ctx, `SELECT sid, toString(toUnixTimestamp64Nano(start)) AS start_ns,
       toString(toUnixTimestamp64Nano(end)) AS end_ns, samples, crc, object, toString(offset) AS offset, length
FROM waveform_index FINAL WHERE `+where, params)
	if err != nil {
		return nil, err
	}
	var es []Entry
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		if len(bytes.TrimSpace(sc.Bytes())) == 0 {
			continue
		}
		var r chRow
		if err := json.Unmarshal(sc.Bytes(), &r); err != nil {
			return nil, fmt.Errorf("archive: index row: %w", err)
		}
		s, _ := strconv.ParseInt(r.StartNS, 10, 64)
		e, _ := strconv.ParseInt(r.EndNS, 10, 64)
		off, _ := strconv.ParseUint(r.Offset, 10, 64)
		es = append(es, Entry{SID: r.SID, Start: time.Unix(0, s).UTC(), End: time.Unix(0, e).UTC(), Samples: r.Samples,
			CRC: r.CRC, Object: r.Object, Offset: off, Length: r.Length})
	}
	return es, sc.Err()
}

// Overlapping finds records that overlap [start, end]. A record lasts at most a day, which bounds the scan.
func (c *CHIndex) Overlapping(ctx context.Context, sid string, start, end time.Time) ([]Entry, error) {
	return c.query(ctx, `sid = {sid:String} AND start >= {lo:DateTime64(9, 'UTC')} AND start <= {end:DateTime64(9, 'UTC')}
  AND end >= {start:DateTime64(9, 'UTC')} ORDER BY start`, map[string]string{
		"sid": sid, "lo": start.Add(-24 * time.Hour).UTC().Format(chTime),
		"start": start.UTC().Format(chTime), "end": end.UTC().Format(chTime)})
}

// Starting finds records that start in [from, to].
func (c *CHIndex) Starting(ctx context.Context, sid string, from, to time.Time) ([]Entry, error) {
	return c.query(ctx, `sid = {sid:String} AND start >= {from:DateTime64(9, 'UTC')} AND start <= {to:DateTime64(9, 'UTC')}`,
		map[string]string{"sid": sid, "from": from.UTC().Format(chTime), "to": to.UTC().Format(chTime)})
}

// Insert adds index rows. ClickHouse acknowledges an insert after it is written.
func (c *CHIndex) Insert(ctx context.Context, es []Entry) error {
	var buf bytes.Buffer
	for _, e := range es {
		m := map[string]any{
			"sid": e.SID, "start": e.Start.UTC().Format(chTime), "end": e.End.UTC().Format(chTime),
			"samples": e.Samples, "crc": e.CRC, "object": e.Object, "offset": e.Offset, "length": e.Length,
		}
		if !e.Stored.IsZero() {
			m["stored_at"] = e.Stored.UTC().Format("2006-01-02 15:04:05.000")
		}
		row, _ := json.Marshal(m)
		buf.Write(row)
		buf.WriteByte('\n')
	}
	return c.DB.InsertJSONEachRow(ctx, "waveform_index", buf.Bytes())
}

// Streams lists the streams with records starting in [from, to].
func (c *CHIndex) Streams(ctx context.Context, from, to time.Time) ([]string, error) {
	out, err := c.DB.Query(ctx, `SELECT DISTINCT sid FROM waveform_index
WHERE start >= {from:DateTime64(9, 'UTC')} AND start <= {to:DateTime64(9, 'UTC')} ORDER BY sid`,
		map[string]string{"from": from.UTC().Format(chTime), "to": to.UTC().Format(chTime)})
	if err != nil {
		return nil, err
	}
	var sids []string
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		var r struct {
			SID string `json:"sid"`
		}
		if json.Unmarshal(sc.Bytes(), &r) == nil && r.SID != "" {
			sids = append(sids, r.SID)
		}
	}
	return sids, sc.Err()
}

// References counts the current index rows of sid that point into object, searching the day of around and the
// days either side (an object holds at most one flush, which never spans more than two days).
func (c *CHIndex) References(ctx context.Context, sid string, around time.Time, object string) (int, error) {
	out, err := c.DB.Query(ctx, `SELECT toString(count()) AS n FROM waveform_index FINAL
WHERE sid = {sid:String} AND start >= {from:DateTime64(9, 'UTC')} AND start <= {to:DateTime64(9, 'UTC')} AND object = {obj:String}`,
		map[string]string{"sid": sid, "obj": object,
			"from": around.Add(-24 * time.Hour).UTC().Format(chTime), "to": around.Add(48 * time.Hour).UTC().Format(chTime)})
	if err != nil {
		return 0, err
	}
	var r struct {
		N string `json:"n"`
	}
	if err := json.Unmarshal(bytes.TrimSpace(out), &r); err != nil {
		return 0, err
	}
	return strconv.Atoi(r.N)
}

func isNotFound(err error) bool { return errors.Is(err, objectstore.ErrNotFound) }
