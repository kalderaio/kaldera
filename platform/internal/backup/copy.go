// Package backup copies buckets, ClickHouse and OpenBao to a second object store, and brings them back.
package backup

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/objectstore"
)

type Store interface {
	List(ctx context.Context, prefix string) ([]objectstore.Object, error)
	Open(ctx context.Context, key string) (io.ReadCloser, error)
	Put(ctx context.Context, key string, data []byte, contentType string) error
	PutReader(ctx context.Context, key string, r io.Reader, size int64, contentType string) error
	Delete(ctx context.Context, key string) error
}

var ErrShrunk = errors.New("backup: the source holds less than half of what it held at the last run; nothing was deleted from the copy")

// Copier keeps a copy of Src under Prefix in Dst. An object deleted from Src stays in the copy for Keep.
type Copier struct {
	Src, Dst Store
	Name     string // names the state object
	Prefix   string // where the copy lives in Dst, ending in a slash
	Keep     time.Duration
	// Settle leaves younger objects for a later run, except those ending in Final: the archive joins a day's many
	// small objects into one after two days, and only that one is worth copying.
	Settle time.Duration
	Final  string
	// Immutable reports an object that changed under its key and leaves its copy alone.
	Immutable    bool
	AcceptShrink bool
	// Fresh fails the run, after copying, when the newest object whose key holds the text is older than this.
	Fresh   map[string]time.Duration
	Workers int // default 4
	Now     func() time.Time
}

type CopyStats struct {
	Objects   int   // in the source
	Bytes     int64 // in the source
	Copied    int
	CopiedB   int64
	Waiting   int // younger than Settle
	Vanished  int // deleted from the source during the run
	Missing   int // in the copy, no longer in the source, still kept
	Deleted   int
	Changed   []string // Immutable: objects that differ from their copy
	Unchanged int
}

type state struct {
	At      time.Time            `json:"at"`
	Objects int                  `json:"objects"`
	Bytes   int64                `json:"bytes"`
	Missing map[string]time.Time `json:"missing,omitempty"`
}

const (
	stateDir    = "backup-state/"
	octetStream = "application/octet-stream"
)

func (c *Copier) Run(ctx context.Context) (CopyStats, error) {
	var st CopyStats
	now := time.Now
	if c.Now != nil {
		now = c.Now
	}
	at := now().UTC()
	if !strings.HasSuffix(c.Prefix, "/") || strings.HasPrefix(c.Prefix, stateDir) {
		return st, fmt.Errorf("backup: prefix %q must end in a slash and not be %s", c.Prefix, stateDir)
	}
	prev, err := c.load(ctx)
	if err != nil {
		return st, err
	}
	dst, err := c.Dst.List(ctx, c.Prefix)
	if err != nil {
		return st, fmt.Errorf("backup: list the copy: %w", err)
	}
	src, err := c.Src.List(ctx, "")
	if err != nil {
		return st, fmt.Errorf("backup: list the source: %w", err)
	}
	have := make(map[string]objectstore.Object, len(dst))
	for _, o := range dst {
		have[strings.TrimPrefix(o.Key, c.Prefix)] = o
	}
	var todo []objectstore.Object
	inSrc := make(map[string]bool, len(src))
	for _, o := range src {
		if strings.HasSuffix(o.Key, "/") && o.Size == 0 {
			continue // a directory marker
		}
		inSrc[o.Key] = true
		st.Objects++
		st.Bytes += o.Size
		d, ok := have[o.Key]
		switch {
		case ok && same(o, d):
			st.Unchanged++
		case ok && c.Immutable:
			if o.Size != d.Size || plainMD5(o.ETag) && plainMD5(d.ETag) {
				st.Changed = append(st.Changed, o.Key)
			} else {
				st.Unchanged++ // only the dates differ, as after a restore
			}
		case !ok && c.Settle > 0 && at.Sub(o.Modified) < c.Settle && (c.Final == "" || !strings.HasSuffix(o.Key, c.Final)):
			st.Waiting++
		default:
			todo = append(todo, o)
		}
	}
	if err := c.copyAll(ctx, todo, &st); err != nil {
		return st, err
	}
	if prev.Bytes > 0 && st.Bytes < prev.Bytes/2 && !c.AcceptShrink {
		return st, ErrShrunk // the state is left as it was, so every run says so until somebody looks
	}
	missing := map[string]time.Time{}
	for key := range have {
		if inSrc[key] {
			continue
		}
		since, ok := prev.Missing[key]
		if !ok {
			since = at
		}
		if at.Sub(since) >= c.Keep {
			if err := c.Dst.Delete(ctx, c.Prefix+key); err != nil {
				return st, fmt.Errorf("backup: delete %s: %w", key, err)
			}
			st.Deleted++
			continue
		}
		missing[key] = since
	}
	st.Missing = len(missing)
	if err := c.save(ctx, state{At: at, Objects: st.Objects, Bytes: st.Bytes, Missing: missing}); err != nil {
		return st, err
	}
	if n := len(st.Changed); n > 0 {
		return st, fmt.Errorf("backup: %d objects differ from their copy though they should never change, the first %s; the copies were left alone", n, st.Changed[0])
	}
	return st, stale(src, c.Fresh, at)
}

func stale(src []objectstore.Object, fresh map[string]time.Duration, now time.Time) error {
	var errs []error
	for part, max := range fresh {
		var newest time.Time
		for _, o := range src {
			if strings.Contains(o.Key, part) && o.Modified.After(newest) {
				newest = o.Modified
			}
		}
		switch {
		case newest.IsZero():
			errs = append(errs, fmt.Errorf("backup: the source has no object with %s in its key", part))
		case now.Sub(newest) > max:
			errs = append(errs, fmt.Errorf("backup: the source's newest object with %s in its key is from %s, more than %s ago", part, newest.UTC().Format(time.RFC3339), max))
		}
	}
	return errors.Join(errs...)
}

func same(o, d objectstore.Object) bool {
	if o.Size != d.Size {
		return false
	}
	if plainMD5(o.ETag) && plainMD5(d.ETag) {
		return o.ETag == d.ETag
	}
	return !o.Modified.After(d.Modified)
}

// A multipart upload's ETag depends on its parts, not only on the content.
func plainMD5(etag string) bool { return len(etag) == 32 && !strings.Contains(etag, "-") }

func (c *Copier) copyAll(ctx context.Context, todo []objectstore.Object, st *CopyStats) error {
	workers := c.Workers
	if workers <= 0 {
		workers = 4
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	jobs := make(chan objectstore.Object)
	var wg sync.WaitGroup
	var mu sync.Mutex
	var first error
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for o := range jobs {
				err := copyOne(ctx, c.Src, o.Key, c.Dst, c.Prefix+o.Key, o.Size)
				mu.Lock()
				switch {
				case err == nil:
					st.Copied++
					st.CopiedB += o.Size
				case errors.Is(err, objectstore.ErrNotFound):
					st.Vanished++
				case first == nil:
					first = fmt.Errorf("backup: copy %s: %w", o.Key, err)
					cancel()
				}
				mu.Unlock()
			}
		}()
	}
feed:
	for _, o := range todo {
		select {
		case jobs <- o:
		case <-ctx.Done():
			break feed
		}
	}
	close(jobs)
	wg.Wait()
	if first != nil {
		return first
	}
	return ctx.Err()
}

func copyOne(ctx context.Context, src Store, from string, dst Store, to string, size int64) error {
	r, err := src.Open(ctx, from)
	if err != nil {
		return err
	}
	defer r.Close()
	return dst.PutReader(ctx, to, r, size, octetStream)
}

func (c *Copier) stateKey() string { return stateDir + c.Name + ".json" }

func (c *Copier) load(ctx context.Context) (state, error) {
	var s state
	r, err := c.Dst.Open(ctx, c.stateKey())
	if errors.Is(err, objectstore.ErrNotFound) {
		return s, nil
	}
	if err != nil {
		return s, fmt.Errorf("backup: read the state: %w", err)
	}
	defer r.Close()
	if err := json.NewDecoder(r).Decode(&s); err != nil {
		return s, fmt.Errorf("backup: read the state: %w", err)
	}
	return s, nil
}

func (c *Copier) save(ctx context.Context, s state) error {
	b, err := json.Marshal(s)
	if err != nil {
		return err
	}
	if err := c.Dst.Put(ctx, c.stateKey(), b, "application/json"); err != nil {
		return fmt.Errorf("backup: write the state: %w", err)
	}
	return nil
}

func (c *Copier) Restore(ctx context.Context) (CopyStats, error) {
	var st CopyStats
	src, err := c.Src.List(ctx, "")
	if err != nil {
		return st, fmt.Errorf("backup: list the source: %w", err)
	}
	have := make(map[string]bool, len(src))
	for _, o := range src {
		have[o.Key] = true
	}
	dst, err := c.Dst.List(ctx, c.Prefix)
	if err != nil {
		return st, fmt.Errorf("backup: list the copy: %w", err)
	}
	if len(dst) == 0 {
		return st, fmt.Errorf("backup: no copy under %s", c.Prefix)
	}
	var todo []objectstore.Object
	for _, o := range dst {
		o.Key = strings.TrimPrefix(o.Key, c.Prefix)
		st.Objects++
		st.Bytes += o.Size
		if have[o.Key] {
			st.Unchanged++
			continue
		}
		todo = append(todo, o)
	}
	back := &Copier{Src: under{c.Dst, c.Prefix}, Dst: c.Src, Workers: c.Workers}
	return st, back.copyAll(ctx, todo, &st)
}

type under struct {
	Store
	prefix string
}

func (u under) Open(ctx context.Context, key string) (io.ReadCloser, error) {
	return u.Store.Open(ctx, u.prefix+key)
}

type VerifyStats struct {
	Objects int // in the source
	Absent  int // not in the copy
	Oldest  time.Time
	Read    int // compared byte for byte
	Differ  []string
}

func (c *Copier) Verify(ctx context.Context, sample int) (VerifyStats, error) {
	var st VerifyStats
	src, err := c.Src.List(ctx, "")
	if err != nil {
		return st, err
	}
	dst, err := c.Dst.List(ctx, c.Prefix)
	if err != nil {
		return st, err
	}
	have := make(map[string]bool, len(dst))
	for _, o := range dst {
		have[strings.TrimPrefix(o.Key, c.Prefix)] = true
	}
	var both []string
	for _, o := range src {
		st.Objects++
		if have[o.Key] {
			both = append(both, o.Key)
			continue
		}
		st.Absent++
		if st.Oldest.IsZero() || o.Modified.Before(st.Oldest) {
			st.Oldest = o.Modified
		}
	}
	rand.Shuffle(len(both), func(i, j int) { both[i], both[j] = both[j], both[i] })
	for _, key := range both[:min(sample, len(both))] {
		a, err := digest(ctx, c.Src, key)
		if errors.Is(err, objectstore.ErrNotFound) {
			continue // deleted since the listing
		}
		if err != nil {
			return st, fmt.Errorf("backup: read %s: %w", key, err)
		}
		b, err := digest(ctx, c.Dst, c.Prefix+key)
		if err != nil {
			return st, fmt.Errorf("backup: read the copy of %s: %w", key, err)
		}
		st.Read++
		if a != b {
			st.Differ = append(st.Differ, key)
		}
	}
	sort.Strings(st.Differ)
	return st, nil
}

func digest(ctx context.Context, s Store, key string) ([32]byte, error) {
	var out [32]byte
	r, err := s.Open(ctx, key)
	if err != nil {
		return out, err
	}
	defer r.Close()
	h := sha256.New()
	if _, err := io.Copy(h, r); err != nil {
		return out, err
	}
	return [32]byte(h.Sum(nil)), nil
}
