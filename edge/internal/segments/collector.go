package segments

import (
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/shared/durable"
)

type Collector struct {
	SID         string        `json:"sid"`
	Dir         string        `json:"dir"`
	Patterns    []string      `json:"patterns"`     // glob patterns, default *.rnx, *.crx, *.??o, and their .gz
	Period      time.Duration `json:"period"`       // a file's span when neither its name nor its header gives one, default 1 h
	StableAfter time.Duration `json:"stable_after"` // a file unchanged this long is complete, default 2 min
	ContentType string        `json:"content_type"` // default application/octet-stream
	// Timing: "" RINEX name or header; "name" a UTC time in the name (NameTime); "mtime" the last write, taken as
	// the span's end (a camera closes a clip when its recording ends).
	Timing    string        `json:"timing"`
	Remove    bool          `json:"remove"`     // once stored; for spools, not the producer's own files
	ScanEvery time.Duration `json:"scan_every"` // default 1 min
	// Snapshot, when set, fetches stills from a camera into Dir.
	Snapshot  *Snapshot `json:"snapshot"`
	StateFile string    `json:"-"`
}

// Uploader returns nil only when the platform stored the file.
type Uploader func(ctx context.Context, sid string, start, end time.Time, sha string, contentType string, body io.Reader, size int64) error

type stamp struct {
	Size    int64     `json:"size"`
	ModTime time.Time `json:"mtime"`
}

type collectorState struct {
	Sent map[string]string `json:"sent"` // file name -> SHA-256 of what was sent
	// Stamps lets a scan skip hashing a file that has not changed since it was sent.
	Stamps map[string]stamp `json:"stamps,omitempty"`
}

func (c *Collector) patterns() []string {
	if len(c.Patterns) > 0 {
		return c.Patterns
	}
	return []string{"*.rnx", "*.crx", "*.??o", "*.rnx.gz", "*.crx.gz", "*.??o.gz"}
}

func (c *Collector) Interval() time.Duration {
	if c.ScanEvery > 0 {
		return c.ScanEvery
	}
	return time.Minute
}

// Scan remembers a file only after the platform accepted it, so a failed upload is retried on the next scan.
func (c *Collector) Scan(ctx context.Context, up Uploader, now time.Time) (int, error) {
	stable := c.StableAfter
	if stable <= 0 {
		stable = 2 * time.Minute
	}
	var st collectorState
	if err := durable.ReadJSON(c.StateFile, &st); err != nil && !errors.Is(err, os.ErrNotExist) {
		return 0, err
	}
	if st.Sent == nil {
		st.Sent = map[string]string{}
	}
	if st.Stamps == nil {
		st.Stamps = map[string]stamp{}
	}
	var files []string
	for _, p := range c.patterns() {
		m, err := filepath.Glob(filepath.Join(c.Dir, p))
		if err != nil {
			return 0, err
		}
		files = append(files, m...)
	}
	sort.Strings(files)
	if c.forget(&st, files) {
		if err := durable.WriteJSON(c.StateFile, st); err != nil {
			return 0, err
		}
	}
	sent := 0
	for _, path := range files {
		if ctx.Err() != nil {
			return sent, ctx.Err()
		}
		info, err := os.Stat(path)
		if err != nil || info.IsDir() || now.Sub(info.ModTime()) < stable {
			continue // still being written
		}
		name := filepath.Base(path)
		if s, ok := st.Stamps[name]; ok && s.Size == info.Size() && s.ModTime.Equal(info.ModTime()) && st.Sent[name] != "" {
			continue
		}
		sha, err := fileSHA(path)
		if err != nil {
			return sent, err
		}
		if st.Sent[name] == sha {
			st.Stamps[name] = stamp{info.Size(), info.ModTime()}
			continue
		}
		start, end, err := c.span(path, info.ModTime())
		if err != nil {
			slog.Warn("segments: cannot tell the file's time range; skipping it", "file", name, "err", err)
			continue
		}
		f, err := os.Open(path)
		if err != nil {
			return sent, err
		}
		err = up(ctx, c.SID, start, end, sha, c.contentType(), f, info.Size())
		f.Close()
		if err != nil {
			return sent, fmt.Errorf("%s: %w", name, err)
		}
		if c.Remove {
			_ = os.Remove(path)
		} else {
			st.Sent[name] = sha
			st.Stamps[name] = stamp{info.Size(), info.ModTime()}
		}
		if err := durable.WriteJSON(c.StateFile, st); err != nil {
			return sent, err
		}
		sent++
	}
	return sent, nil
}

// forget drops state for vanished files, so a directory a camera keeps rotating does not grow it without end.
func (c *Collector) forget(st *collectorState, files []string) bool {
	present := make(map[string]bool, len(files))
	for _, f := range files {
		present[filepath.Base(f)] = true
	}
	dropped := false
	for name := range st.Sent {
		if !present[name] {
			delete(st.Sent, name)
			delete(st.Stamps, name)
			dropped = true
		}
	}
	return dropped
}

func (c *Collector) contentType() string {
	if c.ContentType != "" {
		return c.ContentType
	}
	return "application/octet-stream"
}

func (c *Collector) period() time.Duration {
	if c.Period > 0 {
		return c.Period
	}
	return time.Hour
}

func (c *Collector) span(path string, mtime time.Time) (time.Time, time.Time, error) {
	switch c.Timing {
	case "name":
		t, ok := NameTime(filepath.Base(path))
		if !ok {
			return time.Time{}, time.Time{}, errors.New("no timestamp in the file name")
		}
		return t, t.Add(c.period()), nil
	case "mtime":
		end := mtime.UTC()
		return end.Add(-c.period()), end, nil
	case "":
		return c.rinexSpan(path)
	default:
		return time.Time{}, time.Time{}, fmt.Errorf("unknown timing %q", c.Timing)
	}
}

// rinexSpan finds a file's time range from its RINEX name, else its header.
func (c *Collector) rinexSpan(path string) (time.Time, time.Time, error) {
	if start, period, ok := RINEXSpan(path); ok {
		return start, start.Add(period), nil
	}
	f, err := os.Open(path)
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	defer f.Close()
	var r io.Reader = f
	if strings.HasSuffix(path, ".gz") {
		gz, err := gzip.NewReader(f)
		if err != nil {
			return time.Time{}, time.Time{}, err
		}
		defer gz.Close()
		r = gz
	}
	if first, last, ok := RINEXFirstObs(r); ok {
		if last.After(first) {
			return first, last, nil
		}
		return first, first.Add(c.period()), nil
	}
	return time.Time{}, time.Time{}, errors.New("no RINEX name or header times")
}

func fileSHA(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
