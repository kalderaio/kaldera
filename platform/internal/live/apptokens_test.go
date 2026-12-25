package live

import (
	"net/http"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

// A token exchanged for an external app watches and changes feeds only as IAM approved the app for, even for an
// admin.
func TestAppTokensAreNarrowed(t *testing.T) {
	svc, api := fixture(t)
	feed := Input{SiteID: "site-office", Label: "Lab", SourceURL: "rtsp://10.0.0.6/s"}
	if code, body := call(t, "PUT", api.URL+"/v1/feeds/lab", "tok-admin-000000", feed); code != 200 {
		t.Fatalf("save: %d %s", code, body)
	}
	authztest.ExternalApps(svc.Authz, map[string][]string{"wall": {"live.feeds.watch"}, "other": {"fdsnws.stations.read"}})
	wall := authztest.AppToken(t, svc.Auth, "admin", "wall")
	other := authztest.AppToken(t, svc.Auth, "admin", "other")
	if code, body := call(t, "GET", api.URL+"/v1/feeds", wall, nil); code != 200 || !strings.Contains(body, `"id":"lab"`) || strings.Contains(body, "source_url") {
		t.Errorf("the app's declared read: %d %s", code, body)
	}
	if code, body := call(t, "GET", api.URL+"/v1/feeds", other, nil); code != 200 || strings.Contains(body, `"id":"lab"`) {
		t.Errorf("an app without live.feeds.watch lists feeds: %d %s", code, body)
	}
	if code, _ := call(t, "PUT", api.URL+"/v1/feeds/lab", wall, feed); code != http.StatusForbidden {
		t.Errorf("an app without live.feeds.manage changed a feed: %d", code)
	}
	if code, _ := call(t, "DELETE", api.URL+"/v1/feeds/lab", wall, nil); code != http.StatusForbidden {
		t.Errorf("an app without live.feeds.manage removed a feed: %d", code)
	}
}
