package access

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

func edKey(t *testing.T) (ssh.PublicKey, string) {
	t.Helper()
	pub, _, _ := ed25519.GenerateKey(rand.Reader)
	k, _ := ssh.NewPublicKey(pub)
	return k, strings.TrimSpace(string(ssh.MarshalAuthorizedKey(k))) + " ops@laptop"
}

func TestParsePublicKey(t *testing.T) {
	k, line := edKey(t)
	got, fp, err := ParsePublicKey("  " + line + "\n")
	if err != nil || !bytes.Equal(got.Marshal(), k.Marshal()) || fp != ssh.FingerprintSHA256(k) || !strings.HasPrefix(fp, "SHA256:") {
		t.Fatalf("ed25519: %v %s", err, fp)
	}
	rsaKey, _ := rsa.GenerateKey(rand.Reader, 2048)
	rsaPub, _ := ssh.NewPublicKey(&rsaKey.PublicKey)
	ecKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	ecPub, _ := ssh.NewPublicKey(&ecKey.PublicKey)
	ca := testCA(t)
	cert := testCert(t, ca, 1, "x")
	bad := map[string]string{
		"empty":     "",
		"garbage":   "hello world",
		"rsa":       string(ssh.MarshalAuthorizedKey(rsaPub)),
		"ecdsa":     string(ssh.MarshalAuthorizedKey(ecPub)),
		"cert":      string(ssh.MarshalAuthorizedKey(cert)),
		"options":   `command="/bin/sh" ` + line,
		"two keys":  line + "\n" + line,
		"private":   "-----BEGIN OPENSSH PRIVATE KEY-----",
		"truncated": line[:40],
	}
	for name, v := range bad {
		if _, _, err := ParsePublicKey(v); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestBounds(t *testing.T) {
	for _, r := range []string{"", "short", "       x       ", strings.Repeat("a", 501)} {
		if _, err := CheckReason(r); err == nil {
			t.Errorf("reason %q accepted", r)
		}
	}
	for _, r := range []string{"12345678", strings.Repeat("é", 500)} {
		if _, err := CheckReason(r); err != nil {
			t.Errorf("reason of %d characters refused", len([]rune(r)))
		}
	}
	for m, want := range map[int]int{0: 60, 15: 15, 480: 480} {
		if got, err := CheckMinutes(m); err != nil || got != want {
			t.Errorf("minutes %d: %d %v", m, got, err)
		}
	}
	for _, m := range []int{-1, 14, 481} {
		if _, err := CheckMinutes(m); err == nil {
			t.Errorf("minutes %d accepted", m)
		}
	}
}

// fakeBao is OpenBao's AppRole login and SSH signer, enough to check what the service sends.
type fakeBao struct {
	t       *testing.T
	ca      ssh.Signer
	hostCA  ssh.PublicKey
	mu      sync.Mutex
	signed  []map[string]any
	logins  int
	serial  uint64
	refuse  bool // answer 403 to the next sign
	tamper  func(*ssh.Certificate)
	nextKey []byte
}

func (f *fakeBao) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch r.URL.Path {
	case "/v1/sys/health":
		w.WriteHeader(http.StatusOK)
	case "/v1/auth/approle/login":
		var in map[string]string
		json.NewDecoder(r.Body).Decode(&in)
		if in["role_id"] != "role" || in["secret_id"] != "secret" {
			http.Error(w, `{"errors":["invalid role or secret ID"]}`, http.StatusBadRequest)
			return
		}
		f.logins++
		json.NewEncoder(w).Encode(map[string]any{"auth": map[string]any{"client_token": "tok-" + string(rune('0'+f.logins)), "lease_duration": 3600, "renewable": true}})
	case "/v1/ssh-host-signer/public_key":
		w.Write(ssh.MarshalAuthorizedKey(f.hostCA))
	case "/v1/ssh-client-signer/sign/platform-admin", "/v1/ssh-client-signer/sign/station-admin":
		if !strings.HasPrefix(r.Header.Get("X-Vault-Token"), "tok-") {
			http.Error(w, `{"errors":["permission denied"]}`, http.StatusForbidden)
			return
		}
		if f.refuse {
			f.refuse = false
			http.Error(w, `{"errors":["permission denied"]}`, http.StatusForbidden)
			return
		}
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		if err := json.Unmarshal(raw, &body); err != nil {
			f.t.Errorf("sign body: %v", err)
		}
		body["role"] = strings.TrimPrefix(r.URL.Path, "/v1/ssh-client-signer/sign/")
		f.signed = append(f.signed, body)
		pub, _, _, _, err := ssh.ParseAuthorizedKey([]byte(body["public_key"].(string)))
		if err != nil {
			http.Error(w, `{"errors":["bad key"]}`, http.StatusBadRequest)
			return
		}
		ttl, _ := time.ParseDuration(body["ttl"].(string))
		f.serial++
		c := &ssh.Certificate{Key: pub, Serial: 0xab00000000000000 + f.serial, CertType: ssh.UserCert, KeyId: body["key_id"].(string),
			ValidPrincipals: []string{body["valid_principals"].(string)}, ValidAfter: uint64(time.Now().Add(-30 * time.Second).Unix()),
			ValidBefore: uint64(time.Now().Add(ttl).Unix()), Permissions: ssh.Permissions{Extensions: map[string]string{}}}
		for k := range body["extensions"].(map[string]any) {
			c.Extensions[k] = ""
		}
		if f.tamper != nil {
			f.tamper(c)
		}
		c.SignCert(rand.Reader, f.ca)
		json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"serial_number": "x", "signed_key": string(ssh.MarshalAuthorizedKey(c))}})
	default:
		http.NotFound(w, r)
	}
}

type env struct {
	svc   *Service
	bao   *fakeBao
	h     http.Handler
	store *FileStore
	now   time.Time
}

func newEnv(t *testing.T) *env {
	t.Helper()
	dir := t.TempDir()
	tokens := `[{"token":"admin-token-1","principal":"user:ops"},{"token":"viewer-token-1","principal":"user:viewer"},` +
		`{"token":"device-ST01","principal":"device:ST01"},{"token":"device-ST02","principal":"device:ST02"}]`
	os.WriteFile(filepath.Join(dir, "tokens.json"), []byte(tokens), 0o600)
	a, err := auth.Load(filepath.Join(dir, "tokens.json"), signedtokentest.WritePublicKeys(t, dir))
	if err != nil {
		t.Fatal(err)
	}
	host := testCA(t)
	f := &fakeBao{t: t, ca: testCA(t), hostCA: host.PublicKey()}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	store := &FileStore{Path: filepath.Join(dir, "grants.json")}
	az := authztest.New(t,
		authz.Tuple{User: "user:ops", Relation: "admin", Object: authz.Platform},
		authz.Tuple{User: "user:ops@example.org", Relation: "admin", Object: authz.Platform},
		authz.Tuple{User: "user:viewer", Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: authz.Platform, Relation: "parent", Object: "station:ST01"},
		authz.Tuple{User: authz.Platform, Relation: "parent", Object: "station:ST02"},
		authz.Tuple{User: authz.Platform, Relation: "parent", Object: "station:ST99"},
		authz.Tuple{User: "device:ST01", Relation: "device", Object: "station:ST01"},
		authz.Tuple{User: "device:ST02", Relation: "device", Object: "station:ST02"},
	)
	svc := &Service{
		Store: store, Auth: a, Authz: az, AllowStaticTokens: true,
		Bao: &Bao{URL: srv.URL, SSHMount: "ssh-client-signer", SSHRole: "platform-admin", HostMount: "ssh-host-signer",
			RoleID: "role", SecretID: "secret", HTTP: srv.Client()},
		Targets: []Target{{Name: targetName(DefaultTarget), ID: DefaultTarget, Label: "Platform servers", Hosts: []string{"core-1.kal.internal"}}},
	}
	if err := svc.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	svc.Routes(mux)
	return &env{svc: svc, bao: f, h: mux, store: store}
}

func (e *env) call(method, path, token string, body any) *httptest.ResponseRecorder {
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rd)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	return rec
}

// userToken is a person's sign-in with a second factor just now, as certificates need.
func userToken(t *testing.T, subject string, issued time.Time) string {
	t.Helper()
	return signedtokentest.Sign(t, signedtoken.Claims{Subject: subject, Kind: "user", ExpiresAt: issued.Add(8 * time.Hour).Unix(),
		AMR: []string{"pwd", "mfa", "hwk"}, AuthTime: time.Now().Unix()}, issued)
}

func passwordOnlyToken(t *testing.T, subject string, issued time.Time) string {
	t.Helper()
	return signedtokentest.Sign(t, signedtoken.Claims{Subject: subject, Kind: "user", ExpiresAt: issued.Add(8 * time.Hour).Unix(), AMR: []string{"pwd"}, AuthTime: time.Now().Unix()}, issued)
}

const reason = "rotate the ingest disks on core-1"

func TestGrantSignsExactlyWhatIsFixed(t *testing.T) {
	e := newEnv(t)
	k, line := edKey(t)
	tok := userToken(t, "ops@example.org", time.Now().Add(-2*time.Minute))
	rec := e.call("POST", "/v1/access/ssh-certificates", tok, map[string]any{"target": DefaultTarget, "public_key": line, "reason": reason, "duration_minutes": 90})
	if rec.Code != http.StatusCreated {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	var out grantOutput
	json.Unmarshal(rec.Body.Bytes(), &out)
	g := out.Grant
	if len(e.bao.signed) != 1 {
		t.Fatalf("signed %d times", len(e.bao.signed))
	}
	want := map[string]any{
		"role":             "platform-admin",
		"public_key":       strings.TrimSpace(string(ssh.MarshalAuthorizedKey(k))),
		"valid_principals": "kaladmin",
		"ttl":              "5400s",
		"cert_type":        "user",
		"key_id":           "ops@example.org " + g.ID,
		"extensions":       map[string]any{"permit-pty": "", "permit-port-forwarding": ""},
	}
	if !reflect.DeepEqual(e.bao.signed[0], want) {
		t.Fatalf("sign request:\n got %v\nwant %v", e.bao.signed[0], want)
	}
	if g.Subject != "ops@example.org" || g.Target != DefaultTarget || g.Reason != reason || g.Fingerprint != ssh.FingerprintSHA256(k) ||
		g.Serial != "ab00000000000001" || g.Principal != Principal || g.RevokedAt != nil || !strings.HasPrefix(g.ID, "ag-") {
		t.Fatalf("grant: %+v", g)
	}
	if d := g.ExpiresAt.Sub(g.IssuedAt); d < 89*time.Minute || d > 91*time.Minute || !out.ExpiresAt.Equal(g.ExpiresAt) {
		t.Fatalf("validity %v", d)
	}
	cert, _, _, _, err := ssh.ParseAuthorizedKey([]byte(out.Certificate))
	if err != nil || cert.(*ssh.Certificate).KeyId != g.KeyID {
		t.Fatalf("certificate: %v", err)
	}
	if out.KnownHostsLine != "@cert-authority core-1.kal.internal "+strings.TrimSpace(string(ssh.MarshalAuthorizedKey(e.bao.hostCA))) {
		t.Fatalf("known_hosts: %q", out.KnownHostsLine)
	}
	if out.SSHCommand != "ssh -i ~/.ssh/id_ed25519 -o CertificateFile=~/.ssh/id_ed25519-cert.pub kaladmin@core-1.kal.internal" || out.Login != "kaladmin" {
		t.Fatalf("command: %q", out.SSHCommand)
	}
	stored, err := e.store.Get(context.Background(), g.ID)
	if err != nil || !reflect.DeepEqual(stored, g) {
		t.Fatalf("stored %+v %v", stored, err)
	}
	if raw, _ := os.ReadFile(e.store.Path); bytes.Contains(raw, []byte(out.Certificate[20:60])) || bytes.Contains(raw, k.Marshal()[20:]) {
		t.Fatal("the certificate or key was stored")
	}
}

func TestGrantRefusals(t *testing.T) {
	e := newEnv(t)
	_, line := edKey(t)
	ok := map[string]any{"public_key": line, "reason": reason}
	with := func(k string, v any) map[string]any {
		m := map[string]any{}
		for a, b := range ok {
			m[a] = b
		}
		m[k] = v
		return m
	}
	now := time.Now()
	cases := []struct {
		name  string
		token string
		body  any
		code  int
	}{
		{"no token", "", ok, 401},
		{"not admin", "viewer-token-1", ok, 403},
		{"admin user, not admin scope", userToken(t, "v@example.org", now), ok, 403},
		{"stale sign-in", userToken(t, "ops@example.org", now.Add(-16*time.Minute)), ok, 401},
		{"bad target", "admin-token-1", with("target", "stations"), 400},
		{"short reason", "admin-token-1", with("reason", "because"), 400},
		{"long duration", "admin-token-1", with("duration_minutes", 481), 400},
		{"short duration", "admin-token-1", with("duration_minutes", 10), 400},
		{"rsa key", "admin-token-1", with("public_key", "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ"), 400},
		{"unknown field", "admin-token-1", with("principal", "root"), 400},
	}
	for _, c := range cases {
		rec := e.call("POST", "/v1/access/ssh-certificates", c.token, c.body)
		if rec.Code != c.code {
			t.Errorf("%s: %d %s, want %d", c.name, rec.Code, rec.Body, c.code)
		}
	}
	if len(e.bao.signed) != 0 {
		t.Fatalf("signed %d refused requests", len(e.bao.signed))
	}
	stale := e.call("POST", "/v1/access/ssh-certificates", userToken(t, "ops@example.org", now.Add(-16*time.Minute)), ok)
	if !strings.Contains(stale.Header().Get("WWW-Authenticate"), "insufficient_user_authentication") {
		t.Fatal("stale sign-in not marked")
	}

	svc := &Service{Store: e.svc.Store, Bao: e.svc.Bao, Auth: e.svc.Auth, Targets: e.svc.Targets}
	mux := http.NewServeMux()
	svc.Routes(mux)
	e2 := &env{h: mux}
	if rec := e2.call("POST", "/v1/access/ssh-certificates", "admin-token-1", ok); rec.Code != 403 {
		t.Fatalf("static token in production: %d", rec.Code)
	}
}

func TestGrantRefusesATamperedCertificate(t *testing.T) {
	for name, tamper := range map[string]func(*ssh.Certificate){
		"principal": func(c *ssh.Certificate) { c.ValidPrincipals = []string{"root"} },
		"key id":    func(c *ssh.Certificate) { c.KeyId = "someone else" },
		"extension": func(c *ssh.Certificate) { c.Extensions["permit-agent-forwarding"] = "" },
		"lifetime":  func(c *ssh.Certificate) { c.ValidBefore = uint64(time.Now().Add(48 * time.Hour).Unix()) },
	} {
		e := newEnv(t)
		e.bao.tamper = tamper
		_, line := edKey(t)
		rec := e.call("POST", "/v1/access/ssh-certificates", "admin-token-1", map[string]any{"public_key": line, "reason": reason})
		gs, _ := e.store.List(context.Background(), Filter{}, time.Now())
		if rec.Code != http.StatusBadGateway || len(gs) != 0 || strings.Contains(rec.Body.String(), "ssh-ed25519-cert") {
			t.Errorf("%s: %d %s, %d grants", name, rec.Code, rec.Body, len(gs))
		}
	}
}

func TestAppRoleLogsInAgainWhenRefused(t *testing.T) {
	e := newEnv(t)
	_, line := edKey(t)
	body := map[string]any{"public_key": line, "reason": reason}
	if rec := e.call("POST", "/v1/access/ssh-certificates", "admin-token-1", body); rec.Code != 201 {
		t.Fatal(rec.Code, rec.Body)
	}
	e.bao.refuse = true
	if rec := e.call("POST", "/v1/access/ssh-certificates", "admin-token-1", body); rec.Code != 201 {
		t.Fatal(rec.Code, rec.Body)
	}
	if e.bao.logins != 2 {
		t.Fatalf("%d logins", e.bao.logins)
	}
	if err := e.svc.Bao.Ping(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestRevokeUpdatesTheList(t *testing.T) {
	e := newEnv(t)
	_, line := edKey(t)
	rec := e.call("POST", "/v1/access/ssh-certificates", "admin-token-1", map[string]any{"public_key": line, "reason": reason, "duration_minutes": 15})
	var out grantOutput
	json.Unmarshal(rec.Body.Bytes(), &out)
	other := e.call("POST", "/v1/access/ssh-certificates", "admin-token-1", map[string]any{"public_key": line, "reason": reason})
	var out2 grantOutput
	json.Unmarshal(other.Body.Bytes(), &out2)

	krl := e.call("GET", "/v1/access/revoked-keys", "", nil)
	if krl.Code != 200 || krl.Header().Get("Content-Type") != "application/octet-stream" || krl.Header().Get("ETag") == "" {
		t.Fatalf("revoked-keys: %d %v", krl.Code, krl.Header())
	}
	before := krl.Header().Get("ETag")

	if rec := e.call("POST", "/v1/access/grants/"+out.Grant.ID+"/revoke", "viewer-token-1", nil); rec.Code != 403 {
		t.Fatalf("viewer revoked: %d", rec.Code)
	}
	if rec := e.call("POST", "/v1/access/grants/ag-nope/revoke", "admin-token-1", nil); rec.Code != 404 {
		t.Fatalf("missing: %d", rec.Code)
	}
	rv := e.call("POST", "/v1/access/grants/"+out.Grant.ID+"/revoke", "admin-token-1", nil)
	var revoked struct{ Grant Grant }
	json.Unmarshal(rv.Body.Bytes(), &revoked)
	if rv.Code != 200 || revoked.Grant.RevokedAt == nil || revoked.Grant.RevokedBy != "ops" {
		t.Fatalf("revoke: %d %s", rv.Code, rv.Body)
	}
	again := e.call("POST", "/v1/access/grants/"+out.Grant.ID+"/revoke", "admin-token-1", nil)
	var again2 struct{ Grant Grant }
	json.Unmarshal(again.Body.Bytes(), &again2)
	if again.Code != 200 || !again2.Grant.RevokedAt.Equal(*revoked.Grant.RevokedAt) {
		t.Fatalf("second revoke: %d %s", again.Code, again.Body)
	}

	krl = e.call("GET", "/v1/access/revoked-keys", "", nil)
	if krl.Header().Get("ETag") == before {
		t.Fatal("the list did not change")
	}
	if !bytes.Contains(krl.Body.Bytes(), []byte(out.Grant.KeyID)) || bytes.Contains(krl.Body.Bytes(), []byte(out2.Grant.KeyID)) {
		t.Fatal("wrong key IDs on the list")
	}
	req := httptest.NewRequest("GET", "/v1/access/revoked-keys", nil)
	req.Header.Set("If-None-Match", krl.Header().Get("ETag"))
	cached := httptest.NewRecorder()
	e.h.ServeHTTP(cached, req)
	if cached.Code != http.StatusNotModified || cached.Body.Len() != 0 {
		t.Fatalf("If-None-Match: %d", cached.Code)
	}

	if keygen, err := exec.LookPath("ssh-keygen"); err == nil {
		dir := t.TempDir()
		os.WriteFile(filepath.Join(dir, "krl"), krl.Body.Bytes(), 0o600)
		for _, c := range []struct {
			cert    string
			revoked bool
		}{{out.Certificate, true}, {out2.Certificate, false}} {
			p := filepath.Join(dir, "c.pub")
			os.WriteFile(p, []byte(c.cert), 0o600)
			res, _ := exec.Command(keygen, "-Q", "-f", filepath.Join(dir, "krl"), p).CombinedOutput()
			if strings.Contains(string(res), "REVOKED") != c.revoked {
				t.Errorf("ssh-keygen: %s, want revoked=%v", res, c.revoked)
			}
		}
	}

	f := false
	active := e.call("GET", "/v1/access/grants?active=true", "admin-token-1", nil)
	var list struct{ Grants []Grant }
	json.Unmarshal(active.Body.Bytes(), &list)
	if len(list.Grants) != 1 || list.Grants[0].ID != out2.Grant.ID {
		t.Fatalf("active: %s", active.Body)
	}
	all, _ := e.store.List(context.Background(), Filter{Active: &f}, time.Now())
	if len(all) != 1 || all[0].ID != out.Grant.ID {
		t.Fatalf("inactive: %+v", all)
	}

	e.svc.Now = func() time.Time { return out2.Grant.ExpiresAt.Add(time.Second) }
	if rec := e.call("POST", "/v1/access/grants/"+out2.Grant.ID+"/revoke", "admin-token-1", nil); rec.Code != http.StatusConflict {
		t.Fatalf("expired: %d", rec.Code)
	}
}

func TestListAndTargets(t *testing.T) {
	e := newEnv(t)
	if rec := e.call("GET", "/v1/access/grants", "viewer-token-1", nil); rec.Code != 403 {
		t.Fatal(rec.Code)
	}
	if rec := e.call("GET", "/v1/access/grants?active=maybe", "admin-token-1", nil); rec.Code != 400 {
		t.Fatal(rec.Code)
	}
	rec := e.call("GET", "/v1/access/grants", "admin-token-1", nil)
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"grants":[]}` {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	rec = e.call("GET", "/v1/access/targets", "admin-token-1", nil)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"core-1.kal.internal"`) || !strings.Contains(rec.Body.String(), `"principal":"kaladmin"`) {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if rec := e.call("GET", "/v1/access/targets", "", nil); rec.Code != 401 {
		t.Fatal(rec.Code)
	}
}

func TestLoadTargets(t *testing.T) {
	ts, err := LoadTargets("", " a.internal, b.internal ,", "")
	if err != nil || len(ts) != 1 || ts[0].ID != DefaultTarget || !reflect.DeepEqual(ts[0].Hosts, []string{"a.internal", "b.internal"}) {
		t.Fatalf("%+v %v", ts, err)
	}
	if p := ts[0].KnownHostsPatterns(); p != "a.internal,b.internal" {
		t.Fatalf("patterns %q", p)
	}
	if _, err := LoadTargets("", "bad host;rm", ""); err == nil {
		t.Fatal("bad host accepted")
	}
	if _, err := LoadTargets("", "", "*.x"); err == nil {
		t.Fatal("bad domain accepted")
	}
	ts, _ = LoadTargets("", "node1.office.lan,core.lab.lan", "office.lan,ts.office.lan")
	if p := ts[0].KnownHostsPatterns(); p != "*.office.lan,*.ts.office.lan,core.lab.lan" {
		t.Fatalf("patterns %q", p)
	}
	if p := (Target{}).KnownHostsPatterns(); p != "*" {
		t.Fatalf("no hosts: %q", p)
	}
	p := filepath.Join(t.TempDir(), "t.json")
	os.WriteFile(p, []byte(`[{"id":"x"},{"id":"x"}]`), 0o600)
	if _, err := LoadTargets(p, "", ""); err == nil {
		t.Fatal("duplicate accepted")
	}
}

func TestCertificatesNeedARecentSecondFactor(t *testing.T) {
	e := newEnv(t)
	_, line := edKey(t)
	body := map[string]any{"target": DefaultTarget, "public_key": line, "reason": reason, "duration_minutes": 30}
	rec := e.call("POST", "/v1/access/ssh-certificates", passwordOnlyToken(t, "ops@example.org", time.Now()), body)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"mfa_required"`) {
		t.Fatalf("password only: %d %s", rec.Code, rec.Body)
	}
	if len(e.bao.signed) != 0 {
		t.Fatal("a certificate was signed without a second factor")
	}
}
