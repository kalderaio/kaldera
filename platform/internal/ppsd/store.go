package ppsd

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"math"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
)

// Store keeps segments in ClickHouse (qc_psd): one row per channel and hour, the curve as tenths of a dB from its
// first grid period. A histogram over any period and channel is built from these rows when asked.
type Store struct{ DB *clickhouse.Client }

const chTime = "2006-01-02 15:04:05"

type row struct {
	SID      string  `json:"sid"`
	Start    string  `json:"start"`
	K0       int     `json:"k0"`
	DB       []int16 `json:"db"`
	Response string  `json:"response"`
	Windows  int     `json:"windows"`
}

func encodeDB(db []float64) []int16 {
	out := make([]int16, len(db))
	for i, v := range db {
		switch {
		case math.IsNaN(v):
			out[i] = math.MinInt16
		default:
			out[i] = int16(math.Max(-3000, math.Min(3000, math.Round(v*10))))
		}
	}
	return out
}

func decodeDB(xs []int16) []float64 {
	out := make([]float64, len(xs))
	for i, v := range xs {
		if v == math.MinInt16 {
			out[i] = math.NaN()
		} else {
			out[i] = float64(v) / 10
		}
	}
	return out
}

func (s *Store) Insert(ctx context.Context, segs []Segment) error {
	if len(segs) == 0 {
		return nil
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	for _, g := range segs {
		if err := enc.Encode(row{g.SID, g.Start.UTC().Format(chTime), g.Curve.K0, encodeDB(g.Curve.DB), g.Response, g.Windows}); err != nil {
			return err
		}
	}
	return s.DB.InsertJSONEachRow(ctx, "qc_psd", b.Bytes())
}

// Segments returns the segments that started in [from, to), of one channel or (sid "") of all, by channel and time.
func (s *Store) Segments(ctx context.Context, sid string, from, to time.Time) ([]Segment, error) {
	q := `SELECT sid, formatDateTime(start, '%Y-%m-%dT%H:%i:%SZ') AS start, k0, db, response, windows FROM qc_psd FINAL
		WHERE start >= {from:DateTime} AND start < {to:DateTime}`
	p := map[string]string{"from": from.UTC().Format(chTime), "to": to.UTC().Format(chTime)}
	if sid != "" {
		q += ` AND sid = {sid:String}`
		p["sid"] = sid
	}
	out, err := s.DB.Query(ctx, q+` ORDER BY sid, start SETTINGS prefer_column_name_to_alias = 1`, p)
	if err != nil {
		return nil, err
	}
	return parseRows(out)
}

// Starts returns when the stored segments of one channel in [from, to) start.
func (s *Store) Starts(ctx context.Context, sid string, from, to time.Time) ([]time.Time, error) {
	out, err := s.DB.Query(ctx, `SELECT DISTINCT formatDateTime(start, '%Y-%m-%dT%H:%i:%SZ') AS start FROM qc_psd
		WHERE sid = {sid:String} AND start >= {from:DateTime} AND start < {to:DateTime} SETTINGS prefer_column_name_to_alias = 1`,
		map[string]string{"sid": sid, "from": from.UTC().Format(chTime), "to": to.UTC().Format(chTime)})
	if err != nil {
		return nil, err
	}
	var res []time.Time
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		var r struct{ Start string }
		if err := json.Unmarshal(sc.Bytes(), &r); err != nil {
			return nil, err
		}
		at, err := time.Parse(time.RFC3339, r.Start)
		if err != nil {
			return nil, err
		}
		res = append(res, at)
	}
	return res, sc.Err()
}

func parseRows(b []byte) ([]Segment, error) {
	var res []Segment
	sc := bufio.NewScanner(bytes.NewReader(b))
	sc.Buffer(nil, 64<<20)
	for sc.Scan() {
		var r row
		if err := json.Unmarshal(sc.Bytes(), &r); err != nil {
			return nil, err
		}
		at, err := time.Parse(time.RFC3339, r.Start)
		if err != nil {
			return nil, err
		}
		res = append(res, Segment{SID: r.SID, Start: at, Curve: Curve{K0: r.K0, DB: decodeDB(r.DB)}, Response: r.Response, Windows: r.Windows})
	}
	return res, sc.Err()
}
