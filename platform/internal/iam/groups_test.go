package iam

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

func TestGroupValidation(t *testing.T) {
	ok := Group{ID: "interns-2026", DisplayName: " Interns "}
	if err := normaliseGroup(&ok); err != nil || ok.DisplayName != "Interns" {
		t.Fatalf("%+v %v", ok, err)
	}
	for name, g := range map[string]Group{
		"short id":     {ID: "a", DisplayName: "x"},
		"upper id":     {ID: "Interns", DisplayName: "x"},
		"leading dash": {ID: "-interns", DisplayName: "x"},
		"long id":      {ID: strings.Repeat("a", 42), DisplayName: "x"},
		"no name":      {ID: "interns"},
		"long text":    {ID: "interns", DisplayName: "x", Description: strings.Repeat("x", 501)},
	} {
		var bad invalid
		if err := normaliseGroup(&g); !errors.As(err, &bad) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func (e *settingsEnv) login(email, password string) string {
	e.t.Helper()
	tok, _, err := e.svc.Login(context.Background(), email, password)
	if err != nil {
		e.t.Fatal(err)
	}
	return tok
}

func TestGroupsLiveInTheModel(t *testing.T) {
	e := newSettingsEnv(t)
	e.network()
	ctx := context.Background()
	if err := e.svc.CreateUser(ctx, "user:admin@x.test", "intern@x.test", "", "intern-password-123", nil); err != nil {
		t.Fatal(err)
	}
	soon := time.Now().Add(3 * 24 * time.Hour).UTC().Truncate(time.Second)

	if code, _ := e.do("GET", "/v1/groups", e.viewr, nil); code != 403 {
		t.Fatalf("viewer lists groups: %d", code)
	}
	group := map[string]any{"id": "interns", "display_name": "Interns", "members": []map[string]any{{"user": "Intern@X.test", "expires_at": soon}}}
	code, got := e.do("POST", "/v1/groups", e.admin, group)
	if code != 201 || got["name"] != "//iam.openkaldera.org/groups/interns" || len(got["members"].([]any)) != 1 {
		t.Fatalf("create: %d %v", code, got)
	}
	if code, _ := e.do("POST", "/v1/groups", e.admin, group); code != 409 {
		t.Fatalf("duplicate: %d", code)
	}
	for name, body := range map[string]map[string]any{
		"bad id":       {"id": "X", "display_name": "x"},
		"unknown user": {"id": "guests", "display_name": "Guests", "members": []map[string]any{{"user": "nobody@x.test"}}},
		"past expiry":  {"id": "guests", "display_name": "Guests", "members": []map[string]any{{"user": "intern@x.test", "expires_at": time.Now().Add(-time.Hour)}}},
		"twice":        {"id": "guests", "display_name": "Guests", "members": []map[string]any{{"user": "intern@x.test"}, {"user": "INTERN@x.test"}}},
	} {
		if code, got := e.do("POST", "/v1/groups", e.admin, body); code != 400 {
			t.Errorf("%s: %d %v", name, code, got)
		}
	}
	if code, _ := e.do("GET", "/v1/groups/guests", e.admin, nil); code != 404 {
		t.Errorf("a refused group was created anyway: %d", code)
	}

	// The membership, with its expiry, is a relationship.
	ts, err := e.svc.authz.Backend().Read(ctx, authz.Filter{Object: "group:interns", Relation: "member"})
	if err != nil || len(ts) != 1 || ts[0].User != "user:intern@x.test" || ts[0].ValidUntil == nil || !ts[0].ValidUntil.Equal(soon) {
		t.Fatalf("member tuples: %+v %v", ts, err)
	}

	// The group's grants are bindings; its members see them through /v1/me and their checks.
	bindings := []map[string]any{
		{"resource": "//iam.openkaldera.org/apps/picker", "role": "app_user", "principal": "group:interns"},
		{"resource": "//iam.openkaldera.org/apps/help", "role": "app_user", "principal": "group:interns"},
		{"resource": "//events.openkaldera.org/catalogues/main", "role": "viewer", "principal": "group:interns"},
	}
	if code, got := e.do("PUT", "/v1/bindings", e.admin, map[string]any{"bindings": bindings}); code != 200 {
		t.Fatalf("bind: %d %v", code, got)
	}
	intern := e.login("intern@x.test", "intern-password-123")
	code, me := e.do("GET", "/v1/me", intern, nil)
	if code != 200 || fmt.Sprint(me["groups"]) != "[interns]" || fmt.Sprint(me["apps"]) != "[help picker]" || me["principal"] != "user:intern@x.test" {
		t.Fatalf("me: %d %v", code, me)
	}
	if _, me := e.do("GET", "/v1/me", e.viewr, nil); fmt.Sprint(me["apps"]) != "[]" || fmt.Sprint(me["groups"]) != "[]" {
		t.Errorf("viewer me: %v", me)
	}
	if _, me := e.do("GET", "/v1/me", e.admin, nil); fmt.Sprint(me["apps"]) != "[*]" {
		t.Errorf("admin me: %v", me)
	}
	c, _ := e.svc.Verify(intern)
	if c.Subject != "intern@x.test" || c.Kind != "user" {
		t.Errorf("claims %+v", c)
	}

	// Members are replaced, audited, and an unchanged expiry that has passed may be saved again.
	code, got = e.do("PUT", "/v1/groups/interns/members", e.admin, map[string]any{"members": []map[string]any{
		{"user": "intern@x.test", "expires_at": soon}, {"user": "viewer@x.test"}}})
	if code != 200 || len(got["members"].([]any)) != 2 {
		t.Fatalf("members: %d %v", code, got)
	}
	if _, me := e.do("GET", "/v1/me", e.viewr, nil); fmt.Sprint(me["groups"]) != "[interns]" {
		t.Errorf("a new member does not see the group: %v", me)
	}
	ms, err := e.svc.ExpiringMemberships(ctx, NoticeWindow)
	if err != nil || len(ms) != 1 || ms[0].Group != "interns" || ms[0].User != "intern@x.test" {
		t.Fatalf("expiring memberships: %v %v", ms, err)
	}
	if code, _ := e.do("PUT", "/v1/groups/nope/members", e.admin, map[string]any{"members": []any{}}); code != 404 {
		t.Errorf("members of a missing group: %d", code)
	}
	many := make([]map[string]any, MaxGroupMembers+1)
	for i := range many {
		many[i] = map[string]any{"user": fmt.Sprintf("u%d@x.test", i)}
	}
	if code, _ := e.do("PUT", "/v1/groups/interns/members", e.admin, map[string]any{"members": many}); code != 400 {
		t.Errorf("too many members: %d", code)
	}

	// The update keeps members when none are sent.
	_, g := e.do("GET", "/v1/groups/interns", e.admin, nil)
	g["description"] = "This term's interns"
	delete(g, "members")
	if code, got := e.do("PUT", "/v1/groups/interns", e.admin, g); code != 200 || len(got["members"].([]any)) != 2 || got["description"] != "This term's interns" {
		t.Fatalf("update group: %d %v", code, got)
	}
	// A member may read the group but not change it; an owner of the group may.
	if code, _ := e.do("GET", "/v1/groups/interns", e.viewr, nil); code != 200 {
		t.Errorf("member reads the group: %d", code)
	}
	if code, _ := e.do("PUT", "/v1/groups/interns/members", e.viewr, map[string]any{"members": []any{}}); code != 403 {
		t.Errorf("member changes the group: %d", code)
	}

	// Deleting the group removes its memberships and its grants.
	if code, _ := e.do("DELETE", "/v1/groups/interns", e.admin, nil); code != 204 {
		t.Fatalf("delete: %d", code)
	}
	if code, _ := e.do("DELETE", "/v1/groups/interns", e.admin, nil); code != 404 {
		t.Fatalf("delete twice: %d", code)
	}
	if _, me := e.do("GET", "/v1/me", intern, nil); fmt.Sprint(me["groups"]) != "[]" || fmt.Sprint(me["apps"]) != "[]" {
		t.Errorf("after delete: %v", me)
	}
	for _, f := range []authz.Filter{{Object: "group:interns"}, {User: "group:interns#member", Object: "app:"}, {User: "group:interns#member", Object: "catalogue:"}} {
		if ts, _ := e.svc.authz.Backend().Read(ctx, f); len(ts) != 0 {
			t.Errorf("left behind: %+v", ts)
		}
	}

	evs, _ := e.svc.Audit(ctx, 100)
	seen := map[string]AuditEvent{}
	for _, a := range evs {
		if _, ok := seen[a.Action]; !ok {
			seen[a.Action] = a
		}
	}
	for action, want := range map[string][2]string{
		"group.create":  {"//iam.openkaldera.org/groups/interns", "Interns"},
		"group.update":  {"//iam.openkaldera.org/groups/interns", "Interns"},
		"group.delete":  {"//iam.openkaldera.org/groups/interns", "members=2 grants=3"},
		"group.members": {"//iam.openkaldera.org/groups/interns", "+viewer@x.test"},
		"binding.set":   {"//events.openkaldera.org/catalogues/main", "viewer to group:interns"},
		"user.create":   {"//iam.openkaldera.org/users/intern@x.test", ""},
	} {
		a, ok := seen[action]
		if !ok || a.Target != want[0] || !strings.Contains(a.Detail, want[1]) || a.Actor != "//iam.openkaldera.org/users/admin@x.test" {
			t.Errorf("audit %s: %+v (want %v)", action, a, want)
		}
	}
}

// Expiry, with the service's clock moved forward and no HTTP in between.
func TestExpiry(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	if err := e.svc.CreateUser(ctx, "user:admin@x.test", "guest@x.test", "", "guest-password-123", nil); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if _, err := e.svc.CreateGroup(ctx, "user:admin@x.test", Group{ID: "guests", DisplayName: "Guests",
		Members: []Member{{User: "guest@x.test", ExpiresAt: ptr(start.Add(time.Hour))}}}); err != nil {
		t.Fatal(err)
	}
	if err := e.svc.ChangeBindings(ctx, "user:admin@x.test", []Binding{{Resource: appName("cameras"), Role: "app_user", Principal: "group:guests"}}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.UpdateUser(ctx, "user:admin@x.test", "guest@x.test", UserUpdate{SetExpiry: true, ExpiresAt: ptr(start.Add(3 * time.Hour))}); err != nil {
		t.Fatal(err)
	}
	tok, exp, err := e.svc.Login(ctx, "guest@x.test", "guest-password-123")
	if err != nil {
		t.Fatal(err)
	}
	if exp.After(start.Add(3 * time.Hour)) {
		t.Errorf("the token outlives the account: %v", exp)
	}
	c, _ := e.svc.Verify(tok)
	if g, _ := e.svc.Apps(ctx, "user:guest@x.test"); fmt.Sprint(g) != "[cameras]" {
		t.Errorf("apps before the membership ends: %v", g)
	}
	if _, _, _, err := e.svc.ExchangeToken(ctx, c, "cameras", 0); err != nil {
		t.Errorf("exchange: %v", err)
	}

	// After the membership ends, the group and its grants are gone by themselves: the token is still renewed, the
	// app is no longer opened.
	ac := e.svc.authz
	setFakeNow(t, ac, start.Add(2*time.Hour))
	if g, _ := e.svc.Groups(ctx, "user:guest@x.test"); len(g) != 0 {
		t.Errorf("groups after the membership ended: %v", g)
	}
	if g, _ := e.svc.Apps(ctx, "user:guest@x.test"); len(g) != 0 {
		t.Errorf("apps after the membership ended: %v", g)
	}
	e.svc.now = func() time.Time { return start.Add(2 * time.Hour) }
	renewed, _, err := e.svc.Refresh(ctx, c)
	if err != nil {
		t.Fatal(err)
	}
	if rc, _ := e.svc.Verify(renewed); rc.ExpiresAt != c.ExpiresAt {
		t.Fatalf("refresh changed the expiry: %+v", rc)
	}
	if _, _, _, err := e.svc.ExchangeToken(ctx, c, "cameras", 0); !errors.Is(err, ErrNotAppUser) {
		t.Errorf("exchange after the membership ended: %v", err)
	}

	// After the account ends: no sign-in, no refresh, no exchange.
	e.svc.now = func() time.Time { return start.Add(4 * time.Hour) }
	if _, _, err := e.svc.Login(ctx, "guest@x.test", "guest-password-123"); !errors.Is(err, ErrExpired) {
		t.Errorf("login after expiry: %v", err)
	}
	if _, _, err := e.svc.Login(ctx, "guest@x.test", "wrong-password-123"); !errors.Is(err, ErrBadPassword) {
		t.Errorf("a wrong password must not reveal the expiry: %v", err)
	}
	if _, _, err := e.svc.Refresh(ctx, c); !errors.Is(err, ErrInactive) {
		t.Errorf("refresh after expiry: %v", err)
	}
	if _, _, _, err := e.svc.ExchangeToken(ctx, c, "cameras", 0); !errors.Is(err, ErrInactive) {
		t.Errorf("exchange after expiry: %v", err)
	}
	if us, _ := e.svc.ListUsers(ctx, NoticeWindow); len(us) != 0 {
		t.Errorf("an expired account is listed as expiring: %v", us)
	}
}

// setFakeNow moves the clock the model's conditions are evaluated at; with real OpenFGA the test is skipped.
func setFakeNow(t *testing.T, a *authz.Authorizer, at time.Time) {
	t.Helper()
	switch b := a.Backend().(type) {
	case *authz.Fake:
		b.Now = func() time.Time { return at }
	case *authz.Client:
		b.Now = func() time.Time { return at }
	}
	a.Forget()
}

// The HTTP answers for an expired account, whose expiry is set in the database directly.
func TestExpiredAccountHTTP(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	code, got := e.do("POST", "/v1/auth/refresh", e.viewr, nil)
	if code != 200 || got["token"] == "" || got["principal"] != "user:viewer@x.test" {
		t.Fatalf("refresh: %d %v", code, got)
	}
	if _, err := e.svc.db.Exec(ctx, `UPDATE users SET expires_at = now() - interval '1 minute' WHERE email = 'viewer@x.test'`); err != nil {
		t.Fatal(err)
	}
	if code, _ := e.do("POST", "/v1/auth/login", "", map[string]string{"email": "viewer@x.test", "password": "viewer-password-123"}); code != 403 {
		t.Errorf("login: %d", code)
	}
	if code, _ := e.do("POST", "/v1/auth/refresh", e.viewr, nil); code != 401 {
		t.Errorf("refresh: %d", code)
	}
	if code, _ := e.do("POST", "/v1/tokens:exchange", e.viewr, map[string]any{"audience": "app"}); code != 401 {
		t.Errorf("exchange: %d", code)
	}
	if code, _ := e.do("GET", "/v1/me", e.viewr, nil); code != 401 {
		t.Errorf("me: %d", code)
	}
}

func ptr[T any](v T) *T { return &v }
