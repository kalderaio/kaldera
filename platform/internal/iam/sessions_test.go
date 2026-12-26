package iam

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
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
