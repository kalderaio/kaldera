package backup

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/md5"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/objectstore"
)

type mem struct {
	mu   sync.Mutex
	objs map[string][]byte
	mod  map[string]time.Time
	now  *time.Time
	fail string // a key whose write fails
}

func newMem(now *time.Time) *mem {
	return &mem{objs: map[string][]byte{}, mod: map[string]time.Time{}, now: now}
}

func (m *mem) List(_ context.Context, prefix string) ([]objectstore.Object, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []objectstore.Object
	for k, b := range m.objs {
		if strings.HasPrefix(k, prefix) {
			sum := md5.Sum(b)
			out = append(out, objectstore.Object{Key: k, Size: int64(len(b)), Modified: m.mod[k], ETag: hex.EncodeToString(sum[:])})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out, nil
}

func (m *mem) Open(_ context.Context, key string) (io.ReadCloser, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.objs[key]
	if !ok {
		return nil, objectstore.ErrNotFound
	}
	return io.NopCloser(bytes.NewReader(b)), nil
}

func (m *mem) Put(_ context.Context, key string, b []byte, _ string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if key == m.fail {
		return errors.New("no space")
	}
	m.objs[key], m.mod[key] = append([]byte(nil), b...), *m.now
	return nil
}

func (m *mem) PutReader(ctx context.Context, key string, r io.Reader, _ int64, ct string) error {
	b, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	return m.Put(ctx, key, b, ct)
}

func (m *mem) Delete(_ context.Context, key string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.objs, key)
	return nil
}

func (m *mem) put(t *testing.T, key, body string) {
	t.Helper()
	if err := m.Put(context.Background(), key, []byte(body), ""); err != nil {
		t.Fatal(err)
	}
}

func setup() (*Copier, *mem, *mem, *time.Time) {
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	src, dst := newMem(&now), newMem(&now)
	return &Copier{Src: src, Dst: dst, Name: "b", Prefix: "b/", Keep: 30 * 24 * time.Hour, Now: func() time.Time { return now }}, src, dst, &now
}

func TestCopyKeepsDeletedObjectsForAWhile(t *testing.T) {
	ctx := context.Background()
	c, src, dst, now := setup()
	src.put(t, "a", "one")
	src.put(t, "d/b", "two!")
	st, err := c.Run(ctx)
	if err != nil || st.Copied != 2 || string(dst.objs["b/d/b"]) != "two!" {
		t.Fatalf("first run %+v %v", st, err)
	}
	if st, err = c.Run(ctx); err != nil || st.Copied != 0 || st.Unchanged != 2 {
		t.Fatalf("second run copies nothing: %+v %v", st, err)
	}
	src.put(t, "a", "ONE") // same size, other content
	if st, err = c.Run(ctx); err != nil || st.Copied != 1 || string(dst.objs["b/a"]) != "ONE" {
		t.Fatalf("a changed object is copied again: %+v %v", st, err)
	}

	delete(src.objs, "a")
	*now = now.Add(24 * time.Hour)
	if st, err = c.Run(ctx); err != nil || st.Missing != 1 || st.Deleted != 0 {
		t.Fatalf("deleted yesterday: %+v %v", st, err)
	}
	*now = now.Add(29 * 24 * time.Hour)
	if st, _ = c.Run(ctx); st.Deleted != 0 {
		t.Fatalf("deleted a day early: %+v", st)
	}
	src.put(t, "a", "ONE")
	c.Run(ctx)
	delete(src.objs, "a")
	*now = now.Add(24 * time.Hour)
	if st, _ = c.Run(ctx); st.Deleted != 0 || st.Missing != 1 {
		t.Fatalf("the wait did not start over: %+v", st)
	}
	*now = now.Add(30 * 24 * time.Hour)
	if st, err = c.Run(ctx); err != nil || st.Deleted != 1 || dst.objs["b/a"] != nil || dst.objs["b/d/b"] == nil {
		t.Fatalf("after 30 days: %+v %v", st, err)
	}
}

func TestCopyDeletesNothingWhenTheSourceIsLost(t *testing.T) {
	ctx := context.Background()
	c, src, dst, now := setup()
	src.put(t, "a", "0123456789")
	src.put(t, "b", "0123456789")
	if _, err := c.Run(ctx); err != nil {
		t.Fatal(err)
	}
	clear(src.objs)
	for range 3 { // however long nobody looks
		*now = now.Add(40 * 24 * time.Hour)
		if st, err := c.Run(ctx); !errors.Is(err, ErrShrunk) || st.Deleted != 0 || len(dst.objs) != 3 {
			t.Fatalf("an empty source: %+v %v", st, err)
		}
	}
	st, err := c.Restore(ctx)
	if err != nil || st.Copied != 2 || string(src.objs["a"]) != "0123456789" {
		t.Fatalf("restore: %+v %v", st, err)
	}
	if st, err = c.Run(ctx); err != nil || st.Copied != 0 || st.Missing != 0 {
		t.Fatalf("after the restore: %+v %v", st, err)
	}
	clear(src.objs)
	c.AcceptShrink = true
	if st, err = c.Run(ctx); err != nil || st.Missing != 2 || st.Deleted != 0 {
		t.Fatalf("accepted: the wait begins: %+v %v", st, err)
	}
}

func TestCopyOfImmutableObjects(t *testing.T) {
	ctx := context.Background()
	c, src, dst, now := setup()
	c.Immutable, c.Settle, c.Final = true, 96*time.Hour, "-day.mseed3"
	src.put(t, "x/small.mseed3", "aaa")
	src.put(t, "x/k-day.mseed3", "bbb")
	st, err := c.Run(ctx)
	if err != nil || st.Copied != 1 || st.Waiting != 1 || dst.objs["b/x/k-day.mseed3"] == nil {
		t.Fatalf("only the finished day is copied at once: %+v %v", st, err)
	}
	*now = now.Add(96 * time.Hour)
	if st, err = c.Run(ctx); err != nil || st.Copied != 1 {
		t.Fatalf("a small one that stays is copied later: %+v %v", st, err)
	}
	src.put(t, "x/k-day.mseed3", "bad")
	src.put(t, "x/new-day.mseed3", "ccc")
	if st, err = c.Run(ctx); err == nil || len(st.Changed) != 1 || string(dst.objs["b/x/k-day.mseed3"]) != "bbb" || dst.objs["b/x/new-day.mseed3"] == nil {
		t.Fatalf("a changed object is reported, its copy kept, the rest copied: %+v %v", st, err)
	}
	if v, err := c.Verify(ctx, 10); err != nil || len(v.Differ) != 1 || v.Read != 3 {
		t.Fatalf("verify: %+v %v", v, err)
	}
}

func TestFailedCopyDeletesNothing(t *testing.T) {
	c, src, dst, _ := setup()
	c.Keep = 0
	src.put(t, "a", "one")
	dst.put(t, "b/old", "x")
	dst.fail = "b/a"
	if st, err := c.Run(context.Background()); err == nil || st.Deleted != 0 || dst.objs["b/old"] == nil {
		t.Fatalf("%+v %v", st, err)
	}
}

func TestExpiredChains(t *testing.T) {
	day := func(d int) time.Time { return time.Date(2026, 12, d, 0, 0, 0, 0, time.UTC) }
	set := func(at, full int, ok bool) Set {
		return Set{Name: day(at).Format("02"), At: day(at), Full: day(full), Complete: ok}
	}
	sets := []Set{set(1, 1, true), set(2, 1, true), set(5, 5, false), set(8, 8, true), set(9, 8, true), set(15, 15, true), set(19, 15, false)}
	names := func(xs []Set) string {
		var out []string
		for _, x := range xs {
			out = append(out, x.Name)
		}
		return strings.Join(out, " ")
	}
	if got := names(expired(sets, day(20), 10*24*time.Hour)); got != "01 02 05" {
		t.Fatalf("expired %q", got)
	}
	if got := names(expired(sets[:2], day(31), 24*time.Hour)); got != "" {
		t.Fatalf("the last full backup went: %q", got)
	}
}

func snapshot(t *testing.T, sums bool) []byte {
	var buf bytes.Buffer
	z := gzip.NewWriter(&buf)
	w := tar.NewWriter(z)
	names := []string{"meta.json", "state.bin"}
	if sums {
		names = append(names, "SHA256SUMS")
	}
	for _, n := range names {
		if err := w.WriteHeader(&tar.Header{Name: n, Mode: 0o600, Size: 3}); err != nil {
			t.Fatal(err)
		}
		w.Write([]byte("abc"))
	}
	w.Close()
	z.Close()
	return buf.Bytes()
}

func TestOpenBao(t *testing.T) {
	now := time.Date(2026, 12, 1, 1, 0, 0, 0, time.UTC)
	body := snapshot(t, true)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/auth/kubernetes/login":
			w.Write([]byte(`{"auth":{"client_token":"tok"}}`))
		case r.URL.Path == "/v1/sys/storage/raft/snapshot" && r.Header.Get("X-Vault-Token") == "tok":
			w.Write(body)
		default:
			http.Error(w, "denied", http.StatusForbidden)
		}
	}))
	defer srv.Close()
	st := newMem(&now)
	b := &OpenBao{URL: srv.URL, Role: "backup", JWT: "j", HTTP: srv.Client(), Store: st, Prefix: "openbao/", Keep: 30 * 24 * time.Hour, Now: func() time.Time { return now }}
	key, _, _, err := b.Run(context.Background())
	if err != nil || key != "openbao/20261201T010000Z.snap" {
		t.Fatal(key, err)
	}
	now = now.Add(31 * 24 * time.Hour)
	for _, bad := range [][]byte{body[:len(body)/2], snapshot(t, false), []byte("<html>")} {
		good := body
		body = bad
		if _, _, _, err := b.Run(context.Background()); err == nil || len(st.objs) != 1 {
			t.Fatalf("stored a broken snapshot, or deleted the old one: %v", err)
		}
		body = good
	}
	if _, _, n, err := b.Run(context.Background()); err != nil || n != 1 || len(st.objs) != 1 {
		t.Fatalf("the old snapshot goes once a new one is stored: %d %v", n, err)
	}
	b.Token = "wrong"
	if _, _, _, err := b.Run(context.Background()); err == nil || !strings.Contains(err.Error(), "403") {
		t.Fatal(err)
	}
}

func TestCopyFailsWhenTheSourceIsStale(t *testing.T) {
	now := time.Date(2026, 12, 5, 1, 0, 0, 0, time.UTC)
	ctx := context.Background()
	src, dst := newMem(&now), newMem(&now)
	_ = src.Put(ctx, "pg/base/1/data.tar.gz", []byte("base"), "")
	_ = src.Put(ctx, "pg/wals/1.gz", []byte("one"), "")
	c := &Copier{Src: src, Dst: dst, Name: "pg", Prefix: "pg/", Keep: time.Hour, Now: func() time.Time { return now },
		Fresh: map[string]time.Duration{"/base/": 30 * time.Hour, "/wals/": 2 * time.Hour}}
	if _, err := c.Run(ctx); err != nil {
		t.Fatal(err)
	}
	now = now.Add(3 * time.Hour)
	if _, err := c.Run(ctx); err == nil || !strings.Contains(err.Error(), "/wals/") || strings.Contains(err.Error(), "/base/") {
		t.Fatalf("stale WAL: %v", err)
	}
	now = now.Add(30 * time.Hour)
	_ = src.Put(ctx, "pg/wals/2.gz", []byte("two"), "")
	st, err := c.Run(ctx)
	if err == nil || !strings.Contains(err.Error(), "/base/") || strings.Contains(err.Error(), "/wals/") {
		t.Fatalf("stale base backup: %v", err)
	}
	if st.Copied != 1 {
		t.Fatalf("the new WAL was not copied: %+v", st)
	}
}
