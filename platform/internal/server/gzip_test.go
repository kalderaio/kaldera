package server

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func gz(t *testing.T, b []byte) []byte {
	t.Helper()
	var out bytes.Buffer
	w := gzip.NewWriter(&out)
	w.Write(b)
	w.Close()
	return out.Bytes()
}

// echo answers with the body it read, under its own limit, as handlers do.
func echo(limit int64) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
		if err != nil {
			http.Error(w, "too large", http.StatusRequestEntityTooLarge)
			return
		}
		w.Header().Set("X-Encoding", r.Header.Get("Content-Encoding"))
		w.Write(b)
	})
}

func send(h http.Handler, encoding string, body []byte) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, "/v1/batches", bytes.NewReader(body))
	if encoding != "" {
		r.Header.Set("Content-Encoding", encoding)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return rec
}

func TestGzipRequestBodies(t *testing.T) {
	h := Middleware("test", echo(1<<20))
	plain := []byte(`{"station_id":"ST01","observations":[]}`)

	if rec := send(h, "gzip", gz(t, plain)); rec.Code != 200 || rec.Body.String() != string(plain) || rec.Header().Get("X-Encoding") != "" {
		t.Fatalf("gzip body: %d %q", rec.Code, rec.Body.String())
	}
	if rec := send(h, "", plain); rec.Code != 200 || rec.Body.String() != string(plain) {
		t.Fatalf("plain body: %d %q", rec.Code, rec.Body.String())
	}
	if rec := send(h, "gzip", []byte("not gzip")); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid gzip: %d", rec.Code)
	}
	if rec := send(h, "br", plain); rec.Code != http.StatusUnsupportedMediaType || !strings.Contains(rec.Body.String(), "gzip") {
		t.Fatalf("unknown encoding: %d %q", rec.Code, rec.Body.String())
	}
}

func TestGzipBombStopsAtTheHandlersLimit(t *testing.T) {
	bomb := gz(t, bytes.Repeat([]byte{'0'}, 8<<20)) // a few KiB that expand to 8 MiB
	if len(bomb) > 64<<10 {
		t.Fatalf("bomb is %d bytes", len(bomb))
	}
	if rec := send(Middleware("test", echo(1<<20)), "gzip", bomb); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("an 8 MiB expansion passed a 1 MiB limit: %d", rec.Code)
	}
}
