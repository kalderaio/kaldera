package live

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

func TestFeedPermissions(t *testing.T) {
	svc, api := fixture(t)
	ctx := context.Background()
	parents := func(id string) []string {
		ts, err := svc.Authz.Backend().Read(ctx, authz.Filter{Object: "feed:" + id, Relation: "parent"})
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, x := range ts {
			out = append(out, x.User)
		}
		return out
	}
	office := Input{SiteID: "site-office", Label: "Office", SourceURL: "rtsp://10.0.0.6/s"}
	post := Input{SiteID: "site-post", Label: "Post", SourceURL: "rtsp://10.0.0.7/s"}
	if code, _ := call(t, "PUT", api.URL+"/v1/feeds/cam", "tok-siteop-00000", post); code != http.StatusForbidden {
		t.Fatalf("an operator of another site created a feed: %d", code)
	}
	if code, body := call(t, "PUT", api.URL+"/v1/feeds/cam", "tok-siteop-00000", office); code != 200 {
		t.Fatalf("site operator: %d %s", code, body)
	}
	if p := parents("cam"); len(p) != 1 || p[0] != "site:site-office" {
		t.Fatalf("parent %v", p)
	}
	if code, _ := call(t, "PUT", api.URL+"/v1/feeds/cam", "tok-siteop-00000", post); code != http.StatusForbidden {
		t.Fatalf("moved to a site it does not operate: %d", code)
	}
	if code, _ := call(t, "PUT", api.URL+"/v1/feeds/cam", "tok-admin-000000", post); code != 200 {
		t.Fatalf("admin move: %d", code)
	}
	if p := parents("cam"); len(p) != 1 || p[0] != "site:site-post" {
		t.Fatalf("parent after the move %v", p)
	}
	if code, _ := call(t, "PUT", api.URL+"/v1/feeds/cam", "tok-admin-000000", office); code != 200 {
		t.Fatal("move back")
	}

	var out struct{ Feeds []feedOut }
	_, body := call(t, "GET", api.URL+"/v1/feeds", "tok-viewer-00000", nil)
	json.Unmarshal([]byte(body), &out)
	if len(out.Feeds) != 1 || out.Feeds[0].Name != "//live.openkaldera.org/feeds/cam" || out.Feeds[0].SourceURL != "" {
		t.Fatalf("viewer: %s", body)
	}
	_, body = call(t, "GET", api.URL+"/v1/feeds", "tok-siteop-00000", nil)
	json.Unmarshal([]byte(body), &out)
	if len(out.Feeds) != 1 || out.Feeds[0].SourceURL == "" {
		t.Fatalf("the feed's operator sees its source: %s", body)
	}

	if code, _ := call(t, "DELETE", api.URL+"/v1/feeds/cam", "tok-viewer-00000", nil); code != http.StatusForbidden {
		t.Fatalf("viewer deleted: %d", code)
	}
	if code, _ := call(t, "DELETE", api.URL+"/v1/feeds/cam", "tok-siteop-00000", nil); code != 200 {
		t.Fatalf("delete: %d", code)
	}
	if p := parents("cam"); len(p) != 0 {
		t.Fatalf("left %v", p)
	}
}
