package access

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// fakeDevice is the device service's station status and remote-access desired state.
type fakeDevice struct {
	t       *testing.T
	mu      sync.Mutex
	desired map[string]*wire.RemoteAccessRequest
	status  map[string]*wire.RemoteAccessStatus
	puts    []*wire.RemoteAccessRequest
	failPut bool
	down    bool
}

func (f *fakeDevice) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Header.Get("Authorization") != "Bearer device-admin" {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if f.down {
		http.Error(w, "down", http.StatusServiceUnavailable)
		return
	}
	if r.Method == http.MethodGet && r.URL.Path == "/v1/stations/status" {
		var rows []map[string]any
		for _, id := range []string{"ST01", "ST02"} {
			rows = append(rows, map[string]any{"station_id": id, "status": "online", "desired_remote_access": f.desired[id],
				"remote_access": f.status[id]})
		}
		json.NewEncoder(w).Encode(map[string]any{"stations": rows})
		return
	}
	id, ok := strings.CutSuffix(strings.TrimPrefix(r.URL.Path, "/v1/stations/"), "/desired-state/remote-access")
	if r.Method != http.MethodPut || !ok {
		http.NotFound(w, r)
		return
	}
	if f.failPut {
		http.Error(w, "could not store the desired state", http.StatusServiceUnavailable)
		return
	}
	var in *wire.RemoteAccessRequest
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		f.t.Errorf("device body: %v", err)
	}
	f.puts = append(f.puts, in)
	f.desired[id] = in
	w.Write([]byte(`{}`))
}

// fakeHeadscale mints keys and lists and deletes nodes.
type fakeHeadscale struct {
	t       *testing.T
	mu      sync.Mutex
	created []map[string]any
	keys    map[string]string // id → key
	expired []string
	nodes   map[string]string // node id → key id
	deleted []string
	fail    bool
}

func (f *fakeHeadscale) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Header.Get("Authorization") != "Bearer hs-api-key" {
		http.Error(w, `{"code":16,"message":"Unauthorized"}`, http.StatusUnauthorized)
		return
	}
	if f.fail {
		http.Error(w, `{"code":14,"message":"unavailable"}`, http.StatusServiceUnavailable)
		return
	}
	switch {
	case r.Method == http.MethodPost && r.URL.Path == "/api/v1/preauthkey":
		var in map[string]any
		json.NewDecoder(r.Body).Decode(&in)
		f.created = append(f.created, in)
		id := strconv.Itoa(len(f.created))
		key := "hskey-secret-" + id + strings.Repeat("x", 40)
		f.keys[id] = key
		json.NewEncoder(w).Encode(map[string]any{"preAuthKey": map[string]any{"id": id, "key": key, "user": nil,
			"reusable": in["reusable"], "ephemeral": in["ephemeral"], "expiration": in["expiration"], "aclTags": in["aclTags"]}})
	case r.Method == http.MethodPost && r.URL.Path == "/api/v1/preauthkey/expire":
		var in map[string]string
		json.NewDecoder(r.Body).Decode(&in)
		f.expired = append(f.expired, in["id"])
		w.Write([]byte(`{}`))
	case r.Method == http.MethodGet && r.URL.Path == "/api/v1/node":
		nodes := []map[string]any{{"id": "99", "name": "engineer", "tags": []string{}}}
		for id, key := range f.nodes {
			nodes = append(nodes, map[string]any{"id": id, "name": "station-st01", "tags": []string{StationTag},
				"preAuthKey": map[string]any{"id": key}})
		}
		json.NewEncoder(w).Encode(map[string]any{"nodes": nodes})
	case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/api/v1/node/"):
		id := strings.TrimPrefix(r.URL.Path, "/api/v1/node/")
		if _, ok := f.nodes[id]; !ok {
			http.Error(w, `{"code":5,"message":"node not found"}`, http.StatusNotFound)
			return
		}
		delete(f.nodes, id)
		f.deleted = append(f.deleted, id)
		w.Write([]byte(`{}`))
	default:
		http.NotFound(w, r)
	}
}

type stationEnv struct {
	*env
	dev *fakeDevice
	hs  *fakeHeadscale
	ss  *FileSessionStore
}

func newStationEnv(t *testing.T) *stationEnv {
	t.Helper()
	e := newEnv(t)
	_, hostKey := edKey(t)
	dev := &fakeDevice{t: t, desired: map[string]*wire.RemoteAccessRequest{},
		status: map[string]*wire.RemoteAccessStatus{"ST01": {State: "off", HostKey: hostKey}}}
	hs := &fakeHeadscale{t: t, keys: map[string]string{}, nodes: map[string]string{}}
	ds, hss := httptest.NewServer(dev), httptest.NewServer(hs)
	t.Cleanup(ds.Close)
	t.Cleanup(hss.Close)
	ss := &FileSessionStore{Path: filepath.Join(filepath.Dir(e.store.Path), "sessions.json")}
	e.svc.Stations = &StationSessions{
		Store:      ss,
		Device:     &DeviceClient{URL: ds.URL, Token: "device-admin", HTTP: ds.Client()},
		Headscale:  &Headscale{URL: hss.URL, APIKey: "hs-api-key", LoginServer: "https://hs.example.lan", HTTP: hss.Client()},
		BaseDomain: "ts.example.lan",
	}
	return &stationEnv{env: e, dev: dev, hs: hs, ss: ss}
}

const stationReason = "check the digitiser on ST01"

func (e *stationEnv) open(t *testing.T, minutes int) (sessionOutput, string) {
	t.Helper()
	_, line := edKey(t)
	rec := e.call("POST", "/v1/access/station-sessions", "admin-token-1",
		map[string]any{"station": "ST01", "public_key": line, "reason": stationReason, "duration_minutes": minutes})
	if rec.Code != http.StatusCreated {
		t.Fatalf("open: %d %s", rec.Code, rec.Body)
	}
	var out sessionOutput
	json.Unmarshal(rec.Body.Bytes(), &out)
	return out, line
}

func (e *stationEnv) join(id, token string) (*httptest.ResponseRecorder, wire.RemoteAccessJoin) {
	rec := e.call("POST", "/v1/access/station-sessions/"+id+"/join", token, struct{}{})
	var j wire.RemoteAccessJoin
	json.Unmarshal(rec.Body.Bytes(), &j)
	return rec, j
}

func TestStationSessionLifecycle(t *testing.T) {
	e := newStationEnv(t)
	tok := userToken(t, "ops@example.org", time.Now().Add(-time.Minute))
	_, line := edKey(t)
	rec := e.call("POST", "/v1/access/station-sessions", tok,
		map[string]any{"station": "ST01", "public_key": line, "reason": stationReason, "duration_minutes": 30})
	if rec.Code != http.StatusCreated {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	var out sessionOutput
	json.Unmarshal(rec.Body.Bytes(), &out)
	ss, g := out.Session, out.Grant

	sign := e.bao.signed[0]
	if sign["role"] != "station-admin" || sign["valid_principals"] != "kalstation" || sign["ttl"] != "1800s" ||
		sign["key_id"] != "ops@example.org "+g.ID {
		t.Fatalf("sign request: %v", sign)
	}
	if g.Target != "station:ST01" || g.Principal != "kalstation" || g.Subject != "ops@example.org" || g.Reason != stationReason {
		t.Fatalf("grant: %+v", g)
	}
	if ss.State != SessionActive || ss.Station != "ST01" || ss.GrantID != g.ID || ss.Hostname != "station-st01" ||
		!strings.HasPrefix(ss.ID, "ss-") || !out.ExpiresAt.Equal(ss.Until) {
		t.Fatalf("session: %+v", ss)
	}
	if d := time.Until(ss.Until); d < 29*time.Minute || d > 30*time.Minute {
		t.Fatalf("until in %v", d)
	}
	if d := e.dev.desired["ST01"]; d == nil || d.SessionID != ss.ID || !d.Until.Equal(ss.Until) {
		t.Fatalf("desired state: %+v", d)
	}
	hostKey := e.dev.status["ST01"].HostKey
	if want := "station-st01,station-st01.ts.example.lan " + strings.Fields(hostKey)[0] + " " + strings.Fields(hostKey)[1]; out.KnownHostsLine != want {
		t.Fatalf("known_hosts: %q, want %q", out.KnownHostsLine, want)
	}
	if out.SSHCommand != "ssh -i ~/.ssh/id_ed25519 -o CertificateFile=~/.ssh/id_ed25519-cert.pub kalstation@station-st01" ||
		out.Hostname != "station-st01" || out.Login != "kalstation" {
		t.Fatalf("command: %q", out.SSHCommand)
	}
	if c, _, _, _, err := ssh.ParseAuthorizedKey([]byte(out.Certificate)); err != nil || c.(*ssh.Certificate).ValidPrincipals[0] != "kalstation" {
		t.Fatalf("certificate: %v", err)
	}

	if rec := e.call("POST", "/v1/access/station-sessions", "admin-token-1",
		map[string]any{"station": "ST01", "public_key": line, "reason": stationReason}); rec.Code != http.StatusConflict {
		t.Fatalf("second session: %d %s", rec.Code, rec.Body)
	}

	for name, token := range map[string]string{"other station": "device-ST02", "admin": "admin-token-1", "viewer": "viewer-token-1"} {
		if rec, _ := e.join(ss.ID, token); rec.Code != http.StatusForbidden {
			t.Errorf("join as %s: %d", name, rec.Code)
		}
	}
	if rec, _ := e.join(ss.ID, ""); rec.Code != http.StatusUnauthorized {
		t.Errorf("join without a token: %d", rec.Code)
	}
	if rec, _ := e.join("ss-nope", "device-ST01"); rec.Code != http.StatusNotFound {
		t.Errorf("join a missing session: %d", rec.Code)
	}
	rec, j := e.join(ss.ID, "device-ST01")
	if rec.Code != 200 || j.AuthKey != e.hs.keys["1"] || j.LoginServer != "https://hs.example.lan" || j.Hostname != "station-st01" ||
		!j.Until.Equal(ss.Until) {
		t.Fatalf("join: %d %s", rec.Code, rec.Body)
	}
	want := map[string]any{"reusable": false, "ephemeral": true, "expiration": ss.Until.Format(time.RFC3339), "aclTags": []any{"tag:station"}}
	if got, _ := json.Marshal(e.hs.created[0]); !bytes.Equal(got, mustJSON(want)) {
		t.Fatalf("key request: %s", got)
	}
	e.hs.nodes["7"] = "1"
	if rec, j2 := e.join(ss.ID, "device-ST01"); rec.Code != 200 || j2.AuthKey == j.AuthKey {
		t.Fatalf("second join: %d, same key %v", rec.Code, j2.AuthKey == j.AuthKey)
	}
	raw, _ := os.ReadFile(e.ss.Path)
	if bytes.Contains(raw, []byte("hskey-secret")) {
		t.Fatal("a join key was stored")
	}

	list := e.call("GET", "/v1/access/station-sessions?station=ST01&active=true", "admin-token-1", nil)
	var l struct{ Sessions []Session }
	json.Unmarshal(list.Body.Bytes(), &l)
	if list.Code != 200 || len(l.Sessions) != 1 || l.Sessions[0].Joins != 2 || len(l.Sessions[0].JoinKeyIDs) != 2 {
		t.Fatalf("list: %d %s", list.Code, list.Body)
	}
	if rec := e.call("GET", "/v1/access/station-sessions", "viewer-token-1", nil); rec.Code != 403 {
		t.Fatalf("viewer listed sessions: %d", rec.Code)
	}

	if rec := e.call("POST", "/v1/access/station-sessions/"+ss.ID+"/end", "viewer-token-1", nil); rec.Code != 403 {
		t.Fatalf("viewer ended: %d", rec.Code)
	}
	// Whoever may open a session on a station sees that station's sessions, and only that station's.
	if err := e.svc.Authz.Write(context.Background(), []authz.Tuple{{User: "user:viewer", Relation: "remote_access_requester", Object: "station:ST01"}}, nil); err != nil {
		t.Fatal(err)
	}
	for q, want := range map[string]int{"?station=ST01": 200, "?station=ST02": 403, "": 403} {
		if rec := e.call("GET", "/v1/access/station-sessions"+q, "viewer-token-1", nil); rec.Code != want {
			t.Errorf("requester lists %q: %d, want %d", q, rec.Code, want)
		}
	}
	end := e.call("POST", "/v1/access/station-sessions/"+ss.ID+"/end", "admin-token-1", nil)
	var ended struct{ Session Session }
	json.Unmarshal(end.Body.Bytes(), &ended)
	if end.Code != 200 || ended.Session.State != SessionEnded || ended.Session.EndedBy != "ops" || ended.Session.CleanedAt == nil {
		t.Fatalf("end: %d %s", end.Code, end.Body)
	}
	if e.dev.desired["ST01"] != nil {
		t.Fatal("desired state not cleared")
	}
	if len(e.hs.deleted) != 1 || e.hs.deleted[0] != "7" || len(e.hs.nodes) != 0 {
		t.Fatalf("nodes deleted %v", e.hs.deleted)
	}
	if strings.Join(e.hs.expired, ",") != "1,2" {
		t.Fatalf("keys expired %v", e.hs.expired)
	}
	if got, _ := e.store.Get(t.Context(), g.ID); got.RevokedAt == nil {
		t.Fatal("grant not revoked")
	}
	if krl := e.call("GET", "/v1/access/revoked-keys", "", nil); !bytes.Contains(krl.Body.Bytes(), []byte(g.KeyID)) {
		t.Fatal("the session's key ID is not on the revocation list")
	}
	if rec, _ := e.join(ss.ID, "device-ST01"); rec.Code != http.StatusConflict {
		t.Fatalf("join after the end: %d", rec.Code)
	}
	if again := e.call("POST", "/v1/access/station-sessions/"+ss.ID+"/end", "admin-token-1", nil); again.Code != 200 {
		t.Fatalf("end again: %d", again.Code)
	}
	if n := len(e.dev.puts); n != 2 {
		t.Fatalf("%d desired-state writes", n)
	}
	out2, _ := e.open(t, 5)
	if out2.Session.ID == ss.ID {
		t.Fatal("same session id")
	}
}

func mustJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

func TestStationSessionRefusals(t *testing.T) {
	e := newStationEnv(t)
	_, line := edKey(t)
	body := func(k string, v any) map[string]any {
		m := map[string]any{"station": "ST01", "public_key": line, "reason": stationReason, "duration_minutes": 30}
		m[k] = v
		return m
	}
	now := time.Now()
	for _, c := range []struct {
		name  string
		token string
		body  any
		code  int
	}{
		{"viewer", "viewer-token-1", body("reason", stationReason), 403},
		{"stale sign-in", userToken(t, "ops@example.org", now.Add(-20*time.Minute)), body("reason", stationReason), 401},
		{"no station", "admin-token-1", body("station", ""), 400},
		{"bad station", "admin-token-1", body("station", "ST01/../x"), 400},
		{"unknown station", "admin-token-1", body("station", "ST99"), 404},
		{"4 minutes", "admin-token-1", body("duration_minutes", 4), 400},
		{"121 minutes", "admin-token-1", body("duration_minutes", 121), 400},
		{"rsa key", "admin-token-1", body("public_key", "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ"), 400},
		{"unknown field", "admin-token-1", body("principal", "root"), 400},
	} {
		if rec := e.call("POST", "/v1/access/station-sessions", c.token, c.body); rec.Code != c.code {
			t.Errorf("%s: %d %s, want %d", c.name, rec.Code, rec.Body, c.code)
		}
	}
	e.dev.down = true
	if rec := e.call("POST", "/v1/access/station-sessions", "admin-token-1", body("reason", stationReason)); rec.Code != http.StatusBadGateway {
		t.Errorf("device service down: %d", rec.Code)
	}
	if len(e.bao.signed) != 0 {
		t.Fatalf("signed %d refused requests", len(e.bao.signed))
	}
	e.dev.down = false

	e.dev.failPut = true
	if rec := e.call("POST", "/v1/access/station-sessions", "admin-token-1", body("reason", stationReason)); rec.Code != http.StatusBadGateway {
		t.Fatalf("desired state not set: %d %s", rec.Code, rec.Body)
	}
	gs, _ := e.store.List(t.Context(), Filter{}, time.Now())
	ss, _ := e.ss.ListSessions(t.Context(), SessionFilter{}, time.Now())
	if len(gs) != 1 || gs[0].RevokedAt == nil || len(ss) != 1 || ss[0].EndedAt == nil {
		t.Fatalf("after a failed desired state: grants %+v sessions %+v", gs, ss)
	}
	e.dev.failPut = false

	e.dev.status["ST01"].HostKey = ""
	out, _ := e.open(t, 5)
	if out.KnownHostsLine != "" {
		t.Fatalf("known_hosts without a reported host key: %q", out.KnownHostsLine)
	}
	e.hs.fail = true
	if rec, _ := e.join(out.Session.ID, "device-ST01"); rec.Code != http.StatusBadGateway {
		t.Fatalf("headscale down: %d", rec.Code)
	}

	off := newEnv(t)
	for _, p := range []string{"/v1/access/station-sessions", "/v1/access/station-sessions/ss-1/end"} {
		if rec := off.call("POST", p, "admin-token-1", body("reason", stationReason)); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("not configured %s: %d", p, rec.Code)
		}
	}
}

func TestSweepCleansUpExpiredSessions(t *testing.T) {
	e := newStationEnv(t)
	out, _ := e.open(t, 5)
	ss := out.Session
	if rec, _ := e.join(ss.ID, "device-ST01"); rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	e.hs.nodes["3"] = "1"
	e.svc.Sweep(t.Context())
	if e.dev.desired["ST01"] == nil || len(e.hs.deleted) != 0 {
		t.Fatal("swept an active session")
	}

	e.svc.Now = func() time.Time { return ss.Until.Add(time.Second) }
	if rec, _ := e.join(ss.ID, "device-ST01"); rec.Code != http.StatusConflict {
		t.Fatalf("join after until: %d", rec.Code)
	}
	if rec := e.call("POST", "/v1/access/station-sessions/"+ss.ID+"/end", "admin-token-1", nil); rec.Code != http.StatusConflict {
		t.Fatalf("end after until: %d", rec.Code)
	}
	e.hs.fail = true
	e.svc.Sweep(t.Context())
	if e.dev.desired["ST01"] != nil {
		t.Fatal("desired state not cleared")
	}
	e.hs.fail = false
	e.svc.Sweep(t.Context())
	if len(e.hs.deleted) != 1 || e.hs.deleted[0] != "3" {
		t.Fatalf("nodes deleted %v", e.hs.deleted)
	}
	got, _ := e.ss.GetSession(t.Context(), ss.ID)
	if got.CleanedAt == nil || got.EndedAt != nil || got.withState(e.svc.now()).State != SessionExpired {
		t.Fatalf("session %+v", got)
	}
	puts := len(e.dev.puts)
	e.svc.Sweep(t.Context())
	if len(e.dev.puts) != puts {
		t.Fatal("swept a cleaned session again")
	}
	if g, _ := e.store.Get(t.Context(), ss.GrantID); g.RevokedAt != nil {
		t.Fatal("an expired session's grant was revoked")
	}

	e.svc.Now = nil
	if _, err := e.ss.EndSession(t.Context(), ss.ID, "x", time.Now()); err != nil {
		t.Fatal(err)
	}
	next, _ := e.open(t, 5)
	e.dev.desired["ST01"] = &wire.RemoteAccessRequest{SessionID: next.Session.ID, Until: next.Session.Until}
	if err := e.svc.cleanup(t.Context(), got); err != nil || e.dev.desired["ST01"] == nil {
		t.Fatalf("cleaning an old session cleared the next one's desired state: %v", err)
	}
}

func TestRevokingAStationGrantEndsItsSession(t *testing.T) {
	e := newStationEnv(t)
	out, _ := e.open(t, 10)
	if rec := e.call("POST", "/v1/access/grants/"+out.Grant.ID+"/revoke", "admin-token-1", nil); rec.Code != 200 {
		t.Fatal(rec.Code, rec.Body)
	}
	got, _ := e.ss.GetSession(t.Context(), out.Session.ID)
	if got.EndedAt == nil || e.dev.desired["ST01"] != nil {
		t.Fatalf("session %+v, desired %+v", got, e.dev.desired["ST01"])
	}
	var g struct{ Grants []Grant }
	rec := e.call("GET", "/v1/access/grants?target=station:ST01", "admin-token-1", nil)
	json.Unmarshal(rec.Body.Bytes(), &g)
	if len(g.Grants) != 1 || g.Grants[0].Principal != "kalstation" {
		t.Fatalf("grants: %s", rec.Body)
	}
}

func TestStationHostname(t *testing.T) {
	for in, want := range map[string]string{"ST01": "station-st01", "lab_2.b": "station-lab-2-b", "-X-": "station-x"} {
		if got := StationHostname(in); got != want {
			t.Errorf("%s: %s", in, got)
		}
	}
}
