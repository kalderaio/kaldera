package authz

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

func appToken(app string) auth.Token {
	return auth.Token{Principal: "user:root@x.test", Subject: "root@x.test", Kind: signedtoken.KindExchange, Audience: app}
}

func delegatedToken(app string) auth.Token {
	return auth.Token{Principal: "user:root@x.test", Subject: "root@x.test", Kind: signedtoken.KindDelegated, Audience: app, Actor: "service:assistant"}
}

// An exchanged token can use only what its app declared, even when the person holds more; other tokens are not
// narrowed.
func TestAppTokensAreNarrowedToTheirDeclarations(t *testing.T) {
	a := New(demo()).WithApps(map[string][]string{"viewer": {"fdsnws.stations.read", "qc.stations.read"}})
	ctx := context.Background()
	for _, c := range []struct {
		name       string
		tok        auth.Token
		permission string
		want       bool
	}{
		{"declared and held", appToken("viewer"), "fdsnws.stations.read", true},
		{"the app form of the audience", appToken("app.viewer"), "fdsnws.stations.read", true},
		{"held but not declared", appToken("viewer"), "device.desiredState.update", false},
		{"an app nobody registered", appToken("unknown"), "fdsnws.stations.read", false},
		{"a sign-in token", auth.Token{Principal: "user:root@x.test", Kind: signedtoken.KindUser}, "device.desiredState.update", true},
		{"a static token", auth.Token{Principal: "user:root@x.test", Static: true}, "device.desiredState.update", true},
		{"delegated, declared and held", delegatedToken("viewer"), "fdsnws.stations.read", true},
		{"delegated, held but not declared", delegatedToken("viewer"), "device.desiredState.update", false},
		{"delegated without an app", auth.Token{Principal: "user:root@x.test", Kind: signedtoken.KindDelegated, Actor: "service:assistant"}, "fdsnws.stations.read", false},
	} {
		got, err := a.CheckToken(ctx, c.tok, c.permission, st01)
		if err != nil || got != c.want {
			t.Errorf("%s: %v, %v; want %v", c.name, got, err, c.want)
		}
		if a.Allowed(ctx, c.tok, c.permission, st01) != c.want {
			t.Errorf("%s: Allowed disagrees", c.name)
		}
	}
	vera := auth.Token{Principal: "user:vera@x.test", Kind: signedtoken.KindExchange, Audience: "viewer"}
	if ok, _ := a.CheckToken(ctx, vera, "fdsnws.stations.read", st02); ok {
		t.Error("declaring a permission gave the app what the person does not hold")
	}
	if _, err := a.CheckToken(ctx, appToken("viewer"), "nope.nope.nope", st01); err == nil {
		t.Error("an unknown permission passed")
	}

	got, err := a.BatchCheckToken(ctx, appToken("viewer"), []Request{
		{"fdsnws.stations.read", st01}, {"device.desiredState.update", st01}, {"qc.stations.read", st02},
	})
	if err != nil || !got[0] || got[1] || !got[2] {
		t.Errorf("batch = %v, %v", got, err)
	}
	if ids, err := a.ListObjectsToken(ctx, appToken("viewer"), "fdsnws.stations.read"); err != nil || len(ids) != 2 {
		t.Errorf("declared list = %v, %v", ids, err)
	}
	if ids, err := a.ListObjectsToken(ctx, appToken("viewer"), "dataapi.observations.read"); err != nil || len(ids) != 0 {
		t.Errorf("undeclared list = %v, %v", ids, err)
	}
}

func TestRequireNarrowsAppTokens(t *testing.T) {
	dir := t.TempDir()
	tokens := filepath.Join(dir, "tokens.json")
	_ = os.WriteFile(tokens, []byte(`[]`), 0o600)
	store, err := auth.Load(tokens, signedtokentest.WritePublicKeys(t, dir))
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	sign := func(kind, aud string) string {
		return signedtokentest.Sign(t, signedtoken.Claims{Subject: "root@x.test", Kind: kind, Audience: aud, ExpiresAt: now.Add(time.Hour).Unix()}, now)
	}
	a := New(demo()).WithApps(map[string][]string{"viewer": {"fdsnws.stations.read"}})
	for _, c := range []struct {
		token, permission string
		want              int
	}{
		{sign(signedtoken.KindExchange, "viewer"), "fdsnws.stations.read", 200},
		{sign(signedtoken.KindExchange, "viewer"), "device.desiredState.update", 403},
		{sign(signedtoken.KindUser, ""), "device.desiredState.update", 200},
	} {
		r := httptest.NewRequest("GET", "/", nil)
		r.Header.Set("Authorization", "Bearer "+c.token)
		w := httptest.NewRecorder()
		func(w http.ResponseWriter, r *http.Request) {
			if _, ok := a.Require(w, r, store, c.permission, st01); ok {
				w.WriteHeader(200)
			}
		}(w, r)
		if w.Code != c.want {
			t.Errorf("%s: %d, want %d", c.permission, w.Code, c.want)
		}
	}
}

// Every app in the compiled registry declares only permissions in the table.
func TestCompiledAppsDeclareKnownPermissions(t *testing.T) {
	if len(Apps.Apps) == 0 {
		t.Fatal("no apps compiled in")
	}
	for _, group := range []map[string]App{Apps.Apps, Apps.Services} {
		for id, app := range group {
			for _, p := range app.Permissions {
				if _, ok := Permissions[p]; !ok {
					t.Errorf("%s (%s) declares unknown %s", id, app.Source, p)
				}
			}
		}
	}
	a := New(demo())
	if !a.AppDeclares("picker", "events.events.update") || a.AppDeclares("picker", "fleet.rollouts.create") {
		t.Error("the picker's declarations are not the compiled ones")
	}
}

// The assistant app is registered, so IAM delegates for it, and its delegated tokens reach reads and draft creates
// but never a send, an approval or a classification.
func TestAssistantAppDeclarations(t *testing.T) {
	a := New(demo())
	if _, ok := a.FirstPartyApp("assistant"); !ok {
		t.Fatal("the assistant app is not compiled in")
	}
	for p, want := range map[string]bool{
		"assistant.chat.use": true, "events.events.get": true, "fdsnws.streams.read": true, "aviation.notices.create": true,
		"aviation.notices.send": false, "aviation.notices.approve": false, "broadcast.messages.send": false,
		"events.events.classify": false, "events.events.update": false, "obslog.reports.sign": false, "iam.bindings.set": false,
	} {
		if a.AppDeclares("assistant", p) != want {
			t.Errorf("assistant declares %s: want %v", p, want)
		}
	}
}
