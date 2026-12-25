package main

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

func TestPutRemoteAccess(t *testing.T) {
	srv := testService(t)
	path := "/v1/stations/ST01/desired-state/remote-access"
	req := func(id string, d time.Duration) string {
		return `{"session_id":"` + id + `","until":"` + time.Now().Add(d).UTC().Format(time.RFC3339) + `"}`
	}
	if code, _ := call(t, srv, "PUT", path, "device-token-1", req("ag-1", 15*time.Minute)); code != http.StatusForbidden {
		t.Fatalf("device token opened its own session: %d", code)
	}
	for name, body := range map[string]string{
		"too long":   req("ag-1", 2*time.Hour+time.Minute),
		"past":       req("ag-1", -time.Minute),
		"no until":   `{"session_id":"ag-1"}`,
		"no session": req("", 15*time.Minute),
		"bad id":     req("ag 1/../x", 15*time.Minute),
	} {
		if code, b := call(t, srv, "PUT", path, "admin-token-1", body); code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, code, b)
		}
	}
	call(t, srv, "PUT", "/v1/stations/ST01/desired-state/logs", "admin-token-1",
		`{"level":"info","until":"`+time.Now().Add(time.Hour).UTC().Format(time.RFC3339)+`"}`)
	code, b := call(t, srv, "PUT", path, "admin-token-1", req("ag-0123abcd", 2*time.Hour-time.Minute))
	var ds wire.DesiredState
	json.Unmarshal(b, &ds)
	if code != 200 || ds.Version != 2 || ds.RemoteAccess == nil || ds.RemoteAccess.SessionID != "ag-0123abcd" || ds.Logs == nil {
		t.Fatalf("set: %d %s", code, b)
	}
	code, b = call(t, srv, "POST", "/v1/stations/ST01/heartbeat", "device-token-1",
		`{"agent_version":"0.2.0","remote_access":{"state":"connected","session_id":"ag-0123abcd","until":"`+ds.RemoteAccess.Until.Format(time.RFC3339)+`","host_key":"ssh-ed25519 AAAA"}}`)
	var hb wire.HeartbeatResponse
	if json.Unmarshal(b, &hb); code != 200 || hb.DesiredVersion != 2 {
		t.Fatalf("heartbeat: %d %s", code, b)
	}
	code, b = call(t, srv, "GET", "/v1/stations/status", "admin-token-1", "")
	var st struct {
		Stations []struct {
			DesiredRemoteAccess *wire.RemoteAccessRequest `json:"desired_remote_access"`
			RemoteAccess        *wire.RemoteAccessStatus  `json:"remote_access"`
		} `json:"stations"`
	}
	if json.Unmarshal(b, &st); code != 200 || len(st.Stations) != 2 || st.Stations[0].DesiredRemoteAccess == nil ||
		st.Stations[0].RemoteAccess == nil || st.Stations[0].RemoteAccess.State != "connected" || st.Stations[0].RemoteAccess.HostKey != "ssh-ed25519 AAAA" {
		t.Fatalf("status: %d %s", code, b)
	}
	code, b = call(t, srv, "PUT", "/v1/stations/ST01/desired-state", "admin-token-1", `{"sample_interval_ms":500}`)
	ds = wire.DesiredState{}
	if json.Unmarshal(b, &ds); code != 200 || ds.RemoteAccess == nil || ds.RemoteAccess.SessionID != "ag-0123abcd" {
		t.Fatalf("a configuration change dropped the session: %d %s", code, b)
	}
	code, b = call(t, srv, "PUT", path, "admin-token-1", `null`)
	ds = wire.DesiredState{}
	if json.Unmarshal(b, &ds); code != 200 || ds.RemoteAccess != nil || ds.Logs == nil || ds.Version != 4 {
		t.Fatalf("clear: %d %s", code, b)
	}
}
