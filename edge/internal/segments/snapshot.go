package segments

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"time"
)

// Snapshot spools each frame in the collector's directory until uploaded, so a link outage keeps the frames.
type Snapshot struct {
	URL      string        `json:"url"`
	Every    time.Duration `json:"every"`    // default 1 min
	Username string        `json:"username"` // HTTP basic auth
	Password string        `json:"password"`
	MaxSpool int64         `json:"max_spool"` // bytes kept while the link is down, oldest dropped first; default 1 GiB
}

const nameLayout = "20060102T150405Z"

func (s *Snapshot) every() time.Duration {
	if s.Every > 0 {
		return s.Every
	}
	return time.Minute
}

// Run starts at the next whole interval, so frames from several cameras line up.
func (s *Snapshot) Run(ctx context.Context, dir string) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		slog.Error("snapshot: spool directory", "dir", dir, "err", err)
		return
	}
	client := &http.Client{Timeout: s.every()}
	for {
		next := time.Now().Truncate(s.every()).Add(s.every())
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Until(next)):
		}
		if err := s.take(ctx, client, dir, next.UTC()); err != nil && ctx.Err() == nil {
			slog.Warn("snapshot: no frame", "url", redact(s.URL), "err", err)
		}
		s.trim(dir)
	}
}

func (s *Snapshot) take(ctx context.Context, client *http.Client, dir string, at time.Time) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.URL, nil)
	if err != nil {
		return err
	}
	if s.Username != "" {
		req.SetBasicAuth(s.Username, s.Password)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("camera answered %s", resp.Status)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		return err
	}
	clean, err := StripJPEGMetadata(raw)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".frame-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(clean); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	// Back-dated past the collector's stable time: the frame is complete once it is renamed into place.
	old := at.Add(-time.Hour)
	_ = os.Chtimes(tmp.Name(), old, old)
	return os.Rename(tmp.Name(), filepath.Join(dir, at.Format(nameLayout)+".jpg"))
}

func (s *Snapshot) trim(dir string) {
	limit := s.MaxSpool
	if limit <= 0 {
		limit = 1 << 30
	}
	files, _ := filepath.Glob(filepath.Join(dir, "*.jpg"))
	sort.Strings(files) // names are times, so this is oldest first
	var total int64
	sizes := make([]int64, len(files))
	for i, f := range files {
		if info, err := os.Stat(f); err == nil {
			sizes[i] = info.Size()
			total += sizes[i]
		}
	}
	for i := 0; total > limit && i < len(files); i++ {
		if os.Remove(files[i]) == nil {
			total -= sizes[i]
			slog.Warn("snapshot: spool full; dropped the oldest frame", "file", filepath.Base(files[i]))
		}
	}
}

var (
	compactTime = regexp.MustCompile(`(\d{8})[T_-]?(\d{6})`)
	unixTime    = regexp.MustCompile(`(?:^|\D)(\d{10})(?:\D|$)`)
)

// NameTime reads a UTC time from a file name: 20261129T101500Z, 20261129_101500, 20261129-101500 or Unix seconds.
func NameTime(name string) (time.Time, bool) {
	if m := compactTime.FindStringSubmatch(name); m != nil {
		if t, err := time.Parse("20060102150405", m[1]+m[2]); err == nil {
			return t, true
		}
	}
	if m := unixTime.FindStringSubmatch(name); m != nil {
		if n, err := strconv.ParseInt(m[1], 10, 64); err == nil {
			return time.Unix(n, 0).UTC(), true
		}
	}
	return time.Time{}, false
}

func redact(u string) string {
	return regexp.MustCompile(`//[^/@]+@`).ReplaceAllString(u, "//***@")
}

func (c *Collector) UseSnapshotDefaults() {
	if c.Snapshot == nil {
		return
	}
	c.Patterns = []string{"*.jpg"}
	c.Timing = "name"
	c.Remove = true
	c.ContentType = "image/jpeg"
	if c.Period <= 0 {
		c.Period = c.Snapshot.every()
	}
	if c.ScanEvery <= 0 {
		c.ScanEvery = c.Snapshot.every()
	}
}
