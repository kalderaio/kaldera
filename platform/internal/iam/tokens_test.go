package iam

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

func TestDeviceTokenThatNeverExpires(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	tok, exp, err := e.svc.IssueServiceToken(ctx, "user:admin@x.test", "device", "ST03", NeverExpires)
	if err != nil {
		t.Fatal(err)
	}
	if !exp.Equal(NeverExpiresAt) {
		t.Errorf("recorded expiry %v", exp)
	}
	c, err := e.svc.Verify(tok)
	if err != nil || c.ExpiresAt != 0 || c.Kind != "device" || c.Subject != "ST03" {
		t.Fatalf("verify: %v %+v", err, c)
	}
	if _, _, err := e.svc.IssueServiceToken(ctx, "user:admin@x.test", "service", "ops", NeverExpires); err == nil {
		t.Fatal("a service token was issued without an expiry")
	}
	for _, bad := range [][2]string{{"service", "Bad Name"}, {"device", "ST:03"}, {"user", "a@x.test"}, {"", "ST03"}} {
		if _, _, err := e.svc.IssueServiceToken(ctx, "user:admin@x.test", bad[0], bad[1], time.Hour); err == nil {
			t.Errorf("issued a %s token for %q", bad[0], bad[1])
		}
	}
	list, _ := e.svc.ServiceTokens(ctx)
	var id string
	for _, s := range list {
		if s.Subject == "ST03" && s.Principal == "device:ST03" {
			id = s.ID
			if !s.Never {
				t.Error("listed with an expiry")
			}
		}
	}
	if err := e.svc.RevokeServiceToken(ctx, "admin@x.test", id); err != nil {
		t.Fatal(err)
	}
	revoked, _ := e.svc.Revoked(ctx)
	found := false
	for _, r := range revoked {
		found = found || r == id
	}
	if !found {
		t.Error("a revoked never-expiring token is not on the revocation list")
	}
}

// IAM signs with Ed25519, publishes the key that verifies its tokens, and refuses a token signed any other way.
func TestEd25519TokensAndPublishedKeys(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	tok, _, err := e.svc.IssueServiceToken(ctx, "user:admin@x.test", "service", "rsam", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if parts := strings.Split(tok, "."); len(parts) != 4 || parts[1] != "v1" || parts[2] != signedtokentest.KID {
		t.Fatalf("not a v1 token: %d parts", len(parts))
	}
	resp, err := http.Get(e.srv.URL + "/v1/keys")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	keys, err := signedtoken.ParseJWKS(b)
	if err != nil || len(keys) != 1 || !keys[signedtokentest.KID].Equal(signedtokentest.PublicKeys()[signedtokentest.KID]) {
		t.Fatalf("published keys: %v %s", err, b)
	}
	if _, err := (signedtoken.KeySet{Public: keys}).Verify(tok, time.Now()); err != nil {
		t.Fatalf("token does not verify with the published key: %v", err)
	}
	now := time.Now()
	_, other, _ := ed25519.GenerateKey(rand.Reader)
	forged, _ := signedtoken.SignEd25519(signedtoken.Claims{Subject: "admin@x.test", Kind: "user", ExpiresAt: now.Add(time.Hour).Unix()}, other, signedtokentest.KID, now)
	if _, err := e.svc.Verify(forged); err == nil {
		t.Fatal("IAM accepted a token signed with another key")
	}
}
