// Package authztest gives tests an authorization backend that evaluates the real model: a fresh OpenFGA store when
// TEST_OPENFGA_URL names a server, otherwise the in-memory Fake.
package authztest

import (
	"context"
	"fmt"
	"math/rand/v2"
	"os"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

// New returns an Authorizer holding tuples.
func New(t testing.TB, tuples ...authz.Tuple) *authz.Authorizer {
	t.Helper()
	u := os.Getenv("TEST_OPENFGA_URL")
	if u == "" {
		return authz.New(authz.NewFake(tuples...))
	}
	ctx := context.Background()
	c := authz.NewClient(u, fmt.Sprintf("test-%d", rand.Uint64()), os.Getenv("TEST_OPENFGA_TOKEN"))
	if _, _, err := c.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.DeleteStore(context.Background()) })
	for len(tuples) > 0 {
		n := min(len(tuples), 100)
		if err := c.Write(ctx, tuples[:n], nil); err != nil {
			t.Fatal(err)
		}
		tuples = tuples[n:]
	}
	return authz.New(c)
}

// AppToken returns a token that the person email exchanged for app, and makes store verify it.
func AppToken(t testing.TB, store *auth.Store, email, app string) string {
	t.Helper()
	store.SetPublicKeys(signedtokentest.PublicKeys())
	now := time.Now()
	return signedtokentest.Sign(t, signedtoken.Claims{Subject: email, Kind: signedtoken.KindExchange, Audience: app, ExpiresAt: now.Add(time.Hour).Unix()}, now)
}

// IAM stands in for IAM's list of external apps: the id of each enabled one, with its approved permissions.
type IAM map[string][]string

func (i IAM) ExternalApps(context.Context) (map[string][]string, error) { return i, nil }

// ExternalApps makes a narrow tokens of the external apps given as if IAM listed them. It returns a.
func ExternalApps(a *authz.Authorizer, apps map[string][]string) *authz.Authorizer {
	return a.WithExternalApps(IAM(apps), 0)
}
