package recorder

import (
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/segments"
)

const (
	rescanEvery = 30 * time.Second
	tolerance   = 2 * time.Second
)

type file struct {
	path       string
	name       string
	size       int64
	mtime      time.Time
	start, end time.Time
}

// Recording is one camera's buffer: its files, and the recorder's state when the agent records it.
type Recording struct {
	cfg Config

	mu       sync.Mutex
	files    []file
	scanned  time.Time
	scanErr  error
	state    string // recording or failed, when the agent records
	detail   string
	running  bool
	upSince  time.Time
	rejected map[string]bool
}

func newRecording(cfg Config) *Recording {
	r := &Recording{cfg: cfg}
	if cfg.Record != nil {
		r.state = "recording"
	}
	return r
}

// snapshot returns the buffer's files, oldest first, rescanning the folder at most every 30 s.
func (r *Recording) snapshot(now time.Time) ([]file, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.scanned.IsZero() || now.Sub(r.scanned) >= rescanEvery || now.Before(r.scanned) {
		r.files, r.scanErr = r.scanLocked()
		r.scanned = now
	}
	return r.files, r.scanErr
}

func (r *Recording) rescan(now time.Time) ([]file, error) {
	r.mu.Lock()
	r.scanned = time.Time{}
	r.mu.Unlock()
	return r.snapshot(now)
}

func (r *Recording) scanLocked() ([]file, error) {
	if _, err := os.Stat(r.cfg.Dir); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var out []file
	for _, p := range r.cfg.patterns() {
		paths, err := filepath.Glob(filepath.Join(r.cfg.Dir, p))
		if err != nil {
			return nil, err
		}
		for _, path := range paths {
			if seen[path] {
				continue
			}
			seen[path] = true
			info, err := os.Stat(path)
			if err != nil || info.IsDir() {
				continue
			}
			f := file{path: path, name: filepath.Base(path), size: info.Size(), mtime: info.ModTime().UTC()}
			if r.cfg.Timing == "mtime" {
				f.end = f.mtime
				f.start = f.end.Add(-r.cfg.period())
			} else {
				t, ok := segments.NameTime(f.name)
				if !ok {
					if r.rejected == nil {
						r.rejected = map[string]bool{}
					}
					if !r.rejected[path] {
						r.rejected[path] = true
						slog.Warn("recorder: no time in the file name; ignoring it", "sid", r.cfg.SID, "file", f.name)
					}
					continue
				}
				f.start = t
			}
			out = append(out, f)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].start.Before(out[j].start) })
	if r.cfg.Timing != "mtime" {
		spanByName(out, r.cfg.period())
	}
	return out, nil
}

// spanByName ends each file where the next begins when that is within its period, else a period after it began. A
// last write between the start and that end cuts it short (a recording that stopped early).
func spanByName(files []file, period time.Duration) {
	for i := range files {
		f := &files[i]
		f.end = f.start.Add(period)
		if i+1 < len(files) {
			next := files[i+1].start
			if next.After(f.start) && next.Sub(f.start) <= period+tolerance {
				f.end = next
			}
		}
		if f.mtime.After(f.start) && f.mtime.Before(f.end) {
			f.end = f.mtime
		}
	}
}

// mergeSpans joins spans that touch or nearly touch, then joins the oldest ones until at most limit remain.
func mergeSpans(files []file, limit int) []wire.TimeSpan {
	var out []wire.TimeSpan
	for _, f := range files {
		if n := len(out); n > 0 && !f.start.After(out[n-1].To.Add(tolerance)) {
			if f.end.After(out[n-1].To) {
				out[n-1].To = f.end
			}
			continue
		}
		out = append(out, wire.TimeSpan{From: f.start, To: f.end})
	}
	if extra := len(out) - limit; limit > 0 && extra > 0 {
		head := wire.TimeSpan{From: out[0].From, To: out[extra].To}
		out = append([]wire.TimeSpan{head}, out[extra+1:]...)
	}
	return out
}

// Index is what the heartbeat reports about the buffer.
func (r *Recording) Index(now time.Time) wire.RecordingIndex {
	files, err := r.snapshot(now)
	idx := wire.RecordingIndex{SID: r.cfg.SID, Source: r.cfg.source(), State: "idle"}
	if r.cfg.Record != nil {
		r.mu.Lock()
		idx.State, idx.Detail = r.state, r.detail
		r.mu.Unlock()
		if stale, newest := r.stale(now); stale && idx.State == "recording" {
			idx.State, idx.Detail = "failed", "ffmpeg runs but writes no files"
			if !newest.IsZero() {
				idx.Detail = fmt.Sprintf("no new file since %s", newest.Format(time.RFC3339))
			}
		}
	}
	if err != nil {
		if idx.State != "failed" {
			idx.State, idx.Detail = "failed", err.Error()
		}
		return idx
	}
	for _, f := range files {
		idx.Files++
		idx.Bytes += f.size
	}
	if len(files) > 0 {
		idx.Oldest = files[0].start
		for _, f := range files {
			if f.end.After(idx.Newest) {
				idx.Newest = f.end
			}
		}
		idx.Spans = mergeSpans(files, wire.MaxRecordingSpans)
	}
	return idx
}

// complete reports whether a file is finished: unchanged for stable_after and not the one the agent is writing.
func (r *Recording) complete(files []file, i int, now time.Time) bool {
	if now.Sub(files[i].mtime) < r.cfg.stableAfter() {
		return false
	}
	if r.cfg.Record != nil && i == len(files)-1 {
		r.mu.Lock()
		running := r.running
		r.mu.Unlock()
		return !running
	}
	return true
}

// prune removes recorded files older than keep, then the oldest while the folder holds more than max_bytes. It never
// touches a recorder's folder, nor the newest file, which may be being written. A file in a held window (a clip request
// not yet finished) outlives keep, but not max_bytes.
func (r *Recording) prune(now time.Time, held []wire.TimeSpan) {
	if r.cfg.Record == nil {
		return
	}
	files, err := r.rescan(now)
	if err != nil || len(files) < 2 {
		return
	}
	var total int64
	for _, f := range files {
		total += f.size
	}
	removed := false
	cutoff := now.Add(-r.cfg.keep())
	for i, f := range files[:len(files)-1] {
		over := r.cfg.MaxBytes > 0 && total > r.cfg.MaxBytes
		if !f.end.Before(cutoff) && !over {
			break
		}
		if !over && heldBy(f, held) {
			continue
		}
		if err := os.Remove(f.path); err != nil && !os.IsNotExist(err) {
			slog.Warn("recorder: cannot remove an old file", "sid", r.cfg.SID, "file", files[i].name, "err", err)
			continue
		}
		total -= f.size
		removed = true
	}
	if removed {
		_, _ = r.rescan(now)
	}
}

func heldBy(f file, held []wire.TimeSpan) bool {
	for _, w := range held {
		if f.start.Before(w.To) && w.From.Before(f.end) {
			return true
		}
	}
	return false
}
