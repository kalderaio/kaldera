package main

import (
	"net/http/httptest"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/waveform"
)

// A token exchanged for an external app reads only what IAM approved the app for, and writes nothing.
func TestAppTokensAreNarrowed(t *testing.T) {
	h := testHandler(t)
	authztest.ExternalApps(h.authz, map[string][]string{"marks": {"ingest.watermarks.read"}})
	app, _ := h.auth.Verify(authztest.AppToken(t, h.auth, "v@example.org", "marks"))
	w := httptest.NewRecorder()
	if h.writable(w, request("POST", "/", "", nil, ""), app, &waveform.Result{Valid: []waveform.Item{{SID: st01}}}) || w.Code != 403 {
		t.Errorf("an app wrote a stream: %d", w.Code)
	}
	w = httptest.NewRecorder()
	h.postBatch(w, request("POST", "/v1/batches", app.Token, nil, `{"station_id":"ST01"}`))
	if w.Code != 403 {
		t.Errorf("an app posted a batch: %d", w.Code)
	}
	w = httptest.NewRecorder()
	h.getWatermarks(w, request("GET", "/v1/waveforms/watermarks", app.Token, nil, ""))
	if w.Code != 200 {
		t.Errorf("the app's declared read: %d", w.Code)
	}
	w = httptest.NewRecorder()
	h.getWatermarks(w, request("GET", "/v1/waveforms/watermarks", authztest.AppToken(t, h.auth, "v@example.org", "unregistered"), nil, ""))
	if w.Code != 403 {
		t.Errorf("an unregistered app read the watermarks: %d", w.Code)
	}
}
