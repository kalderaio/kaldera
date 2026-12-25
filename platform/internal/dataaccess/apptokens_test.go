package dataaccess

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

type switchIAM struct {
	mu   sync.Mutex
	apps map[string][]string
}

func (s *switchIAM) ExternalApps(context.Context) (map[string][]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.apps, nil
}

func app(id string) auth.Token {
	return auth.Token{Principal: "user:v@example.org", Subject: "v@example.org", Kind: signedtoken.KindExchange, Audience: id}
}

// The data services' lists, checks and live sessions narrow a token exchanged for an external app to what IAM
// approved it for; disabling the app ends a live session's reads within the external apps' TTL.
func TestAppTokensAreNarrowed(t *testing.T) {
	ctx := context.Background()
	now := time.Now()
	iam := &switchIAM{apps: map[string][]string{"viewer": {"seedlink.streams.read", "fdsnws.streams.read"}}}
	az := authztest.New(t, tuples...)
	az.WithExternalApps(iam, time.Second)
	l := &Lists{Authz: az, Now: func() time.Time { return now }}
	const st01 = "XX_ST01_00_H_H_Z"

	if set, err := l.ObjectsToken(ctx, app("viewer"), "fdsnws.streams.read"); err != nil || !set.Has(st01) {
		t.Errorf("declared list: %v %v", set, err)
	}
	if set, err := l.ObjectsToken(ctx, app("viewer"), "dataapi.segments.read"); err != nil || len(set) != 0 {
		t.Errorf("undeclared list: %v %v", set, err)
	}
	if ok, err := l.CheckToken(ctx, auth.Token{Principal: "user:v@example.org"}, "dataapi.observations.read", "ST01"); err != nil || !ok {
		t.Errorf("the viewer's own token: %v %v", ok, err)
	}
	if ok, err := l.CheckToken(ctx, app("viewer"), "dataapi.observations.read", "ST01"); err != nil || ok {
		t.Errorf("an app without dataapi.observations.read may read: %v %v", ok, err)
	}
	if got, err := l.CheckManyToken(ctx, app("viewer"), "fdsnws.streams.read", []string{st01, st01}); err != nil || !got[0] || !got[1] {
		t.Errorf("many, declared: %v %v", got, err)
	}
	if got, err := l.CheckManyToken(ctx, app("viewer"), "dataapi.segments.read", []string{st01}); err != nil || got[0] {
		t.Errorf("many, undeclared: %v %v", got, err)
	}

	canRead, err := l.LiveToken(ctx, app("viewer"), "seedlink.streams.read")
	if err != nil || !canRead(st01) {
		t.Fatalf("live: %v", err)
	}
	iam.mu.Lock()
	iam.apps = map[string][]string{}
	iam.mu.Unlock()
	time.Sleep(1100 * time.Millisecond)
	if canRead(st01) {
		t.Error("a live session of a disabled app still reads after the TTL")
	}
	if c, err := l.LiveToken(ctx, app("other"), "seedlink.streams.read"); err != nil || c(st01) {
		t.Errorf("an unknown app's live session reads: %v", err)
	}

	dir := t.TempDir()
	path := filepath.Join(dir, "tokens.json")
	os.WriteFile(path, []byte(`[]`), 0o600)
	store, _ := auth.LoadTokens(path)
	tok := authztest.AppToken(t, store, "v@example.org", "other")
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set("Authorization", "Bearer "+tok)
	w := httptest.NewRecorder()
	if _, set, ok := l.Require(w, r, store, "fdsnws.streams.read"); !ok || len(set) != 0 || w.Code != http.StatusOK {
		t.Errorf("Require for an unknown app: %v %v %d", ok, set, w.Code)
	}
}
