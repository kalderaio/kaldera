package registry

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

// A token exchanged for an external app sees and changes only what IAM approved the app for, even for an admin.
func TestAppTokensAreNarrowed(t *testing.T) {
	srv, _, api := newServerWith(t)
	authztest.ExternalApps(api.Authz, map[string][]string{
		"map":   {"registry.network.read", "registry.sites.get"},
		"other": {"fdsnws.stations.read"},
	})
	mapTok := authztest.AppToken(t, api.Auth, "admin@x.test", "map")
	otherTok := authztest.AppToken(t, api.Auth, "admin@x.test", "other")
	sites := func(tok string) int {
		code, raw, _ := do(t, srv, "GET", "/v1/network", tok, nil, "")
		if code != http.StatusOK {
			t.Fatalf("network: %d", code)
		}
		var doc struct{ Sites []json.RawMessage }
		_ = json.Unmarshal(raw, &doc)
		return len(doc.Sites)
	}
	all := sites(tokAdmin)
	if all == 0 || sites(mapTok) != all {
		t.Errorf("the app's declared read: %d of %d sites", sites(mapTok), all)
	}
	if n := sites(otherTok); n != 0 {
		t.Errorf("an app without registry reads sees %d sites", n)
	}
	body := `{"kind":"station","network_code":"XX","code":"ST07","display_name":"New","disciplines":["seismic"],"monitors":["volcano1"],"lon":100.4,"lat":-7.5}`
	if code, _, _ := do(t, srv, "POST", "/v1/sites", mapTok, strings.NewReader(body), "application/json"); code != http.StatusForbidden {
		t.Errorf("an app without registry.sites.create created a site: %d", code)
	}
	if code, _, _ := do(t, srv, "POST", "/v1/sites", tokAdmin, strings.NewReader(body), "application/json"); code != http.StatusCreated {
		t.Errorf("the admin's own token: %d", code)
	}
}
