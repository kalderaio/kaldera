package iam

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/auth/stepuptest"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

func TestDelegationExpiry(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	sub := now.Add(time.Hour).Unix()
	for _, c := range []struct {
		name string
		ttl  time.Duration
		sub  int64
		want time.Duration
	}{
		{"default", 0, sub, DelegateDefaultTTL},
		{"at most 15 minutes", 2 * time.Hour, sub, DelegateMaxTTL},
		{"at least a minute", time.Second, sub, time.Minute},
		{"never past the subject token", 10 * time.Minute, now.Add(2 * time.Minute).Unix(), 2 * time.Minute},
	} {
		exp, err := delegationExpiry(now, c.ttl, c.sub)
		if err != nil || exp.Sub(now) != c.want {
			t.Errorf("%s: %v %v", c.name, exp.Sub(now), err)
		}
	}
	for _, s := range []int64{0, now.Unix(), now.Add(-time.Minute).Unix()} {
		if _, err := delegationExpiry(now, 0, s); !errors.Is(err, ErrSubjectToken) {
			t.Errorf("subject expiring at %d: %v", s, err)
		}
	}
}

// unitService is IAM without a database: enough for what is refused before one is read.
func unitService(t *testing.T, tuples ...authz.Tuple) *Service {
	t.Helper()
	s := &Service{now: time.Now, limits: newLimiter(), authz: authztest.New(t, tuples...),
		keys: signedtoken.KeySet{Public: signedtokentest.PublicKeys()}}
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	if err := s.ConfigureMFA(MFAConfig{Key: key}); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestDelegationRefusesWrongCallersAndSubjects(t *testing.T) {
	s := unitService(t, authz.Tuple{User: "service:assistant", Relation: "delegator", Object: "app:assistant"})
	ctx := context.Background()
	now := time.Now()
	sign := func(c signedtoken.Claims) string {
		c.ExpiresAt = now.Add(time.Hour).Unix()
		return signedtokentest.Sign(t, c, now)
	}
	svc := signedtoken.Claims{Subject: "assistant", Kind: signedtoken.KindService, ID: "st-1"}
	exchanged := sign(signedtoken.Claims{Subject: "ana@x.test", Kind: signedtoken.KindExchange, Audience: "assistant",
		AMR: []string{"pwd", auth.AMRMFA}, AuthTime: now.Unix()})
	for name, c := range map[string]struct {
		caller  signedtoken.Claims
		subject string
		want    error
	}{
		"a person":                {signedtoken.Claims{Subject: "ana@x.test", Kind: signedtoken.KindUser}, exchanged, ErrNotDelegator},
		"a static or unrecorded":  {signedtoken.Claims{Subject: "assistant", Kind: signedtoken.KindService}, exchanged, ErrNotDelegator},
		"a device":                {signedtoken.Claims{Subject: "ST01", Kind: signedtoken.KindDevice, ID: "st-2"}, exchanged, ErrNotDelegator},
		"a service without grant": {signedtoken.Claims{Subject: "planner", Kind: signedtoken.KindService, ID: "st-3"}, exchanged, ErrNotDelegator},
		"a sign-in token":         {svc, sign(signedtoken.Claims{Subject: "ana@x.test", Kind: signedtoken.KindUser}), ErrSubjectToken},
		"a delegated token":       {svc, stepuptest.Delegated(t, "ana@x.test", "assistant"), ErrSubjectToken},
		"a service token":         {svc, sign(signedtoken.Claims{Subject: "assistant", Kind: signedtoken.KindService, ID: "st-1"}), ErrSubjectToken},
		"garbage":                 {svc, "not.a.token", ErrSubjectToken},
		"an app the grant misses": {svc, sign(signedtoken.Claims{Subject: "ana@x.test", Kind: signedtoken.KindExchange, Audience: "picker"}), ErrNotDelegator},
		"an expired exchange":     {svc, signedtokentest.Sign(t, signedtoken.Claims{Subject: "ana@x.test", Kind: signedtoken.KindExchange, Audience: "assistant", ExpiresAt: now.Add(-time.Minute).Unix()}, now.Add(-time.Hour)), ErrSubjectToken},
	} {
		if _, err := s.DelegateToken(ctx, c.caller, c.subject, 0); !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", name, err, c.want)
		}
	}
}

// delegated is a token for the administrator's session, held by the assistant.
func (e *settingsEnv) delegated() string {
	e.t.Helper()
	c, err := e.svc.Verify(e.admin)
	if err != nil {
		e.t.Fatal(err)
	}
	now := e.svc.now()
	tok, err := e.svc.sign(signedtoken.Claims{Subject: c.Subject, Kind: signedtoken.KindDelegated, Audience: "assistant",
		Actor: "service:assistant", Session: c.Session, ExpiresAt: now.Add(5 * time.Minute).Unix()}, now)
	if err != nil {
		e.t.Fatal(err)
	}
	return tok
}

// stepUp are the routes whose handlers ask for a recent second factor: always, or for some bodies (members of a group,
// bindings of a new user, a change of the second-factor policy), or for a person's own factors once they have one.
var stepUp = []string{
	"PUT /v1/bindings", "DELETE /v1/bindings", "POST /v1/presets/{id}/apply",
	"POST /v1/groups", "PUT /v1/groups/{id}", "PUT /v1/groups/{id}/members",
	"POST /v1/users", "PUT /v1/users/{email}", "POST /v1/users/{email}/password/reset", "PUT /v1/me/password", "DELETE /v1/users/{email}/mfa", "PUT /v1/settings",
	"POST /v1/me/mfa/passkeys/options", "POST /v1/me/mfa/passkeys", "DELETE /v1/me/mfa/passkeys/{id}",
	"POST /v1/me/mfa/totp/options", "POST /v1/me/mfa/totp", "DELETE /v1/me/mfa/totp", "POST /v1/me/mfa/recovery-codes",
}

// Every IAM step-up route refuses a delegated token, even one traded for a sign-in with a fresh second factor:
// those that step up first with mfa_required, the rest because IAM is never managed with an app's token and second
// factors are a signed-in person's own.
func TestStepUpRoutesRefuseDelegatedTokens(t *testing.T) {
	stepuptest.Match(t, "iam", stepUp)
	e := newSettingsEnv(t)
	if err := e.svc.ConfigureMFA(MFAConfig{Key: make([]byte, 32)}); err != nil {
		t.Fatal(err)
	}
	tok := e.delegated()
	bodies := map[string]any{
		"POST /v1/groups":             map[string]any{"id": "g1", "members": []map[string]any{{"user": "ana@x.test"}}},
		"PUT /v1/groups/{id}":         map[string]any{"members": []map[string]any{{"user": "ana@x.test"}}},
		"POST /v1/users":              map[string]any{"email": "ana@x.test", "bindings": []map[string]any{{"resource": platformName, "role": "admin"}}},
		"PUT /v1/users/{email}":       map[string]any{"disabled": false},
		"PUT /v1/settings":            map[string]any{"version": 1, "settings": map[string]any{"security": map[string]any{"mfa": "required"}}},
		"PUT /v1/bindings":            map[string]any{"bindings": []map[string]any{{"resource": platformName, "role": "admin", "principal": "user:eve@x.test"}}},
		"DELETE /v1/bindings":         map[string]any{"bindings": []map[string]any{{"resource": platformName, "role": "admin", "principal": "user:eve@x.test"}}},
		"POST /v1/presets/{id}/apply": map[string]any{"principal": "user:eve@x.test", "resources": []string{platformName}},
	}
	stepsUpFirst := map[string]bool{"PUT /v1/bindings": true, "DELETE /v1/bindings": true, "POST /v1/presets/{id}/apply": true,
		"PUT /v1/groups/{id}/members": true}
	for _, route := range stepUp {
		method, path, _ := strings.Cut(route, " ")
		path = strings.NewReplacer("{id}", "x", "{email}", "eve@x.test").Replace(path)
		var body bytes.Buffer
		_ = json.NewEncoder(&body).Encode(bodies[route])
		req, _ := http.NewRequest(method, e.srv.URL+path, &body)
		req.Header.Set("Authorization", "Bearer "+tok)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var b bytes.Buffer
		_, _ = b.ReadFrom(res.Body)
		res.Body.Close()
		if res.StatusCode != http.StatusForbidden {
			t.Errorf("%s with a delegated token: %d %s", route, res.StatusCode, b.String())
		}
		if stepsUpFirst[route] && !stepuptest.IsStepUp(res.StatusCode, b.Bytes()) {
			t.Errorf("%s did not answer mfa_required: %s", route, b.String())
		}
	}
}

// Without second factors configured IAM asks for none, but still refuses a delegated token.
func TestRecentMFARefusesDelegatedWithoutMFAConfigured(t *testing.T) {
	e := newSettingsEnv(t)
	r := httptest.NewRequest("PUT", "/v1/bindings", nil)
	r.Header.Set("Authorization", "Bearer "+e.delegated())
	w := httptest.NewRecorder()
	if e.svc.recentMFA(w, r) || !stepuptest.IsStepUp(w.Code, w.Body.Bytes()) {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
}

// TestDelegateToken runs the whole exchange against PostgreSQL (TEST_POSTGRES_URL).
func TestDelegateToken(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	if err := e.svc.authz.Write(ctx, []authz.Tuple{{User: "service:assistant", Relation: "delegator", Object: "app:picker"}}, nil); err != nil {
		t.Fatal(err)
	}
	_, got := e.do("POST", "/v1/tokens:exchange", e.admin, map[string]any{"audience": "picker"})
	picker, _ := got["token"].(string)
	issue := func(name string) string {
		_, got := e.do("POST", "/v1/service-tokens", e.admin, map[string]any{"subject": name, "kind": "service", "ttl_hours": 1})
		return got["token"].(string)
	}
	assistant, planner := issue("assistant"), issue("planner")

	if code, got := e.do("POST", "/v1/tokens:delegate", planner, map[string]any{"subject_token": picker}); code != 403 || got["code"] != "not_delegator" {
		t.Errorf("a service without the grant: %d %v", code, got)
	}
	if code, got := e.do("POST", "/v1/tokens:delegate", e.admin, map[string]any{"subject_token": picker}); code != 403 || got["code"] != "not_delegator" {
		t.Errorf("a person: %d %v", code, got)
	}
	if code, got := e.do("POST", "/v1/tokens:delegate", assistant, map[string]any{"subject_token": e.admin}); code != 403 || got["code"] != "subject_token_invalid" {
		t.Errorf("a sign-in token as the subject: %d %v", code, got)
	}
	code, got := e.do("POST", "/v1/tokens:delegate", assistant, map[string]any{"subject_token": picker, "ttl_seconds": 3600})
	if code != 200 || got["principal"] != "user:admin@x.test" || got["actor"] != "service:assistant" || got["audience"] != "picker" {
		t.Fatalf("delegate: %d %v", code, got)
	}
	tok := got["token"].(string)
	c, err := e.svc.Verify(tok)
	if err != nil || c.Kind != signedtoken.KindDelegated || c.Actor != "service:assistant" || c.AMR != nil || c.AuthTime != 0 ||
		time.Until(time.Unix(c.ExpiresAt, 0)) > DelegateMaxTTL || !strings.HasPrefix(c.ID, "dt-") {
		t.Fatalf("claims %+v %v", c, err)
	}
	if code, me := e.do("GET", "/v1/me", tok, nil); code != 200 || me["principal"] != "user:admin@x.test" || me["actor"] != "service:assistant" || me["kind"] != "delegated" {
		t.Errorf("me: %d %v", code, me)
	}
	for _, r := range []struct{ method, path string }{{"POST", "/v1/tokens:exchange"}, {"POST", "/v1/tokens:delegate"}, {"GET", "/v1/users"}, {"POST", "/v1/auth/refresh"}} {
		body := map[string]any{"audience": "picker", "subject_token": tok}
		if code, _ := e.do(r.method, r.path, tok, body); code != 401 && code != 403 {
			t.Errorf("%s %s with a delegated token: %d", r.method, r.path, code)
		}
	}
	page, err := e.svc.AuditPaged(ctx, AuditQuery{Limit: 10, Via: principalName("service:assistant")})
	if err != nil || len(page.Events) != 1 || page.Events[0].Action != "token.delegate" || page.Events[0].Actor != principalName("user:admin@x.test") {
		t.Errorf("audit: %+v %v", page, err)
	}

	list, _ := e.svc.ServiceTokens(ctx)
	for _, st := range list {
		if st.Principal == "service:assistant" {
			if err := e.svc.RevokeServiceToken(ctx, "admin@x.test", st.ID); err != nil {
				t.Fatal(err)
			}
		}
	}
	if code, got := e.do("POST", "/v1/tokens:delegate", assistant, map[string]any{"subject_token": picker}); code != 403 || got["code"] != "not_delegator" {
		t.Errorf("a revoked service token: %d %v", code, got)
	}

	caller, err := e.svc.Verify(issue("assistant"))
	if err != nil {
		t.Fatal(err)
	}
	if err := e.svc.EndSessions(ctx, "user:admin@x.test", "admin@x.test", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.DelegateToken(ctx, caller, picker, 0); !errors.Is(err, ErrSubjectToken) {
		t.Errorf("a token of an ended session was traded: %v", err)
	}
}
