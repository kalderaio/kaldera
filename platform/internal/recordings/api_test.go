package recordings

import (
	"bytes"
	"encoding/json"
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
)

func testAPI(t *testing.T) (*httptest.Server, *Memory) {
	t.Helper()
	p := filepath.Join(t.TempDir(), "tokens.json")
	os.WriteFile(p, []byte(`[{"token":"viewer-0000000000","principal":"user:v@x.test"},
		{"token":"analyst-000000000","principal":"user:a@x.test"},
		{"token":"operator-00000000","principal":"user:o@x.test"}]`), 0o600)
	store, err := auth.LoadTokens(p)
	if err != nil {
		t.Fatal(err)
	}
	az := authztest.New(t,
		authz.Tuple{User: "user:v@x.test", Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: "user:a@x.test", Relation: "analyst", Object: authz.Platform},
		authz.Tuple{User: "user:o@x.test", Relation: "operator", Object: authz.Platform})
	mem := NewMemory()
	dev := &fakeDevice{set: map[string][]wire.ClipRequest{}, stations: []StationStatus{
		{StationID: "STN02", Status: "online", Recordings: []wire.RecordingIndex{{SID: camSID, Source: "nvr"}}},
		{StationID: "PLAIN", Status: "online"}}}
	a := &API{Store: mem, Device: dev, Defaults: BuiltinDefaults(), Auth: store, Authz: az, Now: func() time.Time { return t0 }}
	mux := http.NewServeMux()
	a.Routes(mux)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv, mem
}

func call(t *testing.T, srv *httptest.Server, method, path, token, body string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var buf bytes.Buffer
	buf.ReadFrom(resp.Body)
	var out map[string]any
	_ = json.Unmarshal(buf.Bytes(), &out)
	return resp.StatusCode, out
}

func TestAPI(t *testing.T) {
	srv, mem := testAPI(t)
	from, to := t0.Add(-10*time.Minute).Format(time.RFC3339), t0.Add(-5*time.Minute).Format(time.RFC3339)
	clip := `{"sid":"` + camSID + `","from":"` + from + `","to":"` + to + `"}`

	if code, _ := call(t, srv, "POST", "/v1/recordings/clips", "viewer-0000000000", clip); code != 403 {
		t.Fatalf("a viewer requested a clip: %d", code)
	}
	code, c := call(t, srv, "POST", "/v1/recordings/clips", "analyst-000000000", clip)
	if code != 201 || c["state"] != "queued" || c["reason"] != "manual" || c["requested_by"] != "a@x.test" {
		t.Fatalf("%d %v", code, c)
	}
	kept := strings.Replace(clip, `}`, `,"keep":true}`, 1)
	if code, _ := call(t, srv, "POST", "/v1/recordings/clips", "analyst-000000000", kept); code != 403 {
		t.Fatalf("an analyst kept a clip: %d", code)
	}
	if code, _ := call(t, srv, "POST", "/v1/recordings/clips", "operator-00000000", kept); code != 201 {
		t.Fatalf("operator keep: %d", code)
	}
	long := `{"sid":"` + camSID + `","from":"` + t0.Add(-3*time.Hour).Format(time.RFC3339) + `","to":"` + to + `"}`
	if code, _ := call(t, srv, "POST", "/v1/recordings/clips", "analyst-000000000", long); code != 400 {
		t.Fatalf("a 3-hour window: %d", code)
	}
	id := c["id"].(string)
	if code, out := call(t, srv, "GET", "/v1/recordings/clips?sid="+camSID, "viewer-0000000000", ""); code != 200 || len(out["clips"].([]any)) != 2 {
		t.Fatalf("%d %v", code, out)
	}
	if code, out := call(t, srv, "DELETE", "/v1/recordings/clips/"+id, "analyst-000000000", ""); code != 200 || out["state"] != "cancelled" ||
		out["state_reason"] != ReasonCancelled || out["detail"] == "" {
		t.Fatalf("%d %v", code, out)
	}
	if code, _ := call(t, srv, "DELETE", "/v1/recordings/clips/"+id, "analyst-000000000", ""); code != 409 {
		t.Fatalf("cancelled twice: %d", code)
	}

	if code, _ := call(t, srv, "PUT", "/v1/recordings/retention/"+camSID, "analyst-000000000", `{"delete_after_days":60}`); code != 403 {
		t.Fatalf("an analyst changed retention: %d", code)
	}
	if code, _ := call(t, srv, "PUT", "/v1/recordings/retention/"+camSID, "operator-00000000", `{"cold_after_days":90,"delete_after_days":60}`); code != 400 {
		t.Fatalf("cold after delete accepted: %d", code)
	}
	if code, out := call(t, srv, "PUT", "/v1/recordings/retention/"+camSID, "operator-00000000", `{"delete_after_days":60}`); code != 200 || out["delete_after_days"] != 60.0 {
		t.Fatalf("%d %v", code, out)
	}
	if code, _ := call(t, srv, "GET", "/v1/recordings/clips?from=yesterday", "viewer-0000000000", ""); code != 400 {
		t.Fatal("a bad time must be refused", code)
	}
	if code, out := call(t, srv, "GET", "/v1/recordings/clips?from=2100-01-01T00:00:00Z", "viewer-0000000000", ""); code != 200 || len(out["clips"].([]any)) != 0 {
		t.Fatal(code, out)
	}
	code, out := call(t, srv, "GET", "/v1/recordings/retention", "viewer-0000000000", "")
	if code != 200 || len(out["overrides"].([]any)) != 1 || out["defaults"].(map[string]any)["delete_delay_days"] != 7.0 {
		t.Fatalf("%d %v", code, out)
	}
	if code, _ := call(t, srv, "DELETE", "/v1/recordings/retention/"+camSID, "operator-00000000", ""); code != 204 {
		t.Fatalf("reset: %d", code)
	}

	rules := `{"rules":[{"id":"r1","enabled":true,"volcano":"volcano1","sids":["` + camSID + `"],"source":"alarm","alarm_sources":["lahar"],"min_severity":"high","pre_seconds":60,"post_seconds":600,"keep":true}]}`
	if code, out := call(t, srv, "PUT", "/v1/recordings/rules", "operator-00000000", rules); code != 200 || out["updated_by"] != "o@x.test" {
		t.Fatalf("%d %v", code, out)
	}
	if code, _ := call(t, srv, "PUT", "/v1/recordings/rules", "operator-00000000", strings.Replace(rules, `"high"`, `"warning"`, 1)); code != 400 {
		t.Fatalf("bad severity: %d", code)
	}

	if code, out := call(t, srv, "GET", "/v1/recordings/buffers", "viewer-0000000000", ""); code != 200 || len(out["stations"].([]any)) != 1 {
		t.Fatalf("%d %v", code, out)
	}

	mem.AddDeletion(t.Context(), Deletion{SID: camSID, SHA256: strings.Repeat("a", 64), Key: "k", Start: t0, Class: ClassClip, Action: "delete",
		State: "pending", DueAt: t0.AddDate(0, 0, 7), DecidedAt: t0, By: "retention"})
	if code, out := call(t, srv, "GET", "/v1/recordings/deletions", "viewer-0000000000", ""); code != 200 || len(out["deletions"].([]any)) != 1 {
		t.Fatalf("%d %v", code, out)
	}
	if code, out := call(t, srv, "POST", "/v1/recordings/deletions/1/cancel", "operator-00000000", ""); code != 200 || out["state"] != "cancelled" {
		t.Fatalf("%d %v", code, out)
	}
	if code, _ := call(t, srv, "GET", "/v1/recordings/deletions?state=nope", "viewer-0000000000", ""); code != 400 {
		t.Fatalf("bad state: %d", code)
	}
}
