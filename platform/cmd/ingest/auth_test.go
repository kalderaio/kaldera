package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/platform/internal/waveform"
)

const (
	st01 = "FDSN:XX_ST01_00_H_H_Z"
	st02 = "FDSN:XX_ST02_00_H_H_Z"
)

func testHandler(t *testing.T) *handler {
	t.Helper()
	path := filepath.Join(t.TempDir(), "tokens.json")
	os.WriteFile(path, []byte(`[
		{"token":"device-st01-0001","principal":"device:ST01"},
		{"token":"gateway-a-00001","principal":"device:gw-a"},
		{"token":"service-rsam-001","principal":"service:rsam"},
		{"token":"viewer-user-001","principal":"user:v@example.org"}]`), 0o600)
	store, err := auth.LoadTokens(path)
	if err != nil {
		t.Fatal(err)
	}
	az := authztest.New(t,
		authz.Tuple{User: authz.Platform, Relation: "parent", Object: "volcano:v1"},
		authz.Tuple{User: "volcano:v1", Relation: "parent", Object: "station:ST01"},
		authz.Tuple{User: "volcano:v1", Relation: "parent", Object: "station:ST02"},
		authz.Tuple{User: "station:ST01", Relation: "parent", Object: "stream:XX_ST01_00_H_H_Z"},
		authz.Tuple{User: "station:ST02", Relation: "parent", Object: "stream:XX_ST02_00_H_H_Z"},
		authz.Tuple{User: "device:ST01", Relation: "device", Object: "station:ST01"},
		authz.Tuple{User: "device:gw-a", Relation: "writer", Object: "station:ST01"},
		authz.Tuple{User: "service:rsam", Relation: "writer", Object: authz.Platform},
		authz.Tuple{User: "user:v@example.org", Relation: "viewer", Object: authz.Platform},
	)
	h := &handler{auth: store, authz: az, access: dataaccess.New(az), watermarks: waveform.NewWatermarks()}
	h.streams.Store(inventory.NewIndex(&inventory.Inventory{}))
	return h
}

func request(method, path, token string, header map[string]string, body string) *http.Request {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range header {
		r.Header.Set(k, v)
	}
	return r
}

func TestProducer(t *testing.T) {
	h := testHandler(t)
	for _, c := range []struct {
		name, token string
		header      map[string]string
		want        int
	}{
		{"gateway", "gateway-a-00001", map[string]string{"X-Gateway-Id": "gw-a"}, 200},
		{"no header", "service-rsam-001", nil, 200},
		{"application", "service-rsam-001", map[string]string{"X-Producer-Id": "rsam"}, 200},
		{"someone else's id", "gateway-a-00001", map[string]string{"X-Gateway-Id": "gw-b"}, 403},
		{"a person", "viewer-user-001", nil, 403},
		{"no token", "", nil, 401},
	} {
		w := httptest.NewRecorder()
		if _, ok := h.producer(w, request("POST", "/v1/waveforms:upload", c.token, c.header, "")); ok {
			w.Code = 200
		}
		if w.Code != c.want {
			t.Errorf("%s: %d, want %d", c.name, w.Code, c.want)
		}
	}
}

func TestWritable(t *testing.T) {
	h := testHandler(t)
	result := func() *waveform.Result {
		return &waveform.Result{Valid: []waveform.Item{{SID: st01}, {SID: st02}, {SID: st01}}}
	}
	tok := func(s string) auth.Token { t, _ := h.auth.Verify(s); return t }

	res := result()
	if w := httptest.NewRecorder(); !h.writable(w, request("POST", "/", "", nil, ""), tok("gateway-a-00001"), res) {
		t.Fatalf("gateway: %d", w.Code)
	}
	if len(res.Valid) != 2 || len(res.Invalid) != 1 || res.Invalid[0].SID != st02 {
		t.Fatalf("a gateway may write ST01 only: %+v", res)
	}
	res = result()
	if !h.writable(httptest.NewRecorder(), request("POST", "/", "", nil, ""), tok("service-rsam-001"), res) || len(res.Valid) != 3 {
		t.Fatalf("an application that writes the platform: %+v", res)
	}
	res = result()
	h.writable(httptest.NewRecorder(), request("POST", "/", "", nil, ""), tok("device-st01-0001"), res)
	if len(res.Valid) != 2 || len(res.Invalid) != 1 {
		t.Fatalf("a station agent writes its own streams: %+v", res)
	}
	w := httptest.NewRecorder()
	if h.writable(w, request("POST", "/", "", nil, ""), tok("viewer-user-001"), result()) || w.Code != 403 {
		t.Fatalf("a viewer may write nothing: %d", w.Code)
	}
}

func TestBatchAndWatermarksAccess(t *testing.T) {
	h := testHandler(t)
	w := httptest.NewRecorder()
	h.postBatch(w, request("POST", "/v1/batches", "gateway-a-00001", nil, `{"station_id":"ST01"}`))
	if w.Code != 403 {
		t.Fatalf("a batch from another device: %d", w.Code)
	}
	w = httptest.NewRecorder()
	h.getWatermarks(w, request("GET", "/v1/waveforms/watermarks", "viewer-user-001", nil, ""))
	if w.Code != 200 {
		t.Fatalf("watermarks for a viewer: %d", w.Code)
	}
	w = httptest.NewRecorder()
	h.getWatermarks(w, request("GET", "/v1/waveforms/watermarks", "device-st01-0001", nil, ""))
	if w.Code != 403 {
		t.Fatalf("watermarks for a device: %d", w.Code)
	}
}
