package archive

import (
	"context"
	"encoding/json"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Usage is how much the archive holds: in total, per network, and per day of data. Days are the data's
// own UTC days, which in steady state are the days it was written.
type Usage struct {
	Backend   string           `json:"backend"` // sds or s3
	Bytes     int64            `json:"bytes"`
	Files     int64            `json:"files"` // day files (sds) or objects (s3)
	ByNetwork map[string]int64 `json:"by_network"`
	ByDay     map[string]int64 `json:"by_day"`         // "2026-11-28" -> bytes
	Disk      *Disk            `json:"disk,omitempty"` // the filesystem the archive is on; unknown for s3
}

// Disk is a filesystem's capacity.
type Disk struct {
	Free  int64 `json:"free"`
	Total int64 `json:"total"`
}

// UsageReporter is implemented by archives that can say how much they hold.
type UsageReporter interface {
	Usage(ctx context.Context) (Usage, error)
}

// Usage walks the SDS tree: root/YEAR/NET/STA/CHA.D/NET.STA.LOC.CHA.D.YEAR.DOY.
func (s *SDS) Usage(ctx context.Context) (Usage, error) {
	u := Usage{Backend: "sds", ByNetwork: map[string]int64{}, ByDay: map[string]int64{}}
	err := filepath.WalkDir(s.root, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		day, net, ok := sdsDay(d.Name())
		if !ok {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil // removed while walking
		}
		u.Bytes += info.Size()
		u.Files++
		u.ByNetwork[net] += info.Size()
		u.ByDay[day] += info.Size()
		return nil
	})
	if err != nil {
		return u, err
	}
	u.Disk = diskOf(s.root)
	return u, nil
}

// sdsDay reads the network and the UTC day from an SDS day-file name.
func sdsDay(name string) (day, network string, ok bool) {
	p := strings.Split(name, ".")
	if len(p) != 7 || p[4] != "D" {
		return "", "", false
	}
	y, err1 := strconv.Atoi(p[5])
	doy, err2 := strconv.Atoi(p[6])
	if err1 != nil || err2 != nil || doy < 1 || doy > 366 {
		return "", "", false
	}
	return time.Date(y, 1, doy, 0, 0, 0, 0, time.UTC).Format(time.DateOnly), p[0], true
}

func diskOf(path string) *Disk {
	var st syscall.Statfs_t
	if syscall.Statfs(path, &st) != nil {
		return nil
	}
	bs := int64(st.Bsize)
	return &Disk{Free: int64(st.Bavail) * bs, Total: int64(st.Blocks) * bs}
}

// Usage sums the index: each entry is a record's byte range in an object. FINAL counts a record once even before
// ClickHouse merges the rows that replaced it (compaction rewrites entries).
func (s *S3) Usage(ctx context.Context) (Usage, error) {
	u := Usage{Backend: "s3", ByNetwork: map[string]int64{}, ByDay: map[string]int64{}}
	idx, ok := s.Idx.(*CHIndex)
	if !ok {
		return u, nil
	}
	out, err := idx.DB.Query(ctx, `SELECT splitByChar('_', replaceOne(sid, 'FDSN:', ''))[1] AS net, toString(toDate(start)) AS day,
		toInt64(sum(length)) AS bytes
		FROM waveform_index FINAL GROUP BY net, day`, nil)
	if err != nil {
		return u, err
	}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line == "" {
			continue
		}
		var r struct {
			Net   string `json:"net"`
			Day   string `json:"day"`
			Bytes int64  `json:"bytes,string"` // Int64 values arrive as strings in JSON output
		}
		if err := json.Unmarshal([]byte(line), &r); err != nil {
			return u, err
		}
		u.Bytes += r.Bytes
		u.ByNetwork[r.Net] += r.Bytes
		u.ByDay[r.Day] += r.Bytes
	}
	// Counted on their own: before compaction one object holds a batch of many streams and days.
	n, err := idx.DB.Query(ctx, "SELECT toInt64(uniqExact(object)) AS n FROM waveform_index FINAL", nil)
	if err != nil {
		return u, err
	}
	var c struct {
		N int64 `json:"n,string"`
	}
	if err := json.Unmarshal(n, &c); err == nil {
		u.Files = c.N
	}
	return u, nil
}
