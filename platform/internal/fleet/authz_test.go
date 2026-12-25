package fleet

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/shared/release"
)

func (fx *fixture) parents(object string) []string {
	fx.t.Helper()
	ts, err := fx.az.Backend().Read(context.Background(), authz.Filter{Object: object, Relation: "parent"})
	if err != nil {
		fx.t.Fatal(err)
	}
	var out []string
	for _, t := range ts {
		out = append(out, t.User)
	}
	return out
}

func TestNamesAndRelationships(t *testing.T) {
	fx := newFixture(t, fiveStations())
	code, b := fx.upload("0.2.0", "linux-arm64", []byte("agent"), "")
	var rel Release
	json.Unmarshal(b, &rel)
	if code != http.StatusCreated || rel.Name != "//fleet.openkaldera.org/flavors/standard/releases/0.2.0/platforms/linux-arm64" {
		t.Fatalf("%d %s", code, b)
	}
	if p := fx.parents("release:agent/standard/0.2.0/linux-arm64"); len(p) != 1 || p[0] != authz.Platform {
		t.Fatalf("release parent %v", p)
	}
	fx.mustUploadProgram("so2", "1.0.0", "any")
	if p := fx.parents("program:so2"); len(p) != 1 || p[0] != authz.Platform {
		t.Fatalf("program parent %v", p)
	}
	if p := fx.parents("release:program/so2/1.0.0/any"); len(p) != 1 || p[0] != "program:so2" {
		t.Fatalf("program release parent %v", p)
	}
	_, b, _ = fx.do("GET", "/v1/programs", adminTok, nil, nil)
	var progs struct{ Programs []Program }
	json.Unmarshal(b, &progs)
	if len(progs.Programs) != 1 || progs.Programs[0].Name != "//fleet.openkaldera.org/programs/so2" || progs.Programs[0].ID != "so2" ||
		progs.Programs[0].Releases[0].Name != "//fleet.openkaldera.org/programs/so2/releases/1.0.0/platforms/any" {
		t.Fatalf("%s", b)
	}
	ro := fx.start(`{"version":"0.2.0","canary":["ST01"],"waves":[100]}`)
	if ro.Name != "//fleet.openkaldera.org/rollouts/"+ro.ID {
		t.Fatalf("rollout name %q", ro.Name)
	}
	if p := fx.parents("rollout:" + ro.ID); len(p) != 1 || p[0] != authz.Platform {
		t.Fatalf("rollout parent %v", p)
	}

	// Reconcile writes back what was lost; deleting a release removes its relationship.
	ctx := context.Background()
	lost := []authz.Tuple{{User: authz.Platform, Relation: "parent", Object: "rollout:" + ro.ID},
		{User: "program:so2", Relation: "parent", Object: "release:program/so2/1.0.0/any"}}
	if err := fx.az.Write(ctx, nil, lost); err != nil {
		t.Fatal(err)
	}
	if err := fx.svc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if len(fx.parents("rollout:"+ro.ID)) != 1 || len(fx.parents("release:program/so2/1.0.0/any")) != 1 {
		t.Fatal("not reconciled")
	}
	fx.action(ro.ID, "abort", http.StatusOK)
	if code, b, _ := fx.do("DELETE", "/v1/releases/standard/0.2.0/linux-arm64", adminTok, nil, nil); code != http.StatusNoContent {
		t.Fatalf("%d %s", code, b)
	}
	if p := fx.parents("release:agent/standard/0.2.0/linux-arm64"); len(p) != 0 {
		t.Fatalf("left %v", p)
	}
}

func TestProgramOperator(t *testing.T) {
	fx := newFixture(t, nil)
	publish := func(name, version string) int {
		bundle := fx.bundle(release.Manifest{Name: name, Version: version, Command: []string{"python3", "main.py"}})
		code, _, _ := fx.do("POST", "/v1/programs/"+name+"/releases", so2Tok, bundle, map[string]string{
			"X-Release-Version": version, "X-Release-Platform": "any", "Content-Type": "application/gzip",
			"X-Release-Signature": release.SignProgram(fx.key, name, version, "any", shaHex(bundle))})
		return code
	}
	// Creating a program needs operator on the platform; publishing to one needs operator on it.
	if code := publish("so2", "1.0.0"); code != http.StatusForbidden {
		t.Fatalf("first release by a program operator: %d", code)
	}
	fx.mustUploadProgram("so2", "1.0.0", "any")
	if code := publish("so2", "1.1.0"); code != http.StatusCreated {
		t.Fatalf("publish: %d", code)
	}
	fx.mustUploadProgram("co2", "1.0.0", "any")
	if code := publish("co2", "1.1.0"); code != http.StatusForbidden {
		t.Fatalf("another program: %d", code)
	}
	if code, _, _ := fx.do("GET", "/v1/programs/so2/releases/1.1.0/any", so2Tok, nil, nil); code != http.StatusOK {
		t.Fatalf("download: %d", code)
	}
	if code, _, _ := fx.do("DELETE", "/v1/programs/so2/releases/1.1.0/any", so2Tok, nil, nil); code != http.StatusNoContent {
		t.Fatalf("delete: %d", code)
	}
	if code, _, _ := fx.do("GET", "/v1/programs", so2Tok, nil, nil); code != http.StatusForbidden {
		t.Fatalf("list: %d", code)
	}
}

func TestAuthorizationUnavailable(t *testing.T) {
	fx := newFixture(t, nil)
	fx.mustUpload("0.2.0", "linux-arm64")
	fake, ok := fx.az.Backend().(*authz.Fake)
	if !ok {
		t.Skip("needs the in-memory backend")
	}
	fake.Down = true
	fx.az.Forget()
	if code, _, _ := fx.do("GET", "/v1/releases/standard/0.2.0/linux-arm64", deviceTok, nil, nil); code != http.StatusServiceUnavailable {
		t.Fatalf("%d", code)
	}
}
