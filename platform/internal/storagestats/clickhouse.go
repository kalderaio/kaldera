package storagestats

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
)

func rows[T any](out []byte) ([]T, error) {
	var res []T
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line == "" {
			continue
		}
		var r T
		if err := json.Unmarshal([]byte(line), &r); err != nil {
			return nil, err
		}
		res = append(res, r)
	}
	return res, nil
}

// ClickHouse measures every table from system.parts (active parts only) and the disks from system.disks. Daily
// partitions (toYYYYMMDD) give bytes per day; monthly ones (toYYYYMM) are spread over their days.
func ClickHouse(ctx context.Context, ch *clickhouse.Client, now time.Time) Store {
	s := Store{ID: "clickhouse", Configured: true, ByDay: []DayBytes{}, Parts: []Part{}}
	out, err := ch.Query(ctx, `SELECT database, table, partition,
		toString(sum(rows)) AS rows, toString(sum(bytes_on_disk)) AS bytes, toString(sum(data_uncompressed_bytes)) AS raw
		FROM system.parts WHERE active AND database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema')
		GROUP BY database, table, partition`, nil)
	if err != nil {
		s.Error = err.Error()
		return s
	}
	type row struct {
		Database  string `json:"database"`
		Table     string `json:"table"`
		Partition string `json:"partition"`
		Rows      int64  `json:"rows,string"`
		Bytes     int64  `json:"bytes,string"`
		Raw       int64  `json:"raw,string"`
	}
	rs, err := rows[row](out)
	if err != nil {
		s.Error = err.Error()
		return s
	}
	parts := map[string]*Part{}
	byDay := map[string]int64{}
	for _, r := range rs {
		name := r.Table
		if r.Database != "default" {
			name = r.Database + "." + r.Table
		}
		p := parts[name]
		if p == nil {
			p = &Part{Name: name}
			parts[name] = p
		}
		p.Bytes += r.Bytes
		p.Items += r.Rows
		p.Uncompressed += r.Raw
		p.Partitions++
		s.Bytes += r.Bytes
		s.Items += r.Rows
		switch pt := strings.Trim(r.Partition, "'"); len(pt) {
		case 8:
			if d, err := time.Parse("20060102", pt); err == nil {
				byDay[d.Format(time.DateOnly)] += r.Bytes
			}
		case 6:
			if m, err := time.Parse("200601", pt); err == nil {
				SpreadMonth(byDay, m, r.Bytes, now)
			}
		}
	}

	if out, err := ch.Query(ctx, `SELECT database, name, engine_full FROM system.tables
		WHERE database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema')`, nil); err == nil {
		type tbl struct {
			Database string `json:"database"`
			Name     string `json:"name"`
			Engine   string `json:"engine_full"`
		}
		ts, _ := rows[tbl](out)
		for _, t := range ts {
			name := t.Name
			if t.Database != "default" {
				name = t.Database + "." + t.Name
			}
			if p := parts[name]; p != nil {
				p.TTL = ttlOf(t.Engine)
			}
		}
	}
	for _, p := range parts {
		s.Parts = append(s.Parts, *p)
	}
	sortParts(s.Parts)
	s.ByDay, s.GrowthPerDay = Days(byDay, now)

	if out, err := ch.Query(ctx, `SELECT name, toString(free_space) AS free, toString(total_space) AS total FROM system.disks
		ORDER BY total_space DESC LIMIT 1`, nil); err == nil {
		type disk struct {
			Name  string `json:"name"`
			Free  int64  `json:"free,string"`
			Total int64  `json:"total,string"`
		}
		if ds, _ := rows[disk](out); len(ds) > 0 && ds[0].Total > 0 {
			s.Disk = &Disk{Name: ds[0].Name, Free: ds[0].Free, Total: ds[0].Total}
		}
	}
	return s
}

// ttlOf extracts the TTL clause from a table's engine definition.
func ttlOf(engine string) string {
	i := strings.Index(engine, " TTL ")
	if i < 0 {
		return ""
	}
	ttl := engine[i+5:]
	if j := strings.Index(ttl, " SETTINGS "); j >= 0 {
		ttl = ttl[:j]
	}
	return strings.TrimSpace(ttl)
}

// Segments sums the segment index: bytes per kind of file (SegmentGroup) and per day of data.
func Segments(ctx context.Context, ch *clickhouse.Client, now time.Time) Store {
	s := Store{ID: "segments", Configured: true, ByDay: []DayBytes{}, Parts: []Part{}}
	out, err := ch.Query(ctx, `SELECT format, toString(toDate(start)) AS day, toString(count()) AS n, toString(sum(size)) AS bytes
		FROM segment_index FINAL GROUP BY format, day`, nil)
	if err != nil {
		s.Error = err.Error()
		return s
	}
	type row struct {
		Format string `json:"format"`
		Day    string `json:"day"`
		N      int64  `json:"n,string"`
		Bytes  int64  `json:"bytes,string"`
	}
	rs, err := rows[row](out)
	if err != nil {
		s.Error = err.Error()
		return s
	}
	parts := map[string]*Part{}
	byDay := map[string]int64{}
	for _, r := range rs {
		g := SegmentGroup(r.Format)
		p := parts[g]
		if p == nil {
			p = &Part{Name: g}
			parts[g] = p
		}
		p.Bytes += r.Bytes
		p.Items += r.N
		s.Bytes += r.Bytes
		s.Items += r.N
		byDay[r.Day] += r.Bytes
	}
	for _, p := range parts {
		s.Parts = append(s.Parts, *p)
	}
	sortParts(s.Parts)
	s.ByDay, s.GrowthPerDay = Days(byDay, now)
	return s
}

func SegmentGroup(format string) string {
	switch {
	case format == "jpeg" || format == "png":
		return "camera-stills"
	case format == "mp4":
		return "camera-clips"
	case strings.HasPrefix(format, "rinex"):
		return "gnss"
	default:
		return format
	}
}
