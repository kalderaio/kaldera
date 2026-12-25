// Package sds stores miniSEED 3 records in the SeisComP Data Structure (SDS) layout:
//
//	<root>/<YEAR>/<NET>/<STA>/<CHA>.D/<NET>.<STA>.<LOC>.<CHA>.D.<YEAR>.<DOY>
//
// A record goes into the day file of its start time. Records are appended in arrival order; readers sort.
//
// Writes are idempotent: a record's identity is (start time, sample count, CRC), so a block delivered twice (retry,
// crash replay, second gateway) is stored once. Identities are rebuilt from the file on open, so deduplication
// survives restarts. Same start and count with a different CRC is a conflict: stored and counted, never dropped.
//
// On open, a torn last record is truncated; damage before it is reported as corruption and the file is refused.
package sds

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

// ErrCorrupt means a day file is damaged before its last record.
var ErrCorrupt = errors.New("sds: corrupt day file")

const (
	dirMode  = 0o755
	fileMode = 0o644
)

// Path returns the day file for a source identifier and a time.
func Path(root, sid string, t time.Time) (string, error) {
	n, err := mseed3.ParseSID(sid)
	if err != nil {
		return "", err
	}
	t = t.UTC()
	y := fmt.Sprintf("%04d", t.Year())
	name := fmt.Sprintf("%s.%s.%s.%s.D.%s.%03d", n.Network, n.Station, n.Location, n.Channel, y, t.YearDay())
	return filepath.Join(root, y, n.Network, n.Station, n.Channel+".D", name), nil
}

type key struct {
	start int64
	n     int
	crc   uint32
}

type slot struct {
	start int64
	n     int
}

type dayFile struct {
	f     *os.File
	keys  map[key]struct{}
	slots map[slot]struct{}
	dirty bool
	used  time.Time
}

// Stats counts what Add did.
type Stats struct {
	Added      int64
	Duplicates int64
	Conflicts  int64
	Truncated  int64 // torn tails removed on open
}

// Archive writes records under a root directory. It is safe for concurrent use.
type Archive struct {
	root    string
	maxOpen int
	mu      sync.Mutex
	files   map[string]*dayFile
	stats   Stats
}

// Open returns an archive rooted at dir. maxOpen caps open day files; zero means 256.
func Open(dir string, maxOpen int) (*Archive, error) {
	if maxOpen <= 0 {
		maxOpen = 256
	}
	if err := os.MkdirAll(dir, dirMode); err != nil {
		return nil, err
	}
	return &Archive{root: dir, maxOpen: maxOpen, files: make(map[string]*dayFile)}, nil
}

// Stats returns a copy of the counters.
func (a *Archive) Stats() Stats {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.stats
}

// Add appends one record unless an identical one is already stored. It does not fsync; call Sync before
// acknowledging the records upstream.
func (a *Archive) Add(rec []byte) (bool, error) {
	h, err := mseed3.ParseHeader(rec)
	if err != nil {
		return false, err
	}
	if h.Length != len(rec) {
		return false, fmt.Errorf("sds: record is %d bytes, header says %d", len(rec), h.Length)
	}
	path, err := Path(a.root, h.SID, h.Start)
	if err != nil {
		return false, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	df, err := a.open(path)
	if err != nil {
		return false, err
	}
	df.used = time.Now()
	k := key{h.Start.UnixNano(), h.SampleCount, h.CRC}
	if _, dup := df.keys[k]; dup {
		a.stats.Duplicates++
		return false, nil
	}
	s := slot{k.start, k.n}
	if _, taken := df.slots[s]; taken {
		a.stats.Conflicts++
	}
	if _, err := df.f.Write(rec); err != nil {
		return false, err
	}
	df.keys[k] = struct{}{}
	df.slots[s] = struct{}{}
	df.dirty = true
	a.stats.Added++
	return true, nil
}

// Sync flushes every file written since the last Sync.
func (a *Archive) Sync() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, df := range a.files {
		if df.dirty {
			if err := df.f.Sync(); err != nil {
				return err
			}
			df.dirty = false
		}
	}
	return nil
}

// Close syncs and closes every open file.
func (a *Archive) Close() error {
	err := a.Sync()
	a.mu.Lock()
	defer a.mu.Unlock()
	for p, df := range a.files {
		df.f.Close()
		delete(a.files, p)
	}
	return err
}

func (a *Archive) open(path string) (*dayFile, error) {
	if df, ok := a.files[path]; ok {
		return df, nil
	}
	if len(a.files) >= a.maxOpen {
		if err := a.evictLocked(); err != nil {
			return nil, err
		}
	}
	if err := os.MkdirAll(filepath.Dir(path), dirMode); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, fileMode)
	if err != nil {
		return nil, err
	}
	df := &dayFile{f: f, keys: make(map[key]struct{}), slots: make(map[slot]struct{})}
	good, truncated, err := scan(f, func(h mseed3.Header) {
		df.keys[key{h.Start.UnixNano(), h.SampleCount, h.CRC}] = struct{}{}
		df.slots[slot{h.Start.UnixNano(), h.SampleCount}] = struct{}{}
	})
	if err != nil {
		f.Close()
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if truncated {
		if err := f.Truncate(good); err != nil {
			f.Close()
			return nil, err
		}
		if err := f.Sync(); err != nil {
			f.Close()
			return nil, err
		}
		a.stats.Truncated++
	}
	if _, err := f.Seek(good, io.SeekStart); err != nil {
		f.Close()
		return nil, err
	}
	a.files[path] = df
	return df, nil
}

// evictLocked closes the least recently used clean file, syncing first if needed.
func (a *Archive) evictLocked() error {
	var oldest string
	var t time.Time
	for p, df := range a.files {
		if oldest == "" || df.used.Before(t) {
			oldest, t = p, df.used
		}
	}
	df := a.files[oldest]
	if df.dirty {
		if err := df.f.Sync(); err != nil {
			return err
		}
	}
	df.f.Close()
	delete(a.files, oldest)
	return nil
}

// scan reads every record header. It returns the length of the valid prefix and whether a torn tail follows it.
func scan(f *os.File, each func(mseed3.Header)) (int64, bool, error) {
	data, err := io.ReadAll(f)
	if err != nil {
		return 0, false, err
	}
	off := 0
	for off < len(data) {
		h, err := mseed3.ParseHeader(data[off:])
		if err == nil {
			each(h)
			off += h.Length
			continue
		}
		rest := data[off:]
		switch {
		case errors.Is(err, mseed3.ErrShort):
			return int64(off), true, nil // the last write did not complete
		case errors.Is(err, mseed3.ErrCRC) && tailIsOneRecord(rest):
			return int64(off), true, nil
		case allZero(rest):
			return int64(off), true, nil // space allocated but not written
		default:
			return 0, false, fmt.Errorf("%w at byte %d: %v", ErrCorrupt, off, err)
		}
	}
	return int64(off), false, nil
}

// tailIsOneRecord reports whether the bytes from here to the end are a single record by its own header,
// which is what a torn final write looks like.
func tailIsOneRecord(b []byte) bool {
	if len(b) < 40 {
		return true
	}
	sid := int(b[33])
	extra := int(binary.LittleEndian.Uint16(b[34:]))
	data := int(binary.LittleEndian.Uint32(b[36:]))
	return 40+sid+extra+data >= len(b)
}

func allZero(b []byte) bool {
	for _, c := range b {
		if c != 0 {
			return false
		}
	}
	return true
}

// ReadStream returns the distinct records of one stream whose start time falls in [from, to), sorted by
// start time. Exact duplicates are removed; conflicts are both returned.
func ReadStream(root, sid string, from, to time.Time) ([]*mseed3.Record, error) {
	var out []*mseed3.Record
	seen := make(map[key]struct{})
	for day := from.UTC().Truncate(24 * time.Hour); day.Before(to); day = day.Add(24 * time.Hour) {
		path, err := Path(root, sid, day)
		if err != nil {
			return nil, err
		}
		data, err := os.ReadFile(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for off := 0; off < len(data); {
			r, n, err := mseed3.Decode(data[off:])
			if err != nil {
				return nil, fmt.Errorf("%s at byte %d: %w", path, off, err)
			}
			off += n
			if r.SID != sid || r.Start.Before(from) || !r.Start.Before(to) {
				continue
			}
			k := key{r.Start.UnixNano(), len(r.Samples) + len(r.Text), r.CRC}
			if _, dup := seen[k]; dup {
				continue
			}
			seen[k] = struct{}{}
			out = append(out, r)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Start.Before(out[j].Start) })
	return out, nil
}

// ReadRange returns the distinct records of one stream that overlap [start, end], sorted by start time. This is
// what FDSN dataselect returns: whole records, not trimmed. Records are read from the day files of the day
// before start (a record can begin before midnight) through the day of end.
func ReadRange(root, sid string, start, end time.Time) ([]*mseed3.Record, error) {
	var out []*mseed3.Record
	seen := make(map[key]struct{})
	first := start.UTC().Truncate(24 * time.Hour).Add(-24 * time.Hour)
	for day := first; !day.After(end); day = day.Add(24 * time.Hour) {
		path, err := Path(root, sid, day)
		if err != nil {
			return nil, err
		}
		data, err := os.ReadFile(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for off := 0; off < len(data); {
			r, n, err := mseed3.Decode(data[off:])
			if err != nil {
				return nil, fmt.Errorf("%s at byte %d: %w", path, off, err)
			}
			off += n
			if r.SID != sid || r.Start.After(end) || r.End().Before(start) {
				continue
			}
			k := key{r.Start.UnixNano(), len(r.Samples) + len(r.Text), r.CRC}
			if _, dup := seen[k]; dup {
				continue
			}
			seen[k] = struct{}{}
			out = append(out, r)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Start.Before(out[j].Start) })
	return out, nil
}
