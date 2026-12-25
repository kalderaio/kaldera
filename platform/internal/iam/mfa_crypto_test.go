package iam

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"
	"time"
)

func nowFunc() func() time.Time { return time.Now }

// RFC 6238, appendix B (SHA-1), truncated to 6 digits.
func TestTOTPVectors(t *testing.T) {
	secret := []byte("12345678901234567890")
	for _, c := range []struct {
		unix int64
		want string
	}{{59, "287082"}, {1111111109, "081804"}, {1111111111, "050471"}, {1234567890, "005924"}, {2000000000, "279037"}} {
		if got := totpCode(secret, c.unix/totpPeriod); got != c.want {
			t.Errorf("T=%d: %s, want %s", c.unix, got, c.want)
		}
	}
}

func TestTOTPClockSkewAndReplay(t *testing.T) {
	secret := []byte("12345678901234567890")
	now := time.Unix(1_700_000_000, 0)
	cur := totpStep(now)
	for _, c := range []struct {
		name  string
		step  int64
		last  int64
		ok    bool
		equal int64
	}{
		{"this step", cur, 0, true, cur},
		{"phone 30 s behind", cur - 1, 0, true, cur - 1},
		{"phone 30 s ahead", cur + 1, 0, true, cur + 1},
		{"60 s behind", cur - 2, 0, false, 0},
		{"60 s ahead", cur + 2, 0, false, 0},
		{"replayed", cur, cur, false, 0},
		{"older than the last one used", cur - 1, cur, false, 0},
	} {
		step, ok := totpMatch(secret, totpCode(secret, c.step), now, c.last)
		if ok != c.ok || step != c.equal {
			t.Errorf("%s: ok %v step %d", c.name, ok, step)
		}
	}
	for _, bad := range []string{"", "12345", "1234567", "abcdef", "12 34 5"} {
		if _, ok := totpMatch(secret, bad, now, 0); ok {
			t.Errorf("accepted %q", bad)
		}
	}
	if _, ok := totpMatch(secret, " "+totpCode(secret, cur)[:3]+" "+totpCode(secret, cur)[3:], now, 0); !ok {
		t.Error("a code typed with a space was refused")
	}
}

func TestTOTPURI(t *testing.T) {
	u, err := url.Parse(totpURI("Sample Observatory", "ana@x.test", []byte("12345678901234567890")))
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	if u.Scheme != "otpauth" || u.Host != "totp" || q.Get("secret") != "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" || q.Get("issuer") != "Sample Observatory" ||
		q.Get("digits") != "6" || q.Get("period") != "30" || !strings.Contains(u.Path, "Sample Observatory:ana@x.test") {
		t.Fatalf("uri %s", u)
	}
}

func TestSealedTOTPSecret(t *testing.T) {
	k, err := newMFAKeys([]byte(strings.Repeat("ab", 32)))
	if err != nil {
		t.Fatal(err)
	}
	secret := []byte("12345678901234567890")
	sealed := k.seal(secret, 7)
	if strings.Contains(sealed, b32.EncodeToString(secret)) || bytes.Contains([]byte(sealed), secret) {
		t.Fatal("the sealed secret shows the secret")
	}
	if got, err := k.open(sealed, 7); err != nil || !bytes.Equal(got, secret) {
		t.Fatalf("open: %v", err)
	}
	if _, err := k.open(sealed, 8); err == nil {
		t.Error("another person's row opened the secret")
	}
	other, _ := newMFAKeys([]byte(strings.Repeat("cd", 32)))
	if _, err := other.open(sealed, 7); err == nil {
		t.Error("another key opened the secret")
	}
	if k.seal(secret, 7) == sealed {
		t.Error("sealing twice gave the same text: the nonce is not random")
	}
}

func TestMFAKeyFormats(t *testing.T) {
	raw := bytes.Repeat([]byte{1}, 32)
	for _, in := range [][]byte{raw, []byte(strings.Repeat("01", 32) + "\n"), []byte("AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=")} {
		if got, err := parseMFAKey(in); err != nil || !bytes.Equal(got, raw) {
			t.Errorf("%q: %v", in, err)
		}
	}
	if _, err := parseMFAKey([]byte("too-short")); err == nil {
		t.Error("a short key was accepted")
	}
}

func TestRecoveryCodes(t *testing.T) {
	re := regexp.MustCompile(`^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$`)
	seen := map[string]bool{}
	for range 200 {
		c := newRecoveryCode()
		if !re.MatchString(c) || strings.ContainsAny(c, "ilo01") {
			t.Fatalf("code %q", c)
		}
		if seen[c] {
			t.Fatalf("repeated code %q", c)
		}
		seen[c] = true
	}
	k, _ := newMFAKeys(bytes.Repeat([]byte{2}, 32))
	h := k.hashRecoveryCode(5, "abcd-efgh-jkmn")
	if !bytes.Equal(h, k.hashRecoveryCode(5, " ABCD EFGH-JKMN")) || !bytes.Equal(h, k.hashRecoveryCode(5, "abcdefghjkmn")) {
		t.Error("case, spaces and dashes change the hash")
	}
	if bytes.Equal(h, k.hashRecoveryCode(6, "abcd-efgh-jkmn")) {
		t.Error("the same code hashes alike for two people")
	}
	other, _ := newMFAKeys(bytes.Repeat([]byte{3}, 32))
	if bytes.Equal(h, other.hashRecoveryCode(5, "abcd-efgh-jkmn")) {
		t.Error("the hash is not keyed")
	}
}

func TestSecondFactorThrottle(t *testing.T) {
	s := &Service{now: nowFunc(), limits: newLimiter()}
	for i := range maxMFAFailures {
		w := httptest.NewRecorder()
		if s.mfaThrottled(w, "ana@x.test") {
			t.Fatalf("throttled after %d failures", i)
		}
		s.mfaOutcome("ana@x.test", ErrMFAInvalid)
	}
	w := httptest.NewRecorder()
	if !s.mfaThrottled(w, "ana@x.test") || w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" {
		t.Fatalf("not throttled: %d", w.Code)
	}
	if s.mfaThrottled(httptest.NewRecorder(), "budi@x.test") {
		t.Error("another person was throttled")
	}
	s.mfaOutcome("ana@x.test", nil)
	if s.mfaThrottled(httptest.NewRecorder(), "ana@x.test") {
		t.Error("a right factor did not clear the count")
	}
}

func TestMFAPolicySetting(t *testing.T) {
	for _, v := range []string{"", "optional", "required", " required "} {
		s := Settings{Security: Security{MFA: v}}
		if err := s.Normalize(); err != nil {
			t.Errorf("%q: %v", v, err)
		}
	}
	s := Settings{Security: Security{MFA: "sometimes"}}
	if err := s.Normalize(); err == nil {
		t.Error("an unknown policy was accepted")
	}
	if mfaPolicy("") != "optional" || mfaPolicy("required") != "required" {
		t.Error("policy defaults")
	}
	if got := changedFields(Settings{}, Settings{Security: Security{MFA: "required"}}); len(got) != 1 || got[0] != "security.mfa" {
		t.Errorf("changed %v", got)
	}
}
