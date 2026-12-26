package iam

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

func TestSignInsAreInTheTrail(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	sessions := func() []string {
		t.Helper()
		p, err := e.svc.AuditPaged(ctx, AuditQuery{Limit: 100, Action: "session.*"})
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, ev := range slices.Backward(p.Events) {
			if ev.Detail == "method=password" {
				continue // the environment's own sign-ins, which come from nowhere
			}
			who, target := ev.Actor[strings.LastIndex(ev.Actor, "/")+1:], ev.Target[strings.LastIndex(ev.Target, "/")+1:]
			detail := strings.ReplaceAll(strings.ReplaceAll(ev.Detail, "127.0.0.1", "ip"), "::1", "ip")
			out = append(out, strings.Join([]string{ev.Action, who, target, detail}, " | "))
		}
		return out
	}
	login := func(email, pw string, want int) map[string]any {
		t.Helper()
		code, got := e.do("POST", "/v1/auth/login", "", map[string]any{"email": email, "password": pw})
		if code != want {
			t.Fatalf("%s: %d, want %d", email, code, want)
		}
		return got
	}

	login("viewer@x.test", "wrong", 401)
	login("viewer@x.test", "wrong", 401)
	tok := login("Viewer@x.test", "viewer-password-123", 200)["token"].(string)
	login("my-secret-password", "x", 401)
	if code, _ := e.do("POST", "/v1/auth/logout", tok, nil); code != 204 {
		t.Fatalf("sign-out: %d", code)
	}
	if code, _ := e.do("POST", "/v1/auth/logout", "", nil); code != 401 {
		t.Fatalf("sign-out without a token: %d", code)
	}
	want := []string{
		"session.failed | anonymous | viewer@x.test | reason=password from=ip",
		"session.created | viewer@x.test | viewer@x.test | method=password from=ip failed_before=2",
		"session.failed | anonymous | unknown account | reason=password from=ip",
		"session.ended | viewer@x.test | viewer@x.test | from=ip",
	}
	if got := sessions(); !slices.Equal(got, want) {
		t.Fatalf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}

	// A flood on one account leaves two entries: the first failure and the block.
	for range maxFailuresPerKey {
		login("admin@x.test", "wrong", 401)
	}
	for range 5 {
		login("admin@x.test", "wrong", 429)
	}
	flood := []string{
		"session.failed | anonymous | admin@x.test | reason=password from=ip",
		fmt.Sprintf("session.blocked | anonymous | admin@x.test | failed=%d minutes=15 from=ip", maxFailuresPerKey),
	}
	if got := sessions()[len(want):]; !slices.Equal(got, flood) {
		t.Fatalf("got\n%s", strings.Join(got, "\n"))
	}
	if _, err := e.svc.db.Exec(ctx, "UPDATE users SET disabled = true WHERE email = 'viewer@x.test'"); err != nil {
		t.Fatal(err)
	}
	login("viewer@x.test", "viewer-password-123", 401)
	if got := sessions(); !strings.HasSuffix(got[len(got)-1], "reason=disabled from=ip") {
		t.Errorf("%s", got[len(got)-1])
	}
	if err := e.svc.audit(ctx, e.svc.db, "user:a@x.test", "did something", "", ""); err == nil {
		t.Error("free text was taken as an action")
	}
}

func TestEndingSessions(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	verifier := &auth.Store{}
	verifier.SetPublicKeys(e.svc.PublicKeys())
	accepted := func(tok string) bool {
		t.Helper()
		ids, err := e.svc.Revoked(ctx)
		if err != nil {
			t.Fatal(err)
		}
		verifier.SetRevoked(ids)
		_, ok := verifier.Verify(tok)
		code, _ := e.do("GET", "/v1/me", tok, nil)
		if ok != (code == 200) {
			t.Fatalf("services and IAM disagree: %v, %d", ok, code)
		}
		return ok
	}
	list := func() []any {
		t.Helper()
		code, got := e.do("GET", "/v1/users/viewer@x.test/sessions", e.admin, nil)
		if code != 200 {
			t.Fatal(code)
		}
		return got["sessions"].([]any)
	}
	const all = "/v1/users/viewer@x.test/sessions"
	_, in := e.do("POST", "/v1/auth/login", "", map[string]any{"email": "viewer@x.test", "password": "viewer-password-123"})
	first, second := in["token"].(string), e.login("viewer@x.test", "viewer-password-123")
	if n := len(list()); n != 3 { // and the one the environment made
		t.Fatal(n)
	}
	c, _ := e.svc.Verify(first)
	_, got := e.do("POST", "/v1/auth/refresh", first, nil)
	refreshed, _ := got["token"].(string)
	app, err := e.svc.sign(signedtoken.Claims{Subject: c.Subject, Kind: signedtoken.KindExchange, Audience: "app", Session: c.Session, ExpiresAt: c.ExpiresAt}, e.svc.now())
	if err != nil {
		t.Fatal(err)
	}
	if !accepted(first) || !accepted(refreshed) || !accepted(app) {
		t.Fatal("refused while the session goes on")
	}

	for _, x := range []struct {
		method, path, token string
		want                int
	}{
		{"GET", all, second, 403}, {"DELETE", all, second, 403}, {"DELETE", all + "/" + c.Session, second, 403},
		{"DELETE", all + "/ss-none", e.admin, 404},
		{"DELETE", "/v1/users/admin@x.test/sessions/" + c.Session, e.admin, 404}, // somebody else's
		{"DELETE", "/v1/users/nobody@x.test/sessions", e.admin, 404}, {"GET", "/v1/users/nobody@x.test/sessions", e.admin, 404},
		{"DELETE", all + "/" + c.Session, e.admin, 204}, {"DELETE", all + "/" + c.Session, e.admin, 204},
	} {
		if code, _ := e.do(x.method, x.path, x.token, nil); code != x.want {
			t.Fatalf("%s %s: %d, want %d", x.method, x.path, code, x.want)
		}
	}
	if accepted(first) || accepted(refreshed) || accepted(app) {
		t.Fatal("a token of the ended session still works")
	}
	if code, _ := e.do("POST", "/v1/auth/refresh", refreshed, nil); code != 401 {
		t.Fatal("an ended session was refreshed", code)
	}
	if !accepted(second) || len(list()) != 2 {
		t.Fatal("another session ended too")
	}

	if _, _, err := e.svc.newTicket(ctx, 2, ticketVerify); err != nil {
		t.Fatal(err)
	}
	if code, _ := e.do("DELETE", all, e.admin, nil); code != 204 || accepted(second) || len(list()) != 0 {
		t.Fatal("not every session ended", code)
	}
	if !accepted(e.admin) {
		t.Fatal("the administrator's own session ended")
	}

	out := e.login("viewer@x.test", "viewer-password-123")
	if code, _ := e.do("POST", "/v1/auth/logout", out, nil); code != 204 || accepted(out) {
		t.Fatal("a token still works after signing out", code)
	}
	gone := e.login("viewer@x.test", "viewer-password-123")
	if _, err := e.svc.db.Exec(ctx, "UPDATE users SET expires_at = now() - interval '1 second' WHERE email = 'viewer@x.test'"); err != nil {
		t.Fatal(err)
	}
	if accepted(gone) {
		t.Fatal("the account has ended, its session has not")
	}
	old, err := e.svc.sign(signedtoken.Claims{Subject: "admin@x.test", Kind: signedtoken.KindUser, ExpiresAt: c.ExpiresAt}, e.svc.now())
	if err != nil {
		t.Fatal(err)
	}
	if code, _ := e.do("GET", "/v1/me", old, nil); code != 401 {
		t.Fatal("a sign-in without a session passed", code)
	}

	p, err := e.svc.AuditPaged(ctx, AuditQuery{Limit: 10, Action: "session.revoked"})
	if err != nil || len(p.Events) != 2 || !strings.HasSuffix(p.Events[1].Actor, "admin@x.test") || !strings.HasPrefix(p.Events[1].Detail, "sessions=1 from=") || p.Events[0].Detail != "sessions=2" {
		t.Fatalf("%v %+v", err, p.Events)
	}
}

func TestAgentText(t *testing.T) {
	if got := agentText("a\x00b\r\nc\xff" + strings.Repeat("é", 400)); !strings.HasPrefix(got, "abcé") || len([]rune(got)) != 300 {
		t.Fatalf("%q", got)
	}
}
