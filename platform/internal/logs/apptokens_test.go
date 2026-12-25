package logs

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

// A token exchanged for an external app reads only the logs IAM approved the app for.
func TestAppTokensAreNarrowed(t *testing.T) {
	f := &fakeLoki{body: func(r *http.Request) string {
		if r.URL.Path == "/loki/api/v1/label/station/values" {
			return `{"status":"success","data":["ST01"]}`
		}
		return `{"status":"success","data":[]}`
	}}
	loki := httptest.NewServer(f)
	t.Cleanup(loki.Close)
	store, az := testAuth(t)
	authztest.ExternalApps(az, map[string][]string{"lines": {"logs.lines.read"}, "full": {"logs.lines.read", "logs.stations.list"}})
	svc := &Service{Loki: &Loki{URL: loki.URL, Tenant: "t1", HTTP: loki.Client()}, Auth: store, Authz: az, Now: func() time.Time { return now }}
	h := http.NewServeMux()
	svc.Routes(h)
	lines := authztest.AppToken(t, store, "limited", "lines")
	full := authztest.AppToken(t, store, "limited", "full")
	other := authztest.AppToken(t, store, "limited", "unregistered")
	if rec := get(h, full, "/v1/logs/stations"); rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"stations":["ST01"]}` {
		t.Errorf("the app's declared reads: %d %s", rec.Code, rec.Body)
	}
	if rec := get(h, lines, "/v1/logs/stations"); rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"stations":[]}` {
		t.Errorf("an app without logs.stations.list: %d %s", rec.Code, rec.Body)
	}
	if rec := get(h, other, "/v1/logs/lines"); rec.Code != http.StatusForbidden {
		t.Errorf("an unregistered app read log lines: %d", rec.Code)
	}
}
