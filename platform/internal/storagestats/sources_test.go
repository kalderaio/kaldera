package storagestats

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRegistryCountsSharedContentOnce(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok" || r.URL.Path != "/v1/network" {
			http.Error(w, "no", http.StatusForbidden)
			return
		}
		w.Write([]byte(`{"attachments":[
			{"kind":"photo","size":100,"sha256":"a","uploaded":"2026-11-27T10:00:00Z"},
			{"kind":"photo","size":100,"sha256":"a","uploaded":"2026-11-27T11:00:00Z"},
			{"kind":"video","size":5000,"sha256":"b","uploaded":"2026-11-26T10:00:00Z"},
			{"kind":"document","size":30,"sha256":"","uploaded":"2026-11-28T10:00:00Z"}]}`))
	}))
	defer srv.Close()
	h := &HTTP{Client: srv.Client(), Token: "tok"}
	s := h.Registry(context.Background(), srv.URL, now)
	if s.Error != "" || s.Bytes != 5130 || s.Items != 3 {
		t.Fatalf("registry %+v", s)
	}
	if s.Parts[0].Name != "video" || s.Parts[1].Name != "photo" || s.Parts[1].Items != 1 {
		t.Errorf("parts %+v", s.Parts)
	}
	if s.GrowthPerDay == nil || *s.GrowthPerDay != 2550 {
		t.Errorf("growth %v", s.GrowthPerDay)
	}

	bad := h.Registry(context.Background(), srv.URL+"/nope", now)
	if bad.Error == "" || !bad.Configured {
		t.Errorf("an unreachable store reports its error: %+v", bad)
	}
}

func TestTTLOf(t *testing.T) {
	e := "ReplacingMergeTree PARTITION BY toYYYYMM(minute) ORDER BY (sid, minute) TTL toDateTime(minute) + toIntervalDay(400) SETTINGS index_granularity = 8192"
	if got := ttlOf(e); got != "toDateTime(minute) + toIntervalDay(400)" {
		t.Errorf("ttl %q", got)
	}
	if ttlOf("MergeTree ORDER BY x") != "" {
		t.Error("no TTL")
	}
}
