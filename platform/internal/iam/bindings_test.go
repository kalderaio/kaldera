package iam

import (
	"context"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

var (
	v1   = resname.MustBuild("volcano", "v1")
	st01 = resname.MustBuild("station", "v1", "ST01")
	st02 = resname.MustBuild("station", "v1", "ST02")
)

// network writes the containment a registry would: a volcano with two stations and a stream.
func (e *settingsEnv) network() {
	e.t.Helper()
	err := e.svc.authz.Write(context.Background(), []authz.Tuple{
		{User: authz.Platform, Relation: "parent", Object: "volcano:v1"},
		{User: "volcano:v1", Relation: "parent", Object: "station:ST01"},
		{User: "volcano:v1", Relation: "parent", Object: "station:ST02"},
		{User: "station:ST01", Relation: "parent", Object: "stream:XX_ST01_00_H_H_Z"},
		{User: authz.Platform, Relation: "parent", Object: "catalogue:main"},
	}, nil)
	if err != nil {
		e.t.Fatal(err)
	}
}

func TestBindings(t *testing.T) {
	e := newSettingsEnv(t)
	e.network()
	ctx := context.Background()
	for _, u := range []string{"vera@x.test", "sam@x.test", "gina@x.test"} {
		if err := e.svc.CreateUser(ctx, "user:admin@x.test", u, "", "long-password-123", nil); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := e.svc.CreateGroup(ctx, "user:admin@x.test", Group{ID: "geodesy", DisplayName: "Geodesy", Members: []Member{{User: "gina@x.test"}}}); err != nil {
		t.Fatal(err)
	}
	vera, sam, gina := e.login("vera@x.test", "long-password-123"), e.login("sam@x.test", "long-password-123"), e.login("gina@x.test", "long-password-123")
	until := time.Now().Add(30 * 24 * time.Hour).UTC().Truncate(time.Second)

	put := func(tok string, bs ...map[string]any) (int, map[string]any) {
		return e.do("PUT", "/v1/bindings", tok, map[string]any{"bindings": bs})
	}
	if code, got := put(e.admin,
		map[string]any{"resource": st01, "role": "viewer", "principal": "user:vera@x.test"},
		map[string]any{"resource": st01, "role": "owner", "principal": "user:sam@x.test"},
		map[string]any{"resource": v1, "role": "viewer", "principal": "group:geodesy", "valid_until": until},
		map[string]any{"resource": st01, "role": "device", "principal": "device:ST01"},
	); code != 200 {
		t.Fatalf("bind: %d %v", code, got)
	}
	for name, b := range map[string]map[string]any{
		"unknown role":        {"resource": st01, "role": "wizard", "principal": "user:vera@x.test"},
		"device to a person":  {"resource": st01, "role": "device", "principal": "user:vera@x.test"},
		"admin on a station":  {"resource": st01, "role": "admin", "principal": "user:vera@x.test"},
		"structural relation": {"resource": st01, "role": "parent", "principal": "user:vera@x.test"},
		"not a full name":     {"resource": "ST01", "role": "viewer", "principal": "user:vera@x.test"},
		"no such user":        {"resource": st01, "role": "viewer", "principal": "user:nobody@x.test"},
		"no such group":       {"resource": st01, "role": "viewer", "principal": "group:nope"},
		"past expiry":         {"resource": st01, "role": "viewer", "principal": "user:vera@x.test", "valid_until": time.Now().Add(-time.Hour)},
		"expiring device":     {"resource": st01, "role": "device", "principal": "device:ST01", "valid_until": until},
		"bad principal":       {"resource": st01, "role": "viewer", "principal": "vera"},
		"public catalogue":    {"resource": mainName, "role": "viewer", "principal": "user:*"},
	} {
		if code, got := put(e.admin, b); code != 400 {
			t.Errorf("%s: %d %v", name, code, got)
		}
	}

	// Granting needs owner on the resource: sam owns ST01, not ST02; vera owns nothing.
	if code, _ := put(sam, map[string]any{"resource": st01, "role": "viewer", "principal": "user:gina@x.test"}); code != 200 {
		t.Errorf("owner grants on own station: %d", code)
	}
	if code, _ := put(sam, map[string]any{"resource": st02, "role": "viewer", "principal": "user:gina@x.test"}); code != 403 {
		t.Errorf("owner grants on another station: %d", code)
	}
	if code, _ := put(vera, map[string]any{"resource": st01, "role": "viewer", "principal": "user:vera@x.test"}); code != 403 {
		t.Errorf("viewer grants: %d", code)
	}

	// Who has access to ST01, and why.
	code, got := e.do("GET", "/v1/bindings?resource="+st01, vera, nil)
	if code != 200 {
		t.Fatalf("access: %d %v", code, got)
	}
	lines := map[string]bool{}
	for _, g := range got["grants"].([]any) {
		g := g.(map[string]any)
		src := g["source"].(map[string]any)
		lines[fmt.Sprintf("%s %v via %s#%s %v group=%v", g["principal"], g["roles"], src["resource"], src["role"], src["inherited"], src["group"])] = true
	}
	for _, want := range []string{
		"user:vera@x.test [viewer] via " + st01 + "#viewer false group=<nil>",
		"user:gina@x.test [viewer] via " + st01 + "#viewer false group=<nil>",
		"user:sam@x.test [operator owner precise_location_reader remote_access_requester viewer] via " + st01 + "#owner false group=<nil>",
		"device:ST01 [device] via " + st01 + "#device false group=<nil>",
		"group:geodesy [viewer] via " + v1 + "#viewer true group=<nil>",
		"user:gina@x.test [viewer] via " + v1 + "#viewer true group=group:geodesy",
		"user:admin@x.test [operator owner precise_location_reader remote_access_requester viewer] via //iam.openkaldera.org/platform#admin true group=<nil>",
		"user:viewer@x.test [viewer] via //iam.openkaldera.org/platform#viewer true group=<nil>",
	} {
		if !lines[want] {
			t.Errorf("missing %q in\n%s", want, strings.Join(keysOf(lines), "\n"))
		}
	}
	if len(lines) != 8 {
		t.Errorf("%d grants:\n%s", len(lines), strings.Join(keysOf(lines), "\n"))
	}
	// The console names a station whose volcano it does not know under "-": the same station.
	if code, got := e.do("GET", "/v1/bindings?resource="+url.QueryEscape(resname.MustBuild("station", "-", "ST01")), vera, nil); code != 200 || len(got["grants"].([]any)) != len(lines) {
		t.Errorf("access under no volcano: %d %v", code, got)
	}
	if code, _ := e.do("GET", "/v1/bindings?resource="+st02, vera, nil); code != 403 {
		t.Errorf("access of a station one cannot see: %d", code)
	}

	// What one principal holds; others' need an administrator.
	code, got = e.do("GET", "/v1/bindings?principal=user:gina@x.test", gina, nil)
	if code != 200 || len(got["bindings"].([]any)) != 3 {
		t.Fatalf("own bindings (membership, own grant, the group's grant): %d %v", code, got)
	}
	if code, _ := e.do("GET", "/v1/bindings?principal=user:gina@x.test", vera, nil); code != 403 {
		t.Errorf("another's bindings: %d", code)
	}

	// Can X do Y on Z?
	for _, c := range []struct {
		tok, q string
		code   int
		allow  bool
	}{
		{vera, "permission=fdsnws.stations.read&resource=" + st01, 200, true},
		{vera, "permission=fdsnws.stations.read&resource=" + st02, 200, false},
		{vera, "principal=user:gina@x.test&permission=fdsnws.stations.read&resource=" + st01, 403, false},
		{e.admin, "principal=user:gina@x.test&permission=fdsnws.streams.read&resource=" + resname.MustBuild("stream", "v1", "ST01", "XX_ST01_00_H_H_Z"), 200, true},
		{e.admin, "principal=group:geodesy&permission=fdsnws.stations.read&resource=" + st02, 200, true},
		{e.admin, "principal=device:ST01&permission=ingest.batches.create&resource=" + st01, 200, true},
		{e.admin, "principal=device:ST01&permission=ingest.batches.create&resource=" + st02, 200, false},
		{e.admin, "permission=nope.nope.nope&resource=" + st01, 400, false},
	} {
		code, got := e.do("GET", "/v1/check?"+c.q, c.tok, nil)
		if code != c.code || code == 200 && got["allowed"] != c.allow {
			t.Errorf("check %s: %d %v", c.q, code, got)
		}
	}

	// The console asks for many answers at once.
	code, got = e.do("GET", "/v1/me/permissions?resource="+st01+"&resource="+st02+"&permission=fdsnws.stations.read&permission=device.desiredState.update", sam, nil)
	if code != 200 {
		t.Fatalf("me/permissions: %d %v", code, got)
	}
	var answers []string
	for _, r := range got["results"].([]any) {
		r := r.(map[string]any)
		answers = append(answers, fmt.Sprintf("%v", r["allowed"]))
	}
	if strings.Join(answers, ",") != "true,true,false,false" {
		t.Errorf("me/permissions: %v", got)
	}

	// Removing a binding removes the access; removing it again is not an error.
	del := map[string]any{"bindings": []map[string]any{{"resource": st01, "role": "viewer", "principal": "user:vera@x.test"}}}
	for range 2 {
		if code, _ := e.do("DELETE", "/v1/bindings", e.admin, del); code != 204 {
			t.Errorf("delete: %d", code)
		}
	}
	if code, got := e.do("GET", "/v1/check?permission=fdsnws.stations.read&resource="+st01, vera, nil); code != 200 || got["allowed"] != false {
		t.Errorf("after delete: %d %v", code, got)
	}
}

func keysOf(m map[string]bool) []string { return sortedKeys(m) }

func TestPresetsAndNewUsers(t *testing.T) {
	e := newSettingsEnv(t)
	e.network()
	ctx := context.Background()
	for _, p := range Presets {
		params := map[string][]string{}
		for _, b := range p.Bindings {
			if b.Param != "" {
				params[b.Param] = map[string][]string{"station": {st01}, "volcano": {v1}}[b.Type]
			}
		}
		bs, err := ExpandPreset(p.ID, "user:viewer@x.test", params, nil)
		if err != nil || len(bs) == 0 {
			t.Fatalf("%s: %v", p.ID, err)
		}
		picker, main := false, false
		for _, b := range bs {
			if _, err := e.svc.tupleOf(b); err != nil {
				t.Errorf("%s: %v", p.ID, err)
			}
			picker = picker || b.Role == "app_user" && (b.Resource == platformName || b.Resource == appName("picker"))
			main = main || b.Resource == mainName || b.Role == "admin"
		}
		// Reading the official catalogue is a grant on it, not implied by the platform's roles.
		if picker && !main {
			t.Errorf("%s opens the picker without a role on the official catalogue", p.ID)
		}
	}
	if code, got := e.do("GET", "/v1/presets", e.viewr, nil); code != 200 || len(got["presets"].([]any)) != len(Presets) {
		t.Errorf("presets: %d %v", code, got)
	}

	// An external researcher: listed stations, the picker, the official catalogue read-only, ending with the visit.
	code, got := e.do("POST", "/v1/users", e.admin, map[string]any{"email": "res@x.test", "password": "research-password-1"})
	if code != 201 || got["principal"] != "user:res@x.test" {
		t.Fatalf("create: %d %v", code, got)
	}
	until := time.Now().Add(90 * 24 * time.Hour).UTC().Truncate(time.Second)
	body := map[string]any{"principal": "user:res@x.test", "resources": map[string][]string{"stations": {st01}}, "valid_until": until}
	if code, _ := e.do("POST", "/v1/presets/external-researcher/apply", e.viewr, body); code != 403 {
		t.Errorf("a viewer applies a preset: %d", code)
	}
	if code, got := e.do("POST", "/v1/presets/external-researcher/apply", e.admin, body); code != 200 || len(got["bindings"].([]any)) != 5 {
		t.Fatalf("apply: %d %v", code, got)
	}
	if code, _ := e.do("POST", "/v1/presets/external-researcher/apply", e.admin, map[string]any{"principal": "user:res@x.test", "resources": map[string][]string{"stations": {v1}}}); code != 400 {
		t.Errorf("a volcano as a listed station: %d", code)
	}
	if code, _ := e.do("POST", "/v1/presets/nope/apply", e.admin, body); code != 404 {
		t.Errorf("unknown preset: %d", code)
	}
	res := e.login("res@x.test", "research-password-1")
	if _, me := e.do("GET", "/v1/me", res, nil); fmt.Sprint(me["apps"]) != "[help notebooks picker]" {
		t.Errorf("researcher apps: %v", me)
	}
	for perm, want := range map[string]bool{"fdsnws.stations.read&resource=" + st01: true, "fdsnws.stations.read&resource=" + st02: false,
		"events.catalogues.get&resource=" + mainName: true, "events.events.create&resource=" + mainName: false} {
		if _, got := e.do("GET", "/v1/check?permission="+perm, res, nil); got["allowed"] != want {
			t.Errorf("researcher %s: %v", perm, got)
		}
	}

	// A user created with bindings gets them at once; a bad binding creates nobody.
	code, _ = e.do("POST", "/v1/users", e.admin, map[string]any{"email": "ana@x.test", "password": "analyst-password-1",
		"bindings": []map[string]any{{"resource": mainName, "role": "analyst"}}})
	if code != 201 {
		t.Fatalf("create with bindings: %d", code)
	}
	if ok, _ := e.svc.authz.Check(ctx, "user:ana@x.test", "events.events.create", mainName); !ok {
		t.Error("the new analyst cannot pick")
	}
	code, _ = e.do("POST", "/v1/users", e.admin, map[string]any{"email": "bad@x.test", "password": "analyst-password-1",
		"bindings": []map[string]any{{"resource": mainName, "role": "wizard"}}})
	if code != 400 {
		t.Errorf("bad binding: %d", code)
	}
	if code, _ := e.do("POST", "/v1/auth/login", "", map[string]string{"email": "bad@x.test", "password": "analyst-password-1"}); code != 401 {
		t.Errorf("the refused user exists: %d", code)
	}
}

func TestTokensNameOnlyThePrincipal(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	// Only someone who may open the app gets a token for it.
	if code, _ := e.do("POST", "/v1/tokens:exchange", e.viewr, map[string]any{"audience": "app.picker"}); code != 403 {
		t.Errorf("exchange without app_user: %d", code)
	}
	if err := e.svc.ChangeBindings(ctx, "user:admin@x.test", []Binding{{Resource: appName("picker"), Role: "app_user", Principal: "user:viewer@x.test"}}, nil); err != nil {
		t.Fatal(err)
	}
	code, got := e.do("POST", "/v1/tokens:exchange", e.viewr, map[string]any{"audience": "app.picker", "ttl_seconds": 300})
	if code != 200 {
		t.Fatalf("exchange: %d %v", code, got)
	}
	app := got["token"].(string)
	c, err := e.svc.Verify(app)
	if err != nil || c.Kind != "exchange" || c.Subject != "viewer@x.test" || c.Audience != "app.picker" {
		t.Fatalf("claims %+v %v", c, err)
	}
	if code, me := e.do("GET", "/v1/me", app, nil); code != 200 || me["principal"] != "user:viewer@x.test" || me["audience"] != "app.picker" {
		t.Errorf("me as the app: %d %v", code, me)
	}
	if code, _ := e.do("POST", "/v1/tokens:exchange", app, map[string]any{"audience": "chain"}); code != 403 {
		t.Errorf("an exchanged token exchanged again: %d", code)
	}
	adminApp := func() string {
		_, got := e.do("POST", "/v1/tokens:exchange", e.admin, map[string]any{"audience": "access"})
		return got["token"].(string)
	}()
	if code, _ := e.do("POST", "/v1/tokens:exchange", e.admin, map[string]any{"audience": "no-such-app"}); code != 400 {
		t.Errorf("an unregistered app: %d", code)
	}
	code, got = e.do("POST", "/v1/tokens:exchange", e.admin, map[string]any{"audience": "picker"})
	if code != 200 || !slices.Contains(toStrings(got["permissions"]), "events.catalogues.create") {
		t.Fatalf("picker exchange: %d %v", code, got)
	}
	pickerApp := got["token"].(string)
	_, perms := e.do("GET", "/v1/me/permissions?resource="+url.QueryEscape(platformName)+"&permission=events.catalogues.create&permission=fleet.rollouts.create", pickerApp, nil)
	if fmt.Sprint(perms["results"]) != fmt.Sprint([]any{
		map[string]any{"resource": platformName, "permission": "events.catalogues.create", "allowed": true},
		map[string]any{"resource": platformName, "permission": "fleet.rollouts.create", "allowed": false},
	}) {
		t.Errorf("an admin's picker token is not narrowed to what the picker declared: %v", perms)
	}
	if code, apps := e.do("GET", "/v1/apps/app.picker", pickerApp, nil); code != 200 || apps["name"] != "//iam.openkaldera.org/apps/picker" || !slices.Contains(toStrings(apps["permissions"]), "events.events.update") {
		t.Errorf("app: %d %v", code, apps)
	}
	if code, _ := e.do("GET", "/v1/apps/nope", pickerApp, nil); code != 404 {
		t.Errorf("unknown app: %d", code)
	}
	if code, _ := e.do("GET", "/v1/users", adminApp, nil); code != 403 {
		t.Errorf("an app acting for an admin manages users: %d", code)
	}
	if code, _ := e.do("PUT", "/v1/bindings", adminApp, map[string]any{"bindings": []map[string]any{{"resource": platformName, "role": "admin", "principal": "user:viewer@x.test"}}}); code != 403 {
		t.Errorf("an app acting for an admin grants: %d", code)
	}

	code, got = e.do("POST", "/v1/service-tokens", e.admin, map[string]any{"subject": "magnitude", "kind": "service", "ttl_hours": 1})
	if code != 201 || got["principal"] != "service:magnitude" {
		t.Fatalf("service token: %d %v", code, got)
	}
	st, _ := e.svc.Verify(got["token"].(string))
	if st.Kind != "service" || st.Subject != "magnitude" || st.ID == "" {
		t.Errorf("service claims %+v", st)
	}
	if code, _ := e.do("POST", "/v1/service-tokens", e.viewr, map[string]any{"subject": "magnitude", "kind": "service"}); code != 403 {
		t.Errorf("viewer issues a token: %d", code)
	}
	if code, me := e.do("GET", "/v1/me", got["token"].(string), nil); code != 200 || me["principal"] != "service:magnitude" || fmt.Sprint(me["apps"]) != "[]" {
		t.Errorf("me as a service: %d %v", code, me)
	}
	if code, got := e.do("POST", "/v1/auth/login", "", map[string]string{"email": "admin@x.test", "password": "admin-password-123"}); code != 200 || got["scopes"] != nil || got["principal"] != "user:admin@x.test" {
		t.Errorf("login: %d %v", code, got)
	}
	_ = ctx
}

func TestObjectNames(t *testing.T) {
	for obj, want := range map[string]string{
		"platform:kaldera": "//iam.openkaldera.org/platform",
		"volcano:v1":       v1,
		"catalogue:main":   mainName,
		"app:picker":       "//iam.openkaldera.org/apps/picker",
		"device:ST01":      "//device.openkaldera.org/devices/ST01",
		"station:ST01":     "",
	} {
		if got := objectName(obj, nil); got != want {
			t.Errorf("%s: %q, want %q", obj, got, want)
		}
	}
	if got := objectName("station:ST01", map[string]string{"volcano": "v1"}); got != st01 {
		t.Errorf("station with its volcano: %q", got)
	}
}

func toStrings(v any) []string {
	var out []string
	l, _ := v.([]any)
	for _, x := range l {
		out = append(out, fmt.Sprint(x))
	}
	return out
}

func TestReconcileAppsLetsOwnersSeeFirstPartyApps(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	for range 2 {
		if err := e.svc.ReconcileApps(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if code, got := e.do("GET", "/v1/bindings?resource="+url.QueryEscape(appName("picker")), e.admin, nil); code != 200 {
		t.Fatalf("an owner of the platform sees who may open the picker: %d %v", code, got)
	}
}
