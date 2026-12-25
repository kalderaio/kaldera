package gas

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestHTTPSourcesSeismicityQuery(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.URL.Path != "/v1/seismicity" || r.Header.Get("Authorization") != "Bearer svc-token" || q.Get("volcano") != "volcano1" {
			http.Error(w, `{"error":"unexpected request"}`, http.StatusBadRequest)
			return
		}
		if b := q.Get("bin"); b != "day" && b != "hour" {
			http.Error(w, `{"error":"bin must be day or hour"}`, http.StatusBadRequest)
			return
		}
		_, _ = w.Write([]byte(`{"bins":["2026-11-20T00:00:00+07:00"],"types":["VTA"],"counts":{"VTA":[3]}}`))
	}))
	defer srv.Close()
	tok := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(tok, []byte("svc-token\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	h := &HTTPSources{Events: srv.URL, TokenFile: tok}
	to := time.Date(2026, 11, 21, 0, 0, 0, 0, time.UTC)
	sz, err := h.Seismicity(context.Background(), "volcano1", to.Add(-48*time.Hour), to)
	if err != nil {
		t.Fatal(err)
	}
	if len(sz.Bins) != 1 || sz.Counts["VTA"][0] != 3 {
		t.Fatalf("seismicity %+v", sz)
	}
}

func TestDaylight(t *testing.T) {
	day := time.Date(2026, 11, 20, 3, 0, 0, 0, time.UTC)
	night := time.Date(2026, 11, 20, 17, 0, 0, 0, time.UTC)
	if !daylight(100.4, day) || daylight(100.4, night) || !daylight(-75, night) {
		t.Fatal("daylight by local solar time")
	}
}

func TestHTTPSourcesNoContentIsNoData(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	defer srv.Close()
	tok := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(tok, []byte("svc-token"), 0o600); err != nil {
		t.Fatal(err)
	}
	h := &HTTPSources{FDSNWS: srv.URL, TokenFile: tok}
	pts, err := h.Series(context.Background(), "FDSN:XX_ST01_RS_U_X_Z", time.Now().Add(-time.Hour), time.Now(), 10)
	if err != nil || len(pts) != 0 {
		t.Fatalf("204 is an empty series: %v %v", pts, err)
	}
}

func TestHTTPSourcesTiltNamesTheVolcano(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("volcano") != "othervolcano" {
			http.Error(w, `{"error":"no network for volcano"}`, http.StatusNotFound)
			return
		}
		if r.URL.Path == "/v1/tilt/stations" {
			_, _ = w.Write([]byte(`{"stations":[{"station":"STK1"}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"station":"STK1","t":[],"radial":[]}`))
	}))
	defer srv.Close()
	tok := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(tok, []byte("svc-token"), 0o600); err != nil {
		t.Fatal(err)
	}
	h := &HTTPSources{Deformation: srv.URL, TokenFile: tok}
	st, err := h.TiltStations(context.Background(), "othervolcano")
	if err != nil || len(st) != 1 || st[0] != "STK1" {
		t.Fatalf("stations %v %v", st, err)
	}
	if _, err := h.TiltSeries(context.Background(), "othervolcano", "STK1", time.Now().Add(-time.Hour), time.Now()); err != nil {
		t.Fatal(err)
	}
}
