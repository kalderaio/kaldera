package segments

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestTieredMoveCold(t *testing.T) {
	ctx := context.Background()
	st := &Tiered{Hot: DirStore{Dir: t.TempDir()}, Cold: DirStore{Dir: t.TempDir()}}
	body := []byte("clip bytes")
	if err := st.Put(ctx, "segments/a", bytes.NewReader(body), int64(len(body)), "video/mp4"); err != nil {
		t.Fatal(err)
	}
	if err := MoveCold(ctx, st, "segments/a"); err != nil {
		t.Fatal(err)
	}
	if ok, _ := st.Hot.Has(ctx, "segments/a"); ok {
		t.Fatal("hot copy kept")
	}
	rc, err := st.Open(ctx, "segments/a")
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(rc)
	rc.Close()
	if string(got) != string(body) {
		t.Fatalf("got %q", got)
	}
	if err := MoveCold(ctx, st, "segments/a"); err != nil {
		t.Fatalf("second move: %v", err)
	}
	if err := st.Delete(ctx, "segments/a"); err != nil {
		t.Fatal(err)
	}
	if ok, _ := st.Has(ctx, "segments/a"); ok {
		t.Fatal("not deleted")
	}
	if err := MoveCold(ctx, DirStore{Dir: t.TempDir()}, "x"); !errors.Is(err, ErrNoColdTier) {
		t.Fatalf("err %v", err)
	}
}

func TestSeekerServesRanges(t *testing.T) {
	ctx := context.Background()
	st := &Tiered{Hot: DirStore{Dir: t.TempDir()}, Cold: DirStore{Dir: t.TempDir()}}
	body := []byte(strings.Repeat("0123456789", 100))
	_ = st.Cold.Put(ctx, "k", bytes.NewReader(body), int64(len(body)), "")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s, err := NewSeeker(r.Context(), st, "k")
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		defer s.Close()
		http.ServeContent(w, r, "", time.Time{}, s)
	}))
	defer srv.Close()
	req, _ := http.NewRequest(http.MethodGet, srv.URL, nil)
	req.Header.Set("Range", "bytes=995-")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusPartialContent || string(got) != "56789" {
		t.Fatalf("%d %q", resp.StatusCode, got)
	}
	resp, err = http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	got, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !bytes.Equal(got, body) || resp.Header.Get("Accept-Ranges") != "bytes" {
		t.Fatalf("%d %d bytes", resp.StatusCode, len(got))
	}
}
