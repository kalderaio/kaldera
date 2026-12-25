package archive

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

type ReindexOptions struct {
	From, To time.Time // UTC days, both included; zero for no limit
	Check    bool      // read and count only
	Workers  int       // default 4
	Progress func(ReindexStats)
}

type ReindexStats struct {
	Listed  int // objects chosen
	Objects int // objects read
	Records int
	Damaged []string // objects with bytes that are not a record
}

// Reindex rebuilds the index from the objects. Rows carry their object's modification time, so they never replace what
// a live writer or compaction wrote later.
func (s *S3) Reindex(ctx context.Context, o ReindexOptions) (ReindexStats, error) {
	var st ReindexStats
	lister, ok := s.Objects.(ObjectLister)
	if !ok {
		return st, fmt.Errorf("archive: the object store cannot list")
	}
	all, err := lister.List(ctx, s.Prefix)
	if err != nil {
		return st, fmt.Errorf("archive: list %s: %w", s.Prefix, err)
	}
	var objs []ListedObject
	for _, x := range all {
		day, ok := objectDay(x.Key)
		if !ok || !o.From.IsZero() && day.Before(o.From) || !o.To.IsZero() && day.After(o.To) {
			continue
		}
		objs = append(objs, x)
	}
	st.Listed = len(objs)
	workers := o.Workers
	if workers <= 0 {
		workers = 4
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	jobs := make(chan ListedObject)
	var wg sync.WaitGroup
	var mu sync.Mutex
	var first error
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var rows []Entry
			var read int
			var damaged []string
			flush := func() {
				var err error
				if len(rows) > 0 && !o.Check && ctx.Err() == nil {
					err = s.Idx.Insert(ctx, rows)
				}
				mu.Lock()
				defer mu.Unlock()
				if err != nil {
					if first == nil {
						first = fmt.Errorf("archive: index insert: %w", err)
						cancel()
					}
					return
				}
				st.Objects += read
				st.Records += len(rows)
				st.Damaged = append(st.Damaged, damaged...)
				if o.Progress != nil && read > 0 {
					o.Progress(st)
				}
				rows, read, damaged = rows[:0], 0, nil
			}
			for x := range jobs {
				es, whole, err := s.scan(ctx, x)
				if err != nil {
					if isNotFound(err) {
						continue // compacted away since the listing; the joined object holds its records
					}
					mu.Lock()
					if first == nil {
						first = err
						cancel()
					}
					mu.Unlock()
					continue
				}
				read++
				if !whole {
					damaged = append(damaged, x.Key)
				}
				if rows = append(rows, es...); len(rows) >= 50000 {
					flush()
				}
			}
			flush()
		}()
	}
feed:
	for _, x := range objs {
		select {
		case jobs <- x:
		case <-ctx.Done():
			break feed
		}
	}
	close(jobs)
	wg.Wait()
	if first != nil {
		return st, first
	}
	return st, ctx.Err()
}

func (s *S3) scan(ctx context.Context, x ListedObject) (rows []Entry, whole bool, err error) {
	if x.Size == 0 {
		return nil, true, nil
	}
	data, err := s.Objects.GetRange(ctx, x.Key, 0, x.Size)
	if err != nil {
		return nil, false, fmt.Errorf("archive: get %s: %w", x.Key, err)
	}
	for off := 0; off < len(data); {
		r, n, err := mseed3.Decode(data[off:])
		if err != nil || n <= 0 {
			return rows, false, nil
		}
		h, err := mseed3.ParseHeader(data[off : off+n])
		if err != nil || h.SID != r.SID {
			return rows, false, nil
		}
		e := entryOf(h, off)
		e.Object, e.Stored = x.Key, x.Modified
		rows = append(rows, e)
		off += n
	}
	return rows, true, nil
}

// objectDay parses …/<NET>.<STA>.<LOC>.<CHA>.D.<year>.<day of year>/<name>.mseed3.
func objectDay(key string) (time.Time, bool) {
	if !strings.HasSuffix(key, ".mseed3") {
		return time.Time{}, false
	}
	parts := strings.Split(key, "/")
	if len(parts) < 2 {
		return time.Time{}, false
	}
	dir := parts[len(parts)-2]
	if len(dir) < 8 {
		return time.Time{}, false
	}
	t, err := time.Parse("2006.002", dir[len(dir)-8:])
	return t, err == nil
}
