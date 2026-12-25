package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/devicestore"
	"github.com/openkaldera/kaldera/platform/internal/stations"
)

func testService(t *testing.T) *httptest.Server {
	t.Helper()
	srv, _ := testServiceWith(t)
	return srv
}

func testServiceWith(t *testing.T) (*httptest.Server, *service) {
	t.Helper()
	dir := t.TempDir()
	tokens := filepath.Join(dir, "tokens.json")
	os.WriteFile(tokens, []byte(`[{"token":"admin-token-1","principal":"user:op@x.test"},
		{"token":"device-token-1","principal":"device:ST01"},
		{"token":"device-token-2","principal":"device:ST02"},
		{"token":"viewer-token-1","principal":"user:vera@x.test"},
		{"token":"gateway-token-1","principal":"device:gw-a"}]`), 0o600)
	a, err := auth.LoadTokens(tokens)
	if err != nil {
		t.Fatal(err)
	}
	reg := stations.New(stations.Station{ID: "ST01", Channels: []wire.Channel{{ID: "tilt-x", Unit: "urad"}}},
		stations.Station{ID: "ST02", Channels: []wire.Channel{{ID: "tilt-x", Unit: "urad"}}})
	store, err := devicestore.OpenFile(filepath.Join(dir, "device.json"))
	if err != nil {
		t.Fatal(err)
	}
	az := authztest.New(t,
		authz.Tuple{User: "user:op@x.test", Relation: "admin", Object: authz.Platform},
		authz.Tuple{User: "user:vera@x.test", Relation: "viewer", Object: "station:ST02"})
	s := &service{auth: a, authz: az, reg: reg, store: store}
	if err := s.reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(s.handler())
	t.Cleanup(srv.Close)
	return srv, s
}

func call(t *testing.T, srv *httptest.Server, method, path, token, body string) (int, []byte) {
	t.Helper()
	req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

const agentJSON = `{"flavor":"standard","version":"0.2.0","platform":"linux-arm64","sha256":"` +
	"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" + `","size":10,"signature":"c2ln","url":"/v1/releases/standard/0.2.0/linux-arm64"}`

func TestPutAgent(t *testing.T) {
	srv := testService(t)
	if code, _ := call(t, srv, "PUT", "/v1/stations/ST01/desired-state/agent", "device-token-1", agentJSON); code != http.StatusForbidden {
		t.Fatalf("device token set its own agent: %d", code)
	}
	if code, _ := call(t, srv, "PUT", "/v1/stations/ST01/desired-state/agent", "admin-token-1", `{"version":"x y"}`); code != http.StatusBadRequest {
		t.Fatalf("invalid release accepted: %d", code)
	}
	code, b := call(t, srv, "PUT", "/v1/stations/ST01/desired-state/agent", "admin-token-1", agentJSON)
	var ds wire.DesiredState
	json.Unmarshal(b, &ds)
	if code != 200 || ds.Version != 1 || ds.Agent == nil || ds.Agent.Version != "0.2.0" || ds.SampleIntervalMS != defaultSampleMS || len(ds.Channels) != 1 {
		t.Fatalf("%d %s", code, b)
	}
	// A configuration change that names no agent keeps it.
	code, b = call(t, srv, "PUT", "/v1/stations/ST01/desired-state", "admin-token-1", `{"sample_interval_ms":500}`)
	json.Unmarshal(b, &ds)
	if code != 200 || ds.Version != 2 || ds.Agent == nil {
		t.Fatalf("%d %s", code, b)
	}
	code, b = call(t, srv, "PUT", "/v1/stations/ST01/desired-state/agent", "admin-token-1", `null`)
	ds = wire.DesiredState{}
	json.Unmarshal(b, &ds)
	if code != 200 || ds.Version != 3 || ds.Agent != nil || ds.SampleIntervalMS != 500 {
		t.Fatalf("clear: %d %s", code, b)
	}
	if code, _ := call(t, srv, "PUT", "/v1/stations/NOPE/desired-state/agent", "admin-token-1", `null`); code != http.StatusNotFound {
		t.Fatalf("unknown station: %d", code)
	}
}

func TestHeartbeatPlatformAndUpdate(t *testing.T) {
	srv := testService(t)
	hb := `{"agent_version":"0.2.0","platform":"linux-arm64","flavor":"counter","update":{"target":"0.2.0","state":"confirmed","since":"2026-11-01T00:00:00Z"}}`
	if code, b := call(t, srv, "POST", "/v1/stations/ST01/heartbeat", "device-token-1", hb); code != http.StatusOK {
		t.Fatalf("%d %s", code, b)
	}
	code, b := call(t, srv, "GET", "/v1/stations/status", "admin-token-1", "")
	var out struct {
		Stations []struct {
			StationID string             `json:"station_id"`
			Status    string             `json:"status"`
			Platform  string             `json:"platform"`
			Flavor    string             `json:"flavor"`
			Update    *wire.UpdateStatus `json:"update"`
		} `json:"stations"`
	}
	json.Unmarshal(b, &out)
	if code != 200 || len(out.Stations) != 2 || out.Stations[0].StationID != "ST01" {
		t.Fatalf("%d %s", code, b)
	}
	r := out.Stations[0]
	if r.Status != "online" || r.Platform != "linux-arm64" || r.Flavor != "counter" || r.Update == nil || r.Update.State != "confirmed" {
		t.Fatalf("%+v", r)
	}
}

func programJSON(name, version, config string) string {
	return `{"name":"` + name + `","config":` + config + `,"release":{"name":"` + name + `","version":"` + version + `","platform":"any","sha256":"` +
		strings.Repeat("b", 64) + `","size":10,"signature":"c2ln","url":"/v1/programs/` + name + `/releases/` + version + `/any"}}`
}

func TestPutProgram(t *testing.T) {
	srv := testService(t)
	path := "/v1/stations/ST01/desired-state/programs/so2"
	if code, _ := call(t, srv, "PUT", path, "device-token-1", programJSON("so2", "1.0.0", `{}`)); code != http.StatusForbidden {
		t.Fatalf("device token set a program: %d", code)
	}
	for name, body := range map[string]string{
		"other name":   programJSON("co2", "1.0.0", `{}`),
		"bad config":   programJSON("so2", "1.0.0", `{"A-B":"x"}`),
		"no release":   `{"name":"so2"}`,
		"bad version":  programJSON("so2", "1 0", `{}`),
		"long value":   programJSON("so2", "1.0.0", `{"K":"`+strings.Repeat("x", 4097)+`"}`),
		"dup key case": programJSON("so2", "1.0.0", `{"k":"1","K":"2"}`),
	} {
		if code, b := call(t, srv, "PUT", path, "admin-token-1", body); code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, code, b)
		}
	}
	call(t, srv, "PUT", "/v1/stations/ST01/desired-state/agent", "admin-token-1", agentJSON)
	call(t, srv, "PUT", "/v1/stations/ST01/desired-state/programs/co2", "admin-token-1", programJSON("co2", "2.0.0", `{}`))
	code, b := call(t, srv, "PUT", path, "admin-token-1", programJSON("so2", "1.0.0", `{"port":"502"}`))
	var ds wire.DesiredState
	json.Unmarshal(b, &ds)
	if code != 200 || ds.Version != 3 || ds.Agent == nil || len(ds.Programs) != 2 || ds.Programs[1].Name != "so2" || ds.Programs[1].Config["PORT"] != "502" {
		t.Fatalf("set keeps the agent and the other program, and upper-cases keys: %d %s", code, b)
	}
	// A configuration change that names no programs keeps them.
	code, b = call(t, srv, "PUT", "/v1/stations/ST01/desired-state", "admin-token-1", `{"sample_interval_ms":500}`)
	ds = wire.DesiredState{}
	json.Unmarshal(b, &ds)
	if code != 200 || ds.Version != 4 || len(ds.Programs) != 2 || ds.Agent == nil {
		t.Fatalf("full put: %d %s", code, b)
	}
	code, b = call(t, srv, "PUT", "/v1/stations/ST01/desired-state/programs/co2", "admin-token-1", `null`)
	ds = wire.DesiredState{}
	json.Unmarshal(b, &ds)
	if code != 200 || ds.Version != 5 || len(ds.Programs) != 1 || ds.Programs[0].Name != "so2" || ds.SampleIntervalMS != 500 || ds.Agent == nil {
		t.Fatalf("remove: %d %s", code, b)
	}
	code, b = call(t, srv, "PUT", "/v1/stations/ST01/desired-state", "admin-token-1", `{"sample_interval_ms":500,"programs":[]}`)
	ds = wire.DesiredState{}
	json.Unmarshal(b, &ds)
	if code != 200 || len(ds.Programs) != 0 {
		t.Fatalf("an empty list removes every program: %d %s", code, b)
	}
	if code, _ := call(t, srv, "PUT", "/v1/stations/NOPE/desired-state/programs/so2", "admin-token-1", `null`); code != http.StatusNotFound {
		t.Fatalf("unknown station: %d", code)
	}
}

func TestHeartbeatPrograms(t *testing.T) {
	srv := testService(t)
	call(t, srv, "PUT", "/v1/stations/ST01/desired-state/programs/so2", "admin-token-1", programJSON("so2", "1.0.0", `{}`))
	hb := `{"agent_version":"0.2.0","programs":[{"name":"so2","version":"1.0.0","target":"1.0.0","run":"running","restarts":1,"since":"2026-11-01T00:00:00Z"}]}`
	if code, b := call(t, srv, "POST", "/v1/stations/ST01/heartbeat", "device-token-1", hb); code != http.StatusOK {
		t.Fatalf("%d %s", code, b)
	}
	code, b := call(t, srv, "GET", "/v1/stations/status", "admin-token-1", "")
	var out struct {
		Stations []struct {
			Programs        []wire.ProgramStatus `json:"programs"`
			DesiredPrograms []wire.ProgramSpec   `json:"desired_programs"`
		} `json:"stations"`
	}
	json.Unmarshal(b, &out)
	if code != 200 || len(out.Stations) != 2 {
		t.Fatalf("%d %s", code, b)
	}
	r := out.Stations[0]
	if len(r.Programs) != 1 || r.Programs[0].Run != "running" || r.Programs[0].Restarts != 1 || len(r.DesiredPrograms) != 1 || r.DesiredPrograms[0].Release.Version != "1.0.0" {
		t.Fatalf("%s", b)
	}
}

func TestPutLogs(t *testing.T) {
	srv := testService(t)
	path := "/v1/stations/ST01/desired-state/logs"
	until := func(d time.Duration) string { return time.Now().Add(d).UTC().Format(time.RFC3339) }
	req := func(level string, d time.Duration) string {
		return `{"level":"` + level + `","until":"` + until(d) + `"}`
	}
	if code, _ := call(t, srv, "PUT", path, "device-token-1", req("info", 15*time.Minute)); code != http.StatusForbidden {
		t.Fatalf("device token asked for its own full logs: %d", code)
	}
	for name, body := range map[string]string{
		"level":    req("warn", 15*time.Minute),
		"too long": req("info", 2*time.Hour+time.Minute),
		"past":     req("info", -time.Minute),
		"no until": `{"level":"info"}`,
	} {
		if code, b := call(t, srv, "PUT", path, "admin-token-1", body); code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, code, b)
		}
	}
	call(t, srv, "PUT", "/v1/stations/ST01/desired-state/programs/so2", "admin-token-1", programJSON("so2", "1.0.0", `{}`))
	code, b := call(t, srv, "PUT", path, "admin-token-1", req("debug", 2*time.Hour-time.Minute))
	var ds wire.DesiredState
	json.Unmarshal(b, &ds)
	if code != 200 || ds.Version != 2 || ds.Logs == nil || ds.Logs.Level != "debug" || len(ds.Programs) != 1 {
		t.Fatalf("set: %d %s", code, b)
	}
	// The heartbeat answer carries the version, so the station rereads at once.
	code, b = call(t, srv, "POST", "/v1/stations/ST01/heartbeat", "device-token-1", `{"agent_version":"0.2.0"}`)
	var hb wire.HeartbeatResponse
	if json.Unmarshal(b, &hb); code != 200 || hb.DesiredVersion != 2 {
		t.Fatalf("heartbeat: %d %s", code, b)
	}
	code, b = call(t, srv, "PUT", "/v1/stations/ST01/desired-state", "admin-token-1", `{"sample_interval_ms":500}`)
	ds = wire.DesiredState{}
	if json.Unmarshal(b, &ds); code != 200 || ds.Logs == nil {
		t.Fatalf("a configuration change dropped the request: %d %s", code, b)
	}
	code, b = call(t, srv, "PUT", path, "admin-token-1", `null`)
	ds = wire.DesiredState{}
	if json.Unmarshal(b, &ds); code != 200 || ds.Logs != nil || ds.Version != 4 {
		t.Fatalf("clear: %d %s", code, b)
	}
}

// Each check goes through the authorization model: a device acts only for its own station, a viewer of one station
// sees only its row, and a gateway reports only its own status.
func TestAuthorization(t *testing.T) {
	srv := testService(t)
	for _, c := range []struct {
		method, path, token, body string
		want                      int
	}{
		{"GET", "/v1/stations/ST01/desired-state", "", "", http.StatusUnauthorized},
		{"GET", "/v1/stations/ST01/desired-state", "device-token-1", "", http.StatusOK},
		{"GET", "/v1/stations/ST01/desired-state", "device-token-2", "", http.StatusForbidden},
		{"GET", "/v1/stations/ST01/desired-state", "viewer-token-1", "", http.StatusForbidden},
		{"GET", "/v1/stations/ST02/desired-state", "admin-token-1", "", http.StatusOK},
		{"GET", "/v1/stations/NOPE/desired-state", "admin-token-1", "", http.StatusNotFound},
		{"POST", "/v1/stations/ST01/heartbeat", "device-token-2", "{}", http.StatusForbidden},
		{"POST", "/v1/stations/ST01/heartbeat", "admin-token-1", "{}", http.StatusForbidden},
		{"POST", "/v1/stations/ST02/heartbeat", "device-token-2", "{}", http.StatusOK},
		{"PUT", "/v1/stations/ST02/desired-state/logs", "viewer-token-1", "null", http.StatusForbidden},
		{"PUT", "/v1/stations/ST02/desired-state/logs", "admin-token-1", "null", http.StatusOK},
		{"POST", "/v1/gateways/gw-a/status", "gateway-token-1", "{}", http.StatusNoContent},
		{"POST", "/v1/gateways/gw-b/status", "gateway-token-1", "{}", http.StatusForbidden},
		{"POST", "/v1/gateways/gw-a/status", "admin-token-1", "{}", http.StatusForbidden},
		{"GET", "/v1/gateways", "viewer-token-1", "", http.StatusForbidden},
		{"GET", "/v1/gateways/gw-a", "admin-token-1", "", http.StatusOK},
	} {
		if code, b := call(t, srv, c.method, c.path, c.token, c.body); code != c.want {
			t.Errorf("%s %s as %q: %d %s, want %d", c.method, c.path, c.token, code, b, c.want)
		}
	}
	code, b := call(t, srv, "GET", "/v1/stations/status", "viewer-token-1", "")
	var out struct {
		Stations []struct {
			Name      string `json:"name"`
			StationID string `json:"station_id"`
		} `json:"stations"`
	}
	json.Unmarshal(b, &out)
	if code != 200 || len(out.Stations) != 1 || out.Stations[0].StationID != "ST02" ||
		out.Stations[0].Name != "//device.openkaldera.org/stations/ST02/desiredState" {
		t.Fatalf("a viewer of ST02: %d %s", code, b)
	}
	if code, b := call(t, srv, "GET", "/v1/stations/ST01/desired-state", "device-token-1", ""); code != 200 ||
		!strings.Contains(string(b), `"name":"//device.openkaldera.org/stations/ST01/desiredState"`) {
		t.Fatalf("desired state has no name: %s", b)
	}
}

// A gateway reads its desired state from the registry's document: only its own, with the ETag as the version.
func TestGatewayDesiredState(t *testing.T) {
	srv, s := testServiceWith(t)
	if code, _ := call(t, srv, "GET", "/v1/gateways/gw-a/desired-state", "gateway-token-1", ""); code != http.StatusServiceUnavailable {
		t.Fatalf("before the registry is read: %d", code)
	}
	s.reg.SetNetwork(&wire.NetworkDocument{
		Links: []wire.Link{{ID: "link-1", Probe: &wire.LinkProbe{Target: "10.0.0.9:80"}}, {ID: "link-2"}},
		Gateways: []wire.Gateway{{ID: "gw-a", DisplayName: "Office A", CanarySID: "FDSN:XX_GWA__L_Y_C", LinkIDs: []string{"link-1", "link-2"},
			Sources: []wire.GatewaySource{{ID: "scream", Kind: "scream", Streams: []wire.GatewayStream{{SystemID: "DL2401", StreamID: "ST01Z2", SID: "FDSN:XX_ST01_00_H_H_Z"}}}}}},
	})
	for _, c := range []struct {
		path, token string
		want        int
	}{
		{"/v1/gateways/gw-a/desired-state", "admin-token-1", http.StatusForbidden},
		{"/v1/gateways/gw-b/desired-state", "gateway-token-1", http.StatusForbidden},
	} {
		if code, b := call(t, srv, "GET", c.path, c.token, ""); code != c.want {
			t.Errorf("%s as %s: %d %s", c.path, c.token, code, b)
		}
	}
	code, b := call(t, srv, "GET", "/v1/gateways/gw-a/desired-state", "gateway-token-1", "")
	var ds wire.GatewayDesiredState
	if json.Unmarshal(b, &ds); code != 200 || ds.Version == "" || ds.Name != "//device.openkaldera.org/gateways/gw-a" ||
		len(ds.Sources) != 1 || ds.Sources[0].Streams[0].SID != "FDSN:XX_ST01_00_H_H_Z" ||
		len(ds.Probes) != 1 || ds.Probes[0].Target != "10.0.0.9:80" {
		t.Fatalf("desired state: %d %s", code, b)
	}
	req, _ := http.NewRequest("GET", srv.URL+"/v1/gateways/gw-a/desired-state", nil)
	req.Header.Set("Authorization", "Bearer gateway-token-1")
	req.Header.Set("If-None-Match", `"`+ds.Version+`"`)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotModified {
		t.Fatalf("unchanged desired state: %d", resp.StatusCode)
	}
	call(t, srv, "POST", "/v1/gateways/gw-a/status", "gateway-token-1", "{}")
	code, b = call(t, srv, "GET", "/v1/gateways/gw-a", "admin-token-1", "")
	if code != 200 || !strings.Contains(string(b), `"desired_version":"`+ds.Version+`"`) {
		t.Fatalf("report without the desired version: %d %s", code, b)
	}
}
