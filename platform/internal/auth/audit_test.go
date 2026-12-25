package auth

import (
	"fmt"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

func TestAuditNamesTheActingService(t *testing.T) {
	if got := fmt.Sprint(Token{Principal: "user:ana@x.test"}.AuditWho()); got != "[by user:ana@x.test]" {
		t.Errorf("a person: %s", got)
	}
	if got := fmt.Sprint(Token{Principal: "user:ana@x.test", Actor: "service:assistant"}.AuditWho()); got != "[by user:ana@x.test via service:assistant]" {
		t.Errorf("delegated: %s", got)
	}
	now := time.Now()
	for tok, want := range map[string]string{
		signedtokentest.Sign(t, signedtoken.Claims{Subject: "ana@x.test", Kind: signedtoken.KindDelegated, Audience: "assistant",
			Actor: "service:assistant", ExpiresAt: now.Add(time.Minute).Unix()}, now): "service:assistant",
		signedtokentest.Sign(t, signedtoken.Claims{Subject: "ana@x.test", Kind: signedtoken.KindExchange, Audience: "picker",
			ExpiresAt: now.Add(time.Minute).Unix()}, now): "",
		"static-token": "",
	} {
		r := httptest.NewRequest("PUT", "/v1/settings/x", nil)
		r.Header.Set("Authorization", "Bearer "+tok)
		if got := RequestVia(r); got != want {
			t.Errorf("via %q, want %q", got, want)
		}
	}
}
