package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

// The committed helpers and permissions table must match the contracts they are generated from.
func TestGeneratedFilesAreFresh(t *testing.T) {
	root := "../../.."
	files, err := Generate(root)
	if err != nil {
		t.Fatal(err)
	}
	for path, want := range files {
		got, err := os.ReadFile(filepath.Join(root, path))
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(got, want) {
			t.Errorf("%s is out of date: run go generate ./... in contracts/go/resname", path)
		}
	}
}

func TestRejectsPermissionsNotInTheModel(t *testing.T) {
	rels := map[string]map[string]bool{"station": {"viewer": true}, "platform": {"owner": true}}
	for name, p := range map[string]permission{
		"registry.stations.get":  {Type: "station", Relation: "editor", Routes: []string{"GET /x"}},
		"registry.planets.get":   {Type: "planet", Relation: "viewer", Routes: []string{"GET /x"}},
		"Registry.stations.get":  {Type: "station", Relation: "viewer", Routes: []string{"GET /x"}},
		"registry.stations.list": {Type: "station", Relation: "viewer"},
		"iam.bindings.list":      {Type: "*", Relation: "lister", Routes: []string{"GET /x"}},
	} {
		if err := checkPermissions(map[string]permission{name: p}, rels); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	if err := checkPermissions(map[string]permission{"iam.bindings.set": {Type: "*", Relation: "owner", Routes: []string{"PUT /x"}}}, rels); err != nil {
		t.Error(err)
	}
}

func TestAppsDeclareKnownPermissions(t *testing.T) {
	unknownAppPermissions = nil
	if _, err := Generate("../../.."); err != nil {
		t.Fatal(err)
	}
	for _, u := range unknownAppPermissions {
		t.Errorf("an app declares a permission that does not exist: %s", u)
	}
}

func TestParsesConsoleApps(t *testing.T) {
	id, perms, err := parseConsoleApp(`export const app = defineApp({
  id: "picker",
  version: "1.0.0",
  permissions: [
    "events.events.get", "events.events.update",
  ],
  routes: [{ id: "x" }],
});`)
	if err != nil || id != "picker" || len(perms) != 2 || perms[1] != "events.events.update" {
		t.Fatalf("got %q %v %v", id, perms, err)
	}
	for _, src := range []string{
		`defineApp({ id: "a", routes: [] })`,
		"defineApp({\n  id: \"a\",\n  permissions: [EVENTS_GET],\n})",
		"defineApp({\n  id: \"a\",\n  permissions: [],\n  permissions: [],\n})",
	} {
		if _, _, err := parseConsoleApp(src); err == nil {
			t.Errorf("accepted %s", src)
		}
	}
}

func TestStepUpOperations(t *testing.T) {
	ops, err := readOperations("../../..")
	if err != nil {
		t.Fatal(err)
	}
	marked := map[string]bool{}
	for _, o := range ops {
		if o.StepUp {
			marked[o.Service+" "+o.Route()] = true
		}
	}
	for _, want := range []string{"aviation POST /v1/notices/{id}/send", "broadcast POST /v1/pages", "events POST /v1/assessments/{id}/{action}",
		"access POST /v1/access/ssh-certificates", "iam PUT /v1/bindings"} {
		if !marked[want] {
			t.Errorf("%s is not marked x-step-up", want)
		}
	}
	perms := map[string]permission{"aviation.notices.send": {}}
	for name, o := range map[string]Operation{
		"a read":        {Service: "aviation", Method: "GET", Path: "/v1/notices", Permission: "aviation.notices.send", StepUp: true},
		"no permission": {Service: "aviation", Method: "POST", Path: "/v1/notices/{id}/send", StepUp: true},
		"unknown":       {Service: "aviation", Method: "POST", Path: "/v1/notices/{id}/send", Permission: "aviation.notices.fly", StepUp: true},
	} {
		if checkStepUp([]Operation{o}, perms) == nil {
			t.Errorf("%s accepted", name)
		}
	}
	if err := checkStepUp([]Operation{{Service: "aviation", Method: "POST", Path: "/v1/notices/{id}/send", Permission: "aviation.notices.send", StepUp: true}}, perms); err != nil {
		t.Error(err)
	}
}

func TestStepUpIsOnlyTrue(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "contracts", "openapi")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, v := range []string{"false", `"yes"`, "1"} {
		spec := "paths:\n  /v1/x:\n    post:\n      operationId: x\n      x-step-up: " + v + "\n"
		if err := os.WriteFile(filepath.Join(dir, "x.yaml"), []byte(spec), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := readOperations(root); err == nil {
			t.Errorf("x-step-up: %s accepted", v)
		}
	}
}

func TestAuditRules(t *testing.T) {
	for id, want := range map[string]string{"archiveCatalogue": "catalogue.archive", "startQCNoiseBackfill": "qc_noise_backfill.start", "putSettings": "settings.update",
		"updateFamilies": "family.update", "postGatewayStatus": "gateway_status.post", "addPicks": "pick.add", "recluster": ""} {
		if got := auditAction(id); got != want {
			t.Errorf("%s is %q", id, got)
		}
	}
	rules, err := auditRules([]Operation{
		{Service: "gas", Method: "POST", Path: "/v1/scans/{id}/x", ID: "postScan", Audit: "people"},
		{Service: "gas", Method: "GET", Path: "/v1/scans", ID: "listScans"},
		{Service: "iam", Method: "POST", Path: "/v1/users", ID: "createUser"},
		{Service: "gas", Method: "POST", Path: "/v1/import", ID: "importCsv", AuditAction: "gas_data.import"},
	})
	if err != nil || len(rules) != 2 || rules["gas POST /v1/scans/{}/x"] != (auditRule{Action: "scan.post", Skip: "people"}) || rules["gas POST /v1/import"].Action != "gas_data.import" {
		t.Errorf("%v %v", rules, err)
	}
	for name, o := range map[string]Operation{
		"a read":      {Method: "GET", ID: "x", Audit: "none"},
		"a bad value": {Method: "POST", ID: "x", Audit: "never"},
		"no name":     {Method: "POST"},
		"one word":    {Method: "POST", ID: "recluster"},
		"free text":   {Method: "POST", ID: "postScan", AuditAction: "post a scan"},
		"a step-up":   {Method: "POST", ID: "x", Audit: "none", StepUp: true},
	} {
		if _, err := auditRules([]Operation{o}); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}
