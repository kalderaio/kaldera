package iam

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

func manifest(id, version string, perms ...string) map[string]any {
	if perms == nil {
		perms = []string{}
	}
	return map[string]any{
		"manifestVersion": 1, "id": id, "name": "Weather", "description": "Rain gauges.", "version": version,
		"publisher": "Example Lab", "category": "applications", "entry": "https://apps.example.org/weather/index.html",
		"integrity": "sha256-PT8ghF6f4H4/QznC+mVrB1LpC7Gn6ROqOf9nhIS4LcI=", "permissions": perms, "keywords": []string{"rain"},
	}
}

func raw(m map[string]any) []byte {
	b, _ := json.Marshal(m)
	return b
}

func TestParseManifest(t *testing.T) {
	if _, err := ParseManifest(raw(manifest("weather", "1.0.0", "fdsnws.stations.read", "events.events.get"))); err != nil {
		t.Fatalf("a good manifest: %v", err)
	}
	// The bundled example, under an id of its own: a relative entry is accepted.
	b, err := os.ReadFile("../../../console/dev-apps/hello-iframe/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	var hello map[string]any
	_ = json.Unmarshal(b, &hello)
	if _, err := ParseManifest(b); err == nil || !strings.Contains(err.Error(), "first-party") {
		t.Errorf("the compiled hello-iframe registered again: %v", err)
	}
	hello["id"] = "hello-iframe-copy"
	if _, err := ParseManifest(raw(hello)); err != nil {
		t.Errorf("a bundled app with a relative entry: %v", err)
	}

	with := func(k string, v any) []byte {
		m := manifest("weather", "1.0.0")
		if v == nil {
			delete(m, k)
		} else {
			m[k] = v
		}
		return raw(m)
	}
	for name, b := range map[string][]byte{
		"non-delegable":         raw(manifest("weather", "1", "fdsnws.stations.read", "iam.bindings.set")),
		"ssh certificates":      raw(manifest("weather", "1", "access.certificates.create")),
		"unknown permission":    raw(manifest("weather", "1", "weather.rain.read")),
		"declared twice":        raw(manifest("weather", "1", "fdsnws.stations.read", "fdsnws.stations.read")),
		"first-party id":        raw(manifest("picker", "1")),
		"tenant service id":     raw(manifest("magnitude", "1")),
		"bad id":                raw(manifest("Weather_App", "1")),
		"manifest version":      with("manifestVersion", 2),
		"http entry":            with("entry", "http://apps.example.org/weather/"),
		"javascript entry":      with("entry", "javascript:alert(1)"),
		"absolute path entry":   with("entry", "/weather/index.html"),
		"escaping entry":        with("entry", "../index.html"),
		"credentials in entry":  with("entry", "https://u:p@apps.example.org/"),
		"no integrity":          with("integrity", nil),
		"md5 integrity":         with("integrity", "md5-PT8ghF6f4H4/QznC+mVrB1LpC7Gn6ROqOf9nhIS4LcI="),
		"short integrity":       with("integrity", "sha384-PT8ghF6f4H4/QznC+mVrB1LpC7Gn6ROqOf9nhIS4LcI="),
		"no permissions listed": with("permissions", nil),
		"no version":            with("version", ""),
		"unknown field":         with("scopes", []string{"admin"}),
	} {
		if _, err := ParseManifest(b); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestExternalAppRegistry(t *testing.T) {
	e := newSettingsEnv(t)
	e.network()
	ctx := context.Background()
	if err := e.svc.CreateUser(ctx, "user:admin@x.test", "ana@x.test", "", "long-password-123", nil); err != nil {
		t.Fatal(err)
	}
	ana := e.login("ana@x.test", "long-password-123")
	perms := []string{"fdsnws.stations.read", "qc.stations.read"}
	reg := func(tok string, m map[string]any, approved []string) (int, map[string]any) {
		return e.do("POST", "/v1/apps", tok, map[string]any{"manifest": m, "approved_permissions": approved})
	}

	if code, _ := reg(e.viewr, manifest("weather", "1.0.0", perms...), perms); code != 403 {
		t.Errorf("a viewer registered an app: %d", code)
	}
	for name, c := range map[string]struct {
		m        map[string]any
		approved []string
	}{
		"approval missing":     {manifest("weather", "1.0.0", perms...), nil},
		"approval narrower":    {manifest("weather", "1.0.0", perms...), perms[:1]},
		"approval wider":       {manifest("weather", "1.0.0", perms[:1]...), perms},
		"non-delegable":        {manifest("weather", "1.0.0", "iam.users.create"), []string{"iam.users.create"}},
		"unknown permission":   {manifest("weather", "1.0.0", "nope.nope.nope"), []string{"nope.nope.nope"}},
		"first-party id":       {manifest("network", "1.0.0"), []string{}},
		"approved, duplicated": {manifest("weather", "1.0.0", perms...), append(perms, perms[0])},
	} {
		if code, got := reg(e.admin, c.m, c.approved); code != 400 {
			t.Errorf("%s: %d %v", name, code, got)
		}
	}
	code, got := reg(e.admin, manifest("weather", "1.0.0", perms...), []string{perms[1], perms[0]})
	if code != 201 || got["kind"] != "external" || got["enabled"] != true || got["registered_by"] != userName("admin@x.test") {
		t.Fatalf("register: %d %v", code, got)
	}
	if code, _ := reg(e.admin, manifest("weather", "1.0.0", perms...), perms); code != 409 {
		t.Errorf("registered twice: %d", code)
	}
	if ts, _ := e.svc.authz.Backend().Read(ctx, authz.Filter{Object: "app:weather", Relation: "parent"}); len(ts) != 1 || ts[0].User != authz.Platform {
		t.Errorf("structural tuple: %v", ts)
	}

	// Listing: both kinds, or one.
	_, all := e.do("GET", "/v1/apps", ana, nil)
	kinds := map[string]string{}
	for _, a := range all["apps"].([]any) {
		a := a.(map[string]any)
		kinds[a["id"].(string)] = a["kind"].(string)
	}
	if kinds["weather"] != "external" || kinds["picker"] != "first_party" {
		t.Errorf("kinds = %v", kinds)
	}
	_, ext := e.do("GET", "/v1/apps?kind=external", ana, nil)
	if n := len(ext["apps"].([]any)); n != 1 {
		t.Errorf("%d external apps", n)
	}
	if code, got := e.do("GET", "/v1/apps/app.weather", ana, nil); code != 200 || got["version"] != "1.0.0" || got["manifest"].(map[string]any)["publisher"] != "Example Lab" {
		t.Errorf("get: %d %v", code, got)
	}

	// Exchange: an enabled external app's token is narrowed to its approved permissions.
	exchange := func(aud string) (int, map[string]any) {
		return e.do("POST", "/v1/tokens:exchange", e.viewr, map[string]any{"audience": aud})
	}
	if code, _ := exchange("weather"); code != 403 {
		t.Errorf("exchange without app_user: %d", code)
	}
	if code, got := e.do("PUT", "/v1/bindings", e.admin, map[string]any{"bindings": []map[string]any{
		{"resource": appName("weather"), "role": "app_user", "principal": "user:viewer@x.test"}}}); code != 200 {
		t.Fatalf("grant: %d %v", code, got)
	}
	code, got = exchange("weather")
	if code != 200 || fmt.Sprint(got["permissions"]) != fmt.Sprint([]any{"fdsnws.stations.read", "qc.stations.read"}) {
		t.Fatalf("exchange: %d %v", code, got)
	}
	appTok := got["token"].(string)
	can := func(tok string) string {
		q := url.Values{"resource": {st01}, "permission": {"fdsnws.stations.read", "dataapi.observations.read"}}
		_, got := e.do("GET", "/v1/me/permissions?"+q.Encode(), tok, nil)
		var out []bool
		for _, r := range got["results"].([]any) {
			out = append(out, r.(map[string]any)["allowed"].(bool))
		}
		return fmt.Sprint(out)
	}
	if got := can(e.viewr); got != "[true true]" {
		t.Fatalf("the viewer's own token: %s", got)
	}
	if got := can(appTok); got != "[true false]" {
		t.Errorf("the app's token: %s", got)
	}
	if code, _ := exchange("nobody"); code != 400 {
		t.Errorf("exchange for an unknown app: %d", code)
	}

	// Disabled: no exchange, and the token already issued is refused here at once.
	if code, got := e.do("POST", "/v1/apps/weather/disable", e.admin, nil); code != 200 || got["enabled"] != false {
		t.Fatalf("disable: %d %v", code, got)
	}
	if code, _ := exchange("weather"); code != 403 {
		t.Errorf("exchange for a disabled app: %d", code)
	}
	if got := can(appTok); got != "[false false]" {
		t.Errorf("a disabled app's token: %s", got)
	}
	if code, _ := e.do("POST", "/v1/apps/weather/enable", e.admin, nil); code != 200 {
		t.Errorf("enable: %d", code)
	}
	if code, _ := exchange("weather"); code != 200 {
		t.Errorf("exchange after enabling: %d", code)
	}

	// A new version is a new review: the same version is refused, and changed permissions must be approved.
	put := func(m map[string]any, approved []string) (int, map[string]any) {
		return e.do("PUT", "/v1/apps/weather", e.admin, map[string]any{"manifest": m, "approved_permissions": approved})
	}
	if code, _ := put(manifest("weather", "1.0.0", perms...), perms); code != 409 {
		t.Errorf("the same version again: %d", code)
	}
	if code, _ := put(manifest("weather", "1.1.0", "fdsnws.stations.read", "dataapi.observations.read"), perms); code != 400 {
		t.Errorf("changed permissions with the old approval: %d", code)
	}
	if code, _ := put(manifest("other", "1.1.0"), []string{}); code != 400 {
		t.Errorf("another app's manifest: %d", code)
	}
	if code, _ := e.do("PUT", "/v1/apps/ghost", e.admin, map[string]any{"manifest": manifest("ghost", "1"), "approved_permissions": []string{}}); code != 404 {
		t.Errorf("updating an unregistered app: %d", code)
	}
	newPerms := []string{"dataapi.observations.read", "fdsnws.stations.read"}
	if code, got := put(manifest("weather", "1.1.0", newPerms...), newPerms); code != 200 || got["version"] != "1.1.0" {
		t.Fatalf("update: %d %v", code, got)
	}
	_, got = exchange("weather")
	if got := can(got["token"].(string)); got != "[true true]" {
		t.Errorf("after the update: %s", got)
	}

	// Removal takes the app's grants with it.
	if code, got := e.do("PUT", "/v1/bindings", e.admin, map[string]any{"bindings": []map[string]any{
		{"resource": appName("weather"), "role": "app_user", "principal": "user:ana@x.test"}}}); code != 200 {
		t.Fatalf("grant: %d %v", code, got)
	}
	if code, _ := e.do("DELETE", "/v1/apps/weather", e.viewr, nil); code != 403 {
		t.Errorf("a viewer removed the app: %d", code)
	}
	if code, _ := e.do("DELETE", "/v1/apps/weather", e.admin, nil); code != 204 {
		t.Fatalf("remove: %d", code)
	}
	if ts, _ := e.svc.authz.Backend().Read(ctx, authz.Filter{Object: "app:weather"}); len(ts) != 0 {
		t.Errorf("tuples left: %v", ts)
	}
	if code, _ := exchange("weather"); code != 400 {
		t.Errorf("exchange for a removed app: %d", code)
	}
	if code, _ := e.do("GET", "/v1/apps/weather", ana, nil); code != 404 {
		t.Errorf("get a removed app: %d", code)
	}

	page, _ := e.svc.AuditPaged(ctx, AuditQuery{Limit: 50, Actor: userName("admin@x.test")})
	seen := map[string]string{}
	for _, ev := range page.Events {
		if strings.HasPrefix(ev.Action, "app.") {
			seen[ev.Action] = ev.Target + " " + ev.Detail
		}
	}
	for _, a := range []string{"app.register", "app.disable", "app.enable", "app.update", "app.remove"} {
		if !strings.HasPrefix(seen[a], appName("weather")) {
			t.Errorf("%s not audited with the full name: %q", a, seen[a])
		}
	}
	if !strings.Contains(seen["app.update"], "permissions were fdsnws.stations.read, qc.stations.read") {
		t.Errorf("update detail: %q", seen["app.update"])
	}
}
