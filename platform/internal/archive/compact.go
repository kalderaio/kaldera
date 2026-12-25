package archive

import (
	"context"
	"fmt"
	"sort"
	"time"
)

// Deleter is implemented by object stores that can remove objects (compaction needs it).
type Deleter interface {
	Delete(ctx context.Context, key string) error
}

// Lister is implemented by indexes that can list streams with data in a time range.
type Lister interface {
	Streams(ctx context.Context, from, to time.Time) ([]string, error)
}

// Referencer counts the index rows that still point into an object. An object written by a flush that crossed
// midnight holds records of two days; it may be deleted only when no row of either day points into it any more.
type Referencer interface {
	References(ctx context.Context, sid string, around time.Time, object string) (int, error)
}

// ObjectLister is implemented by object stores that can list a prefix (the orphan sweep needs it).
type ObjectLister interface {
	List(ctx context.Context, prefix string) ([]ListedObject, error)
}

// ListedObject is one object under a prefix.
type ListedObject struct {
	Key      string
	Size     int64
	Modified time.Time
}

// CompactStats says what one compaction run did.
type CompactStats struct {
	Streams        int
	Compacted      int // streams whose day was rewritten
	ObjectsBefore  int
	ObjectsDeleted int
	OrphansDeleted int // objects no index row points into: a crash between put and index, or two writers at once
	Records        int
}

// CompactDay rewrites each stream's records of one UTC day into a single object. The new index rows
// replace the old ones (the index keeps the newest row per record), so readers switch to the new object at once;
// only then are the old objects deleted. A crash leaves orphan objects at worst, and a rerun completes the work.
// A stream whose day is already one object is left alone. Run it on closed days only: late records that arrive
// afterwards land in a new small object, which the next run folds in.
func (s *S3) CompactDay(ctx context.Context, day time.Time) (CompactStats, error) {
	var st CompactStats
	lister, ok := s.Idx.(Lister)
	if !ok {
		return st, fmt.Errorf("archive: the index cannot list streams")
	}
	del, ok := s.Objects.(Deleter)
	if !ok {
		return st, fmt.Errorf("archive: the object store cannot delete")
	}
	refs, ok := s.Idx.(Referencer)
	if !ok {
		return st, fmt.Errorf("archive: the index cannot count references")
	}
	from := day.UTC().Truncate(24 * time.Hour)
	to := from.Add(24*time.Hour - time.Nanosecond)
	sids, err := lister.Streams(ctx, from, to)
	if err != nil {
		return st, err
	}
	sort.Strings(sids)
	st.Streams = len(sids)
	for _, sid := range sids {
		entries, err := s.Idx.Starting(ctx, sid, from, to)
		if err != nil {
			return st, err
		}
		objects := map[string]bool{}
		for _, e := range entries {
			objects[e.Object] = true
		}
		st.ObjectsBefore += len(objects)
		if len(objects) <= 1 {
			n, err := s.sweepOrphans(ctx, sid, from, refs, del)
			if err != nil {
				return st, err
			}
			st.OrphansDeleted += n
			continue
		}
		recs, err := s.readEntries(ctx, entries)
		if err != nil {
			return st, fmt.Errorf("archive: compact %s: %w", sid, err)
		}
		var body []byte
		var rows []Entry
		for _, r := range recs {
			rows = append(rows, Entry{SID: r.e.SID, Start: r.e.Start, End: r.e.End, Samples: r.e.Samples, CRC: r.e.CRC,
				Offset: uint64(len(body)), Length: uint32(len(r.raw))})
			body = append(body, r.raw...)
		}
		key, err := s.objectKey(sid, from, body)
		if err != nil {
			return st, err
		}
		key = key[:len(key)-len(".mseed3")] + "-day.mseed3"
		if err := s.Objects.Put(ctx, key, body); err != nil {
			return st, fmt.Errorf("archive: compact put %s: %w", key, err)
		}
		for i := range rows {
			rows[i].Object = key
		}
		if err := s.Idx.Insert(ctx, rows); err != nil {
			return st, fmt.Errorf("archive: compact index %s: %w", sid, err)
		}
		for obj := range objects {
			if obj == key {
				continue
			}
			n, err := refs.References(ctx, sid, from, obj)
			if err != nil {
				return st, err
			}
			if n > 0 {
				continue // still holds another day's records; that day's compaction removes it
			}
			if err := del.Delete(ctx, obj); err != nil {
				return st, fmt.Errorf("archive: compact delete %s: %w", obj, err)
			}
			st.ObjectsDeleted++
		}
		st.Compacted++
		st.Records += len(rows)
		n, err := s.sweepOrphans(ctx, sid, from, refs, del)
		if err != nil {
			return st, err
		}
		st.OrphansDeleted += n
	}
	return st, nil
}

// sweepOrphans deletes the objects in a stream's day directory that no index row points into and that are older
// than OrphanGrace. A store that cannot list is left alone.
func (s *S3) sweepOrphans(ctx context.Context, sid string, day time.Time, refs Referencer, del Deleter) (int, error) {
	lister, ok := s.Objects.(ObjectLister)
	if !ok {
		return 0, nil
	}
	prefix, err := s.dayPrefix(sid, day)
	if err != nil {
		return 0, err
	}
	objs, err := lister.List(ctx, prefix)
	if err != nil {
		return 0, fmt.Errorf("archive: list %s: %w", prefix, err)
	}
	grace := s.OrphanGrace
	if grace <= 0 {
		grace = time.Hour
	}
	cutoff := time.Now().Add(-grace)
	deleted := 0
	for _, o := range objs {
		if o.Modified.After(cutoff) {
			continue
		}
		n, err := refs.References(ctx, sid, day, o.Key)
		if err != nil {
			return deleted, err
		}
		if n > 0 {
			continue
		}
		if err := del.Delete(ctx, o.Key); err != nil {
			return deleted, fmt.Errorf("archive: delete orphan %s: %w", o.Key, err)
		}
		deleted++
	}
	return deleted, nil
}

type rawEntry struct {
	e   Entry
	raw []byte
}

// readEntries fetches the bytes of index entries, one ranged GET per contiguous run, sorted by start then CRC.
func (s *S3) readEntries(ctx context.Context, entries []Entry) ([]rawEntry, error) {
	sorted := append([]Entry(nil), entries...)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].Object != sorted[j].Object {
			return sorted[i].Object < sorted[j].Object
		}
		return sorted[i].Offset < sorted[j].Offset
	})
	var out []rawEntry
	for i := 0; i < len(sorted); {
		j := i + 1
		for j < len(sorted) && sorted[j].Object == sorted[i].Object && sorted[j].Offset == sorted[j-1].Offset+uint64(sorted[j-1].Length) {
			j++
		}
		first, last := sorted[i], sorted[j-1]
		data, err := s.Objects.GetRange(ctx, first.Object, int64(first.Offset), int64(last.Offset+uint64(last.Length)-first.Offset))
		if err != nil {
			return nil, err
		}
		for _, e := range sorted[i:j] {
			off := e.Offset - first.Offset
			out = append(out, rawEntry{e: e, raw: append([]byte(nil), data[off:off+uint64(e.Length)]...)})
		}
		i = j
	}
	sort.SliceStable(out, func(i, j int) bool {
		if !out[i].e.Start.Equal(out[j].e.Start) {
			return out[i].e.Start.Before(out[j].e.Start)
		}
		return out[i].e.CRC < out[j].e.CRC
	})
	return out, nil
}
