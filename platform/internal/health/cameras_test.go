package health

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestOfflineCamera(t *testing.T) {
	s := healthy(t)
	s.Cameras = []OfflineCamera{{ID: "crater", SiteID: "site-st01", Since: now.Add(-20 * time.Minute), Minutes: 10}}
	in := one(t, Evaluate(s), "camera-feed", "crater", LayerStreams)
	if !strings.Contains(strings.Join(in.Evidence, " "), "limit 10 min") {
		t.Fatalf("%+v", in)
	}
}

func TestCollectOfflineCameras(t *testing.T) {
	live := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/feeds/offline" || r.Header.Get("Authorization") != "Bearer tok" {
			http.Error(w, "no", http.StatusForbidden)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"minutes": 10, "feeds": []map[string]any{{"id": "crater", "site_id": "site-st01", "since": now.Add(-time.Hour)}}})
	}))
	defer live.Close()
	c := &Collector{Wiring: Wiring{LiveURL: live.URL}, Token: "tok", HTTP: live.Client()}
	s := c.Collect(context.Background(), now)
	if len(s.Cameras) != 1 || s.Cameras[0].ID != "crater" || s.Cameras[0].Minutes != 10 {
		t.Fatalf("%+v", s.Cameras)
	}
}
