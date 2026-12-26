package auth

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

func TestRecentMFA(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	mfa := []string{"pwd", AMRMFA, "hwk"}
	for _, c := range []struct {
		name string
		tok  Token
		want bool
	}{
		{"second factor a minute ago", Token{Kind: signedtoken.KindUser, AMR: mfa, AuthTime: now.Add(-time.Minute)}, true},
		{"exchanged app token keeps it", Token{Kind: signedtoken.KindExchange, AMR: mfa, AuthTime: now.Add(-9 * time.Minute)}, true},
		{"too long ago", Token{Kind: signedtoken.KindUser, AMR: mfa, AuthTime: now.Add(-11 * time.Minute)}, false},
		{"password only", Token{Kind: signedtoken.KindUser, AMR: []string{"pwd"}, AuthTime: now}, false},
		{"no auth_time", Token{Kind: signedtoken.KindUser, AMR: mfa}, false},
		{"from the future", Token{Kind: signedtoken.KindUser, AMR: mfa, AuthTime: now.Add(time.Hour)}, false},
		{"service account", Token{Kind: signedtoken.KindService}, true},
		{"device", Token{Kind: signedtoken.KindDevice}, true},
		{"static token", Token{Kind: signedtoken.KindUser, Static: true}, true},
		{"delegated, even with a fresh second factor", Token{Kind: signedtoken.KindDelegated, Actor: "service:assistant", AMR: mfa, AuthTime: now}, false},
	} {
		if got := c.tok.RecentMFA(now, StepUpMaxAge); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}

func TestRequireRecentMFA(t *testing.T) {
	w := httptest.NewRecorder()
	if RequireRecentMFA(w, Token{Kind: signedtoken.KindUser, AMR: []string{"pwd"}, AuthTime: time.Now()}) {
		t.Fatal("a password-only token passed")
	}
	if w.Code != http.StatusForbidden {
		t.Fatalf("status %d: a 401 would end the console session", w.Code)
	}
	if h := w.Header().Get("WWW-Authenticate"); !strings.Contains(h, `error="insufficient_user_authentication"`) || !strings.Contains(h, "max_age=600") {
		t.Errorf("WWW-Authenticate %q", h)
	}
	var body struct {
		Code    string `json:"code"`
		Details struct {
			MaxAge int `json:"max_age"`
		}
	}
	if err := json.NewDecoder(w.Body).Decode(&body); err != nil || body.Code != apierr.MFARequired.String() || body.Details.MaxAge != 600 {
		t.Fatalf("body %+v %v", body, err)
	}
	w = httptest.NewRecorder()
	if !RequireRecentMFA(w, Token{Kind: signedtoken.KindUser, AMR: []string{"pwd", AMRMFA, "otp"}, AuthTime: time.Now()}) || w.Code != http.StatusOK {
		t.Fatal("a recent second factor was refused")
	}
}

func TestVerifiedTokenCarriesAMR(t *testing.T) {
	now := time.Now()
	tok := signedtokentest.Sign(t, signedtoken.Claims{Subject: "ana@x.test", Kind: signedtoken.KindUser, ExpiresAt: now.Add(time.Hour).Unix(),
		AMR: []string{"pwd", AMRMFA, "hwk"}, AuthTime: now.Unix()}, now)
	s := &Store{}
	s.SetPublicKeys(signedtokentest.PublicKeys())
	got, ok := s.Verify(tok)
	if !ok || !got.RecentMFA(now, StepUpMaxAge) || got.AuthTime.Unix() != now.Unix() {
		t.Fatalf("verified %+v %v", got, ok)
	}
}

func TestDelegatedTokenSpeaksForThePersonButNeverStepsUp(t *testing.T) {
	now := time.Now()
	tok := signedtokentest.Sign(t, signedtoken.Claims{Subject: "ana@x.test", Kind: signedtoken.KindDelegated, Audience: "assistant",
		Actor: "service:assistant", ExpiresAt: now.Add(5 * time.Minute).Unix(), ID: "dt-1"}, now)
	s := &Store{}
	s.SetPublicKeys(signedtokentest.PublicKeys())
	got, ok := s.Verify(tok)
	if !ok || got.Principal != "user:ana@x.test" || got.Kind != signedtoken.KindDelegated || got.Actor != "service:assistant" || got.Audience != "assistant" {
		t.Fatalf("verified %+v %v", got, ok)
	}
	w := httptest.NewRecorder()
	if RequireRecentMFA(w, got) || w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), `"mfa_required"`) {
		t.Fatalf("a delegated token passed step-up: %d %s", w.Code, w.Body)
	}
}

func TestExchangedTokensStillCarryTheSignInsSecondFactor(t *testing.T) {
	now := time.Now()
	tok := signedtokentest.Sign(t, signedtoken.Claims{Subject: "ana@x.test", Kind: signedtoken.KindExchange, Audience: "aviation",
		ExpiresAt: now.Add(time.Hour).Unix(), AMR: []string{"pwd", AMRMFA, "otp"}, AuthTime: now.Unix()}, now)
	s := &Store{}
	s.SetPublicKeys(signedtokentest.PublicKeys())
	got, ok := s.Verify(tok)
	if !ok || got.Actor != "" || !got.RecentMFA(now, StepUpMaxAge) {
		t.Fatalf("verified %+v %v", got, ok)
	}
}
