package archive

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sort"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

// ObjectStore is the part of S3 the archive uses.
type ObjectStore interface {
	Put(ctx context.Context, key string, data []byte) error
	GetRange(ctx context.Context, key string, offset, length int64) ([]byte, error)
}

// Entry is one index row.
type Entry struct {
	SID     string
	Start   time.Time
	End     time.Time
	Samples uint32
	CRC     uint32
	Object  string
	Offset  uint64
	Length  uint32
	Stored  time.Time // when the row was written, the newest of a record winning; zero for now
}

// Identity is what makes two records the same record.
type Identity struct {
	SID     string
	StartNS int64
	Samples uint32
	CRC     uint32
}

func (e Entry) identity() Identity {
	return Identity{e.SID, e.Start.UnixNano(), e.Samples, e.CRC}
}

// Index finds records by stream and time.
type Index interface {
	// Overlapping returns entries of sid whose records overlap [start, end]; duplicates already collapsed.
	Overlapping(ctx context.Context, sid string, start, end time.Time) ([]Entry, error)
	// Starting returns entries of sid that start in [from, to], used to detect duplicates and conflicts.
	Starting(ctx context.Context, sid string, from, to time.Time) ([]Entry, error)
	Insert(ctx context.Context, entries []Entry) error
}

// S3 is the object store backend.
//
// Write path, per Add: decode and group records by stream; ask the index which identities exist already (they are
// skipped as duplicates; a matching start and count with another CRC is a conflict, kept); write the new records of
// each stream as one immutable object whose key is derived from its content; then insert their index rows. A crash
// before the index insert leaves an orphan object; the replayed batch rewrites it under the same key when its
// boundaries match, and compaction deletes it otherwise.
//
// Several archivers may write at once (one per Kafka partition set, and two during a rebalance or a rolling update).
// Records are keyed by stream, so a stream normally has one writer; when two overlap, both may store the same record
// in different objects, and the index keeps one row per record identity, so readers see it once. Nightly compaction
// rewrites the day and deletes the objects no row points into any more.
type S3 struct {
	Objects ObjectStore
	Idx     Index
	Prefix  string // key prefix inside the bucket, e.g. "waveforms/"
	// OrphanGrace is how old an unreferenced object must be before compaction deletes it (default one hour), so an
	// object a writer has just put, and is about to index, is never taken.
	OrphanGrace time.Duration

	mu    sync.Mutex
	stats Stats
}

// Add stores records durably (object written, index row inserted) before returning nil.
func (s *S3) Add(ctx context.Context, records [][]byte) error {
	type rec struct {
		raw []byte
		h   mseed3.Header
	}
	bySID := map[string][]rec{}
	for _, raw := range records {
		h, err := mseed3.ParseHeader(raw)
		if err != nil {
			return fmt.Errorf("archive: %w", err)
		}
		if h.Length != len(raw) {
			return fmt.Errorf("archive: record is %d bytes, header says %d", len(raw), h.Length)
		}
		bySID[h.SID] = append(bySID[h.SID], rec{raw, h})
	}
	sids := make([]string, 0, len(bySID))
	for sid := range bySID {
		sids = append(sids, sid)
	}
	sort.Strings(sids)

	var entries []Entry
	var added, dups, conflicts, objects int64
	for _, sid := range sids {
		rs := bySID[sid]
		sort.SliceStable(rs, func(i, j int) bool { return rs[i].h.Start.Before(rs[j].h.Start) })
		existing, err := s.Idx.Starting(ctx, sid, rs[0].h.Start, rs[len(rs)-1].h.Start)
		if err != nil {
			return fmt.Errorf("archive: index lookup: %w", err)
		}
		have := map[Identity]bool{}
		slots := map[[2]int64]bool{}
		for _, e := range existing {
			have[e.identity()] = true
			slots[[2]int64{e.Start.UnixNano(), int64(e.Samples)}] = true
		}
		var body []byte
		var pending []Entry
		for _, r := range rs {
			n := uint32(r.h.SampleCount)
			id := Identity{sid, r.h.Start.UnixNano(), n, r.h.CRC}
			if have[id] {
				dups++
				continue
			}
			slot := [2]int64{id.StartNS, int64(n)}
			if slots[slot] {
				conflicts++
			}
			have[id], slots[slot] = true, true
			pending = append(pending, entryOf(r.h, len(body)))
			body = append(body, r.raw...)
		}
		if len(pending) == 0 {
			continue
		}
		key, err := s.objectKey(sid, pending[0].Start, body)
		if err != nil {
			return err
		}
		if err := s.Objects.Put(ctx, key, body); err != nil {
			return fmt.Errorf("archive: put %s: %w", key, err)
		}
		for i := range pending {
			pending[i].Object = key
		}
		entries = append(entries, pending...)
		added += int64(len(pending))
		objects++
	}
	if len(entries) > 0 {
		if err := s.Idx.Insert(ctx, entries); err != nil {
			return fmt.Errorf("archive: index insert: %w", err)
		}
	}
	s.mu.Lock()
	s.stats.Added += added
	s.stats.Duplicates += dups
	s.stats.Conflicts += conflicts
	s.stats.Objects += objects
	s.mu.Unlock()
	return nil
}

func entryOf(h mseed3.Header, offset int) Entry {
	end := h.Start
	if h.SampleRate > 0 && h.SampleCount > 1 && h.Encoding != mseed3.EncodingText {
		end = h.Start.Add(mseed3.SampleOffset(h.SampleCount-1, h.SampleRate))
	}
	return Entry{SID: h.SID, Start: h.Start, End: end, Samples: uint32(h.SampleCount), CRC: h.CRC,
		Offset: uint64(offset), Length: uint32(h.Length)}
}

// objectKey places an object in the SDS layout, named by its first record's start and a hash of its content,
// so the same batch replayed after a crash writes the same key.
func (s *S3) objectKey(sid string, first time.Time, body []byte) (string, error) {
	dir, err := s.dayPrefix(sid, first)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(body)
	return fmt.Sprintf("%s%s-%s.mseed3", dir, first.UTC().Format("20060102T150405.000000000Z"), hex.EncodeToString(sum[:8])), nil
}

// dayPrefix is the SDS directory of one stream and UTC day; every object whose first record starts that day is in it.
func (s *S3) dayPrefix(sid string, day time.Time) (string, error) {
	n, err := mseed3.ParseSID(sid)
	if err != nil {
		return "", err
	}
	t := day.UTC()
	return fmt.Sprintf("%s%04d/%s/%s/%s.D/%s.%s.%s.%s.D.%04d.%03d/", s.Prefix, t.Year(), n.Network, n.Station,
		n.Channel, n.Network, n.Station, n.Location, n.Channel, t.Year(), t.YearDay()), nil
}

// ReadRange looks the records up in the index and fetches their bytes.
func (s *S3) ReadRange(ctx context.Context, sid string, start, end time.Time) ([]*mseed3.Record, error) {
	entries, err := s.Idx.Overlapping(ctx, sid, start, end)
	if err != nil {
		return nil, err
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].Object != entries[j].Object {
			return entries[i].Object < entries[j].Object
		}
		return entries[i].Offset < entries[j].Offset
	})
	// Fetch contiguous runs of each object in one ranged GET.
	var out []*mseed3.Record
	seen := map[Identity]bool{}
	for i := 0; i < len(entries); {
		j := i + 1
		for j < len(entries) && entries[j].Object == entries[i].Object &&
			entries[j].Offset == entries[j-1].Offset+uint64(entries[j-1].Length) {
			j++
		}
		first, last := entries[i], entries[j-1]
		data, err := s.Objects.GetRange(ctx, first.Object, int64(first.Offset), int64(last.Offset+uint64(last.Length)-first.Offset))
		if err != nil {
			return nil, fmt.Errorf("archive: get %s: %w", first.Object, err)
		}
		for _, e := range entries[i:j] {
			off := e.Offset - first.Offset
			if int(off)+int(e.Length) > len(data) {
				return nil, fmt.Errorf("archive: %s is shorter than its index says", e.Object)
			}
			r, _, err := mseed3.Decode(data[off : off+uint64(e.Length)])
			if err != nil {
				return nil, fmt.Errorf("archive: %s at %d: %w", e.Object, e.Offset, err)
			}
			id := Identity{r.SID, r.Start.UnixNano(), e.Samples, r.CRC}
			if seen[id] {
				continue
			}
			seen[id] = true
			out = append(out, r)
		}
		i = j
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Start.Before(out[j].Start) })
	return out, nil
}

func (s *S3) Stats() Stats {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stats
}

// Close does nothing: every Add is durable when it returns.
func (s *S3) Close() error { return nil }
