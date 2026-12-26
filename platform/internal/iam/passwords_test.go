package iam

import (
	"context"
	"regexp"
	"strings"
	"testing"
	"time"
)

const (
	viewerPath = "/v1/users/viewer@x.test"
	ownPW      = "a password of my own"
)

func (e *settingsEnv) signIn(email, pw string) (int, map[string]any) {
	e.t.Helper()
	return e.do("POST", "/v1/auth/login", "", map[string]any{"email": email, "password": pw})
}

func (e *settingsEnv) works(token string) bool {
	e.t.Helper()
	code, _ := e.do("GET", "/v1/me", token, nil)
	return code == 200
}

func (e *settingsEnv) trail(action string) []string {
	e.t.Helper()
	p, err := e.svc.AuditPaged(context.Background(), AuditQuery{Limit: 50, Action: action})
	if err != nil {
		e.t.Fatal(err)
	}
	var out []string
	for _, ev := range p.Events {
		out = append(out, ev.Actor[strings.LastIndex(ev.Actor, "/")+1:]+" "+ev.Detail)
	}
	return out
}

func TestDisableAccount(t *testing.T) {
	e := newSettingsEnv(t)
	set := func(path string, off bool) (int, map[string]any) {
		return e.do("PUT", path, e.admin, map[string]any{"disabled": off})
	}
	if code, _ := e.do("PUT", viewerPath, e.viewr, map[string]any{"disabled": true}); code != 403 {
		t.Fatal("a viewer disabled an account", code)
	}
	if code, _ := set("/v1/users/admin@x.test", true); code != 400 {
		t.Fatal("an administrator locked themselves out", code)
	}
	if code, u := set(viewerPath, true); code != 200 || u["disabled"] != true {
		t.Fatal(code, u)
	}
	if e.works(e.viewr) {
		t.Fatal("still signed in")
	}
	if code, _ := e.signIn("viewer@x.test", "viewer-password-123"); code != 401 {
		t.Fatal("signed in to a disabled account", code)
	}
	set(viewerPath, true)
	if code, u := set(viewerPath, false); code != 200 || u["disabled"] != false {
		t.Fatal(code, u)
	}
	if e.works(e.viewr) {
		t.Fatal("enabling brought an old session back")
	}
	if code, _ := e.signIn("viewer@x.test", "viewer-password-123"); code != 200 {
		t.Fatal(code)
	}
	if got := strings.Join(append(e.trail("user.disable"), e.trail("user.enable")...), "|"); got != "admin@x.test sessions=1|admin@x.test " {
		t.Fatal(got)
	}

	// Giving access back needs the administrator's second factor; taking it away does not.
	if err := e.svc.ConfigureMFA(MFAConfig{Key: make([]byte, 32)}); err != nil {
		t.Fatal(err)
	}
	if code, _ := set(viewerPath, true); code != 200 {
		t.Fatal("disabling waits for a second factor", code)
	}
	if code, got := set(viewerPath, false); code != 403 || got["code"] != "mfa_required" {
		t.Fatal(code, got)
	}
	if code, got := e.do("POST", viewerPath+"/password/reset", e.admin, nil); code != 403 || got["code"] != "mfa_required" {
		t.Fatal(code, got)
	}
}

func TestPasswordReset(t *testing.T) {
	e := newSettingsEnv(t)
	reset := func() string {
		t.Helper()
		code, got := e.do("POST", viewerPath+"/password/reset", e.admin, nil)
		pw, _ := got["password"].(string)
		if code != 200 || !regexp.MustCompile(`^([a-z0-9]{4}-){3}[a-z0-9]{4}$`).MatchString(pw) {
			t.Fatal(code, got)
		}
		return pw
	}
	replace := func(ticket, pw string) (int, map[string]any) {
		return e.do("POST", "/v1/auth/password", "", map[string]any{"ticket": ticket, "password": pw})
	}
	step := func(pw string) string {
		t.Helper()
		code, got := e.signIn("viewer@x.test", pw)
		if code != 200 || got["mfa"] != "password" || got["token"] != nil {
			t.Fatal(code, got)
		}
		return got["ticket"].(string)
	}
	for path, want := range map[string]int{"/v1/users/admin@x.test": 400, "/v1/users/nobody@x.test": 404} {
		if code, got := e.do("POST", path+"/password/reset", e.admin, nil); code != want || got["password"] != nil {
			t.Fatal(path, code)
		}
	}
	if code, _ := e.do("POST", viewerPath+"/password/reset", e.viewr, nil); code != 403 {
		t.Fatal(code)
	}

	for range maxFailuresPerKey { // someone is guessing: the reset must work all the same
		e.signIn("viewer@x.test", "wrong")
	}
	first := reset()
	if e.works(e.viewr) {
		t.Fatal("still signed in after a reset")
	}
	if code, _ := e.signIn("viewer@x.test", "viewer-password-123"); code != 401 {
		t.Fatal("the old password still works", code)
	}
	old := step(first)
	temp := reset()
	if code, _ := replace(old, ownPW); code != 401 {
		t.Fatal("a ticket survived the next reset", code)
	}
	ticket := step(temp)
	for _, path := range []string{"/v1/auth/mfa/challenge", "/v1/me/mfa/totp/options"} {
		if err := e.svc.ConfigureMFA(MFAConfig{Key: make([]byte, 32)}); err != nil {
			t.Fatal(err)
		}
		if code, _ := e.do("POST", path, "", map[string]any{"ticket": ticket}); code != 401 {
			t.Fatal("the ticket opens more than the password step", path, code)
		}
		e.svc.mfa = nil
	}
	for _, pw := range []string{temp, "short", strings.Repeat("x", 73)} {
		if code, _ := replace(ticket, pw); code != 400 {
			t.Fatal(pw, code)
		}
	}
	code, got := replace(ticket, ownPW)
	if tok, _ := got["token"].(string); code != 200 || !e.works(tok) {
		t.Fatal(code, got)
	}
	if code, _ := replace(ticket, "yet another password"); code != 401 {
		t.Fatal("a ticket worked twice", code)
	}
	if code, _ := e.signIn("viewer@x.test", temp); code != 401 {
		t.Fatal("the temporary password still works", code)
	}
	if code, got := e.signIn("viewer@x.test", ownPW); code != 200 || got["token"] == nil {
		t.Fatal(code, got)
	}

	temp = reset()
	late := time.Now().Add(TemporaryPasswordTTL + time.Minute)
	e.svc.now = func() time.Time { return late }
	if code, got := e.signIn("viewer@x.test", temp); code != 403 || got["code"] != "temporary_password_expired" {
		t.Fatal(code, got)
	}
	e.svc.now = time.Now
	if tr := e.trail("password.*"); len(tr) != 4 || !strings.HasPrefix(tr[1], "viewer@x.test replaces=temporary from=") || !strings.HasPrefix(tr[3], "admin@x.test until=") || !strings.HasSuffix(tr[3], "sessions=1") {
		t.Fatalf("%q", tr)
	}
	for _, l := range e.trail("") {
		if strings.Contains(l, temp) || strings.Contains(l, ownPW) {
			t.Fatal("a password is in the audit trail")
		}
	}
}

// With a second factor enrolled, a temporary password never gets past it.
func TestTemporaryPasswordKeepsTheSecondFactor(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	if err := e.svc.ConfigureMFA(MFAConfig{Key: make([]byte, 32)}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.db.Exec(ctx, `INSERT INTO user_totp (user_id, secret_sealed) SELECT id, 'x' FROM users WHERE email = 'viewer@x.test'`); err != nil {
		t.Fatal(err)
	}
	pw, _, err := e.svc.ResetPassword(ctx, "user:admin@x.test", "viewer@x.test")
	if err != nil {
		t.Fatal(err)
	}
	_, got := e.signIn("viewer@x.test", pw)
	code, got := e.do("POST", "/v1/auth/password", "", map[string]any{"ticket": got["ticket"], "password": ownPW})
	if code != 200 || got["mfa"] != "verify" || got["token"] != nil {
		t.Fatal(code, got)
	}
}

func TestChangeOwnPassword(t *testing.T) {
	e := newSettingsEnv(t)
	other := e.login("viewer@x.test", "viewer-password-123")
	change := func(current, pw string) (int, map[string]any) {
		return e.do("PUT", "/v1/me/password", e.viewr, map[string]any{"current_password": current, "password": pw})
	}
	if code, got := change("wrong", ownPW); code != 403 || got["code"] != "wrong_password" {
		t.Fatal(code, got)
	}
	for _, pw := range []string{"viewer-password-123", "short"} {
		if code, _ := change("viewer-password-123", pw); code != 400 {
			t.Fatal(pw, code)
		}
	}
	if code, _ := change("viewer-password-123", ownPW); code != 204 || !e.works(e.viewr) || e.works(other) {
		t.Fatal("this session must go on and the others end", code)
	}
	if code, _ := e.signIn("viewer@x.test", ownPW); code != 200 {
		t.Fatal(code)
	}
	for range maxFailuresPerKey {
		change("wrong", "some other password")
	}
	if code, _ := change(ownPW, "some other password"); code != 429 {
		t.Fatal("guessing the current password is not throttled", code)
	}
}

func TestNewAccountGetsATemporaryPassword(t *testing.T) {
	e := newSettingsEnv(t)
	if code, _ := e.do("POST", "/v1/users", e.admin, map[string]any{"email": "ana@x.test", "password": "chosen-by-the-admin"}); code != 400 {
		t.Fatal("an administrator chose a password", code)
	}
	code, made := e.do("POST", "/v1/users", e.admin, map[string]any{"email": "Ana@x.test"})
	pw, _ := made["password"].(string)
	until, err := time.Parse(time.RFC3339, made["password_expires_at"].(string))
	if left := time.Until(until); code != 201 || pw == "" || err != nil || left > TemporaryPasswordTTL || left < TemporaryPasswordTTL-time.Minute {
		t.Fatal(code, made["password_expires_at"], err)
	}
	code, got := e.signIn("ana@x.test", pw)
	if code != 200 || got["mfa"] != "password" || got["token"] != nil {
		t.Fatal(code, got)
	}
	code, got = e.do("POST", "/v1/auth/password", "", map[string]any{"ticket": got["ticket"], "password": ownPW})
	if tok, _ := got["token"].(string); code != 200 || !e.works(tok) {
		t.Fatal(code, got)
	}
	if code, got := e.do("POST", "/v1/users", e.admin, map[string]any{"email": "ana@x.test"}); code != 409 || got["password"] != nil {
		t.Fatal(code)
	}
	if code, _ := e.signIn("ana@x.test", ownPW); code != 200 {
		t.Fatal("a refused second account changed the first", code)
	}
}
