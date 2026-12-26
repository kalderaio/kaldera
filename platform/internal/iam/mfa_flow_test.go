package iam

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-webauthn/webauthn/protocol"

	"github.com/openkaldera/kaldera/platform/internal/auth"
)

// totpNow is the code an authenticator app shows for secret (base32) at step offset from now.
func totpNow(t *testing.T, secret string, offset int64) string {
	t.Helper()
	raw, err := b32.DecodeString(secret)
	if err != nil {
		t.Fatal(err)
	}
	return totpCode(raw, totpStep(time.Now())+offset)
}

func strs(v any) []string {
	var out []string
	for _, x := range v.([]any) {
		out = append(out, x.(string))
	}
	return out
}

// TestMFAFlows runs sign-in, enrolment, step-up and reset against PostgreSQL (TEST_POSTGRES_URL).
func TestMFAFlows(t *testing.T) {
	e := newSettingsEnv(t)
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(prev) })
	key := bytes.Repeat([]byte{9}, 32)
	if err := e.svc.ConfigureMFA(MFAConfig{Key: key, RPID: testRPID, Origins: []string{testOrigin}}); err != nil {
		t.Fatal(err)
	}
	var secrets []string
	login := func(email, pw string) map[string]any {
		t.Helper()
		code, got := e.do("POST", "/v1/auth/login", "", map[string]any{"email": email, "password": pw})
		if code != 200 {
			t.Fatalf("login %s: %d %v", email, code, got)
		}
		return got
	}

	// An administrator without a factor must enrol before getting a session.
	got := login("admin@x.test", "admin-password-123")
	if got["mfa"] != "enrol" || got["token"] != nil || !slices.Contains(strs(got["methods"]), MethodPasskey) {
		t.Fatalf("admin sign-in: %v", got)
	}
	ticket := got["ticket"].(string)
	secrets = append(secrets, ticket)
	if code, _ := e.do("POST", "/v1/auth/mfa/challenge", "", map[string]any{"ticket": ticket}); code != 401 {
		t.Fatalf("an enrolment ticket started a verification: %d", code)
	}
	code, setup := e.do("POST", "/v1/me/mfa/totp/options", "", map[string]any{"ticket": ticket})
	if code != 200 || !strings.HasPrefix(setup["uri"].(string), "otpauth://totp/") {
		t.Fatalf("totp options: %d %v", code, setup)
	}
	secret := setup["secret"].(string)
	secrets = append(secrets, secret)
	if code, got := e.do("POST", "/v1/me/mfa/totp", "", map[string]any{"ticket": ticket, "challenge_id": setup["challenge_id"], "code": "000000"}); code != 401 || got["code"] != "mfa_invalid" {
		t.Fatalf("wrong first code: %d %v", code, got)
	}
	first := totpNow(t, secret, 0)
	code, enrolled := e.do("POST", "/v1/me/mfa/totp", "", map[string]any{"ticket": ticket, "challenge_id": setup["challenge_id"], "code": first})
	if code != 201 {
		t.Fatalf("enrol totp: %d %v", code, enrolled)
	}
	codes := strs(enrolled["recovery_codes"])
	secrets = append(secrets, codes...)
	grant := enrolled["grant"].(map[string]any)
	if len(codes) != recoveryCodeCount || !slices.Contains(strs(grant["amr"]), auth.AMRMFA) || grant["auth_time"] == nil {
		t.Fatalf("enrolment answer: %v", enrolled)
	}
	adminMFA := grant["token"].(string)
	if code, _ := e.do("POST", "/v1/me/mfa/totp/options", "", map[string]any{"ticket": ticket}); code != 401 {
		t.Fatalf("the enrolment ticket was used twice: %d", code)
	}

	// The next sign-in asks for the factor. The code already used is a replay.
	got = login("admin@x.test", "admin-password-123")
	if got["mfa"] != "verify" || !slices.Equal(strs(got["methods"]), []string{MethodTOTP, MethodRecovery}) {
		t.Fatalf("second sign-in: %v", got)
	}
	ticket = got["ticket"].(string)
	if code, got := e.do("POST", "/v1/auth/mfa/verify", "", map[string]any{"ticket": ticket, "method": "totp", "code": first}); code != 401 || got["code"] != "mfa_invalid" {
		t.Fatalf("replayed code: %d %v", code, got)
	}
	code, got = e.do("POST", "/v1/auth/mfa/verify", "", map[string]any{"ticket": ticket, "method": "recovery", "code": strings.ToUpper(codes[0])})
	if code != 200 || got["recovery_codes_remaining"].(float64) != recoveryCodeCount-1 || !slices.Contains(strs(got["amr"]), "rcv") {
		t.Fatalf("recovery code: %d %v", code, got)
	}
	ticket = login("admin@x.test", "admin-password-123")["ticket"].(string)
	if code, _ := e.do("POST", "/v1/auth/mfa/verify", "", map[string]any{"ticket": ticket, "method": "recovery", "code": codes[0]}); code != 401 {
		t.Fatalf("a recovery code worked twice: %d", code)
	}
	// Five wrong answers end the ticket.
	for range maxTicketAttempts - 1 {
		e.do("POST", "/v1/auth/mfa/verify", "", map[string]any{"ticket": ticket, "method": "totp", "code": "111111"})
	}
	if code, got := e.do("POST", "/v1/auth/mfa/verify", "", map[string]any{"ticket": ticket, "method": "recovery", "code": codes[1]}); code != 401 || got["code"] != "ticket_expired" {
		t.Fatalf("after too many attempts: %d %v", code, got)
	}
	e.svc.limits.reset("mfa:admin@x.test")

	// Critical IAM changes need a recent second factor; a password-only token gets the step-up error, never 401.
	bind := map[string]any{"bindings": []map[string]any{{"resource": platformName, "role": "analyst", "principal": "user:viewer@x.test"}}}
	if code, got := e.do("PUT", "/v1/bindings", e.admin, bind); code != 403 || got["code"] != auth.StepUpCode {
		t.Fatalf("bindings without a second factor: %d %v", code, got)
	}
	if code, got := e.do("PUT", "/v1/bindings", adminMFA, bind); code != 200 && code != 204 {
		t.Fatalf("bindings with one: %d %v", code, got)
	}
	members := []map[string]any{{"user": "viewer@x.test"}}
	if code, got := e.do("POST", "/v1/groups", e.admin, map[string]any{"id": "duty", "display_name": "Duty", "members": members}); code != 403 || got["code"] != auth.StepUpCode {
		t.Fatalf("group created with members without a second factor: %d %v", code, got)
	}
	if code, got := e.do("POST", "/v1/groups", e.admin, map[string]any{"id": "duty", "display_name": "Duty"}); code != 201 {
		t.Fatalf("empty group: %d %v", code, got)
	}
	if code, got := e.do("PUT", "/v1/groups/duty", e.admin, map[string]any{"display_name": "Duty", "members": members}); code != 403 || got["code"] != auth.StepUpCode {
		t.Fatalf("members through the group update without a second factor: %d %v", code, got)
	}
	if code, got := e.do("PUT", "/v1/groups/duty", e.admin, map[string]any{"display_name": "Duty desk"}); code != 200 {
		t.Fatalf("rename without members: %d %v", code, got)
	}
	if code, got := e.do("PUT", "/v1/groups/duty", adminMFA, map[string]any{"display_name": "Duty desk", "members": members}); code != 200 {
		t.Fatalf("members with a second factor: %d %v", code, got)
	}

	// A passkey added later needs the recent factor too, and gives no new recovery codes.
	if code, _ := e.do("POST", "/v1/me/mfa/passkeys/options", e.admin, nil); code != 403 {
		t.Fatalf("passkey options without a recent factor: %d", code)
	}
	code, opts := e.do("POST", "/v1/me/mfa/passkeys/options", adminMFA, nil)
	if code != 200 {
		t.Fatalf("passkey options: %d %v", code, opts)
	}
	var creation protocol.CredentialCreation
	b, _ := json.Marshal(opts["options"])
	if err := json.Unmarshal(b, &creation); err != nil {
		t.Fatal(err)
	}
	v := newVirtualAuthenticator(t)
	code, added := e.do("POST", "/v1/me/mfa/passkeys", adminMFA, map[string]any{"challenge_id": opts["challenge_id"], "name": "YubiKey", "credential": json.RawMessage(v.create(&creation))})
	if code != 201 || added["recovery_codes"] != nil || added["passkey"].(map[string]any)["name"] != "YubiKey" {
		t.Fatalf("add passkey: %d %v", code, added)
	}
	pkID := added["passkey"].(map[string]any)["id"].(string)

	// Step-up with the passkey: the same session, a fresh auth_time.
	before, _ := e.svc.Verify(e.admin)
	code, ch := e.do("POST", "/v1/auth/mfa/challenge", e.admin, nil)
	if code != 200 || ch["webauthn"] == nil {
		t.Fatalf("challenge: %d %v", code, ch)
	}
	var assertion protocol.CredentialAssertion
	b, _ = json.Marshal(ch["webauthn"])
	if err := json.Unmarshal(b, &assertion); err != nil {
		t.Fatal(err)
	}
	code, got = e.do("POST", "/v1/auth/mfa/verify", e.admin, map[string]any{"method": "webauthn", "challenge_id": ch["challenge_id"], "credential": json.RawMessage(v.get(&assertion))})
	if code != 200 {
		t.Fatalf("passkey step-up: %d %v", code, got)
	}
	stepped := got["token"].(string)
	after, _ := e.svc.Verify(stepped)
	if after.ExpiresAt != before.ExpiresAt || !slices.Contains(after.AMR, "hwk") || after.AuthTime < before.IssuedAt {
		t.Fatalf("stepped-up claims %+v", after)
	}
	// The same assertion cannot be used twice.
	if code, _ := e.do("POST", "/v1/auth/mfa/verify", e.admin, map[string]any{"method": "webauthn", "challenge_id": ch["challenge_id"], "credential": json.RawMessage(v.get(&assertion))}); code != 401 {
		t.Fatalf("a passkey challenge was used twice: %d", code)
	}
	// An app's token carries the second factor.
	if code, x := e.do("POST", "/v1/tokens:exchange", stepped, map[string]any{"audience": "access"}); code == 200 {
		c, _ := e.svc.Verify(x["token"].(string))
		if !slices.Contains(c.AMR, auth.AMRMFA) || c.AuthTime != after.AuthTime {
			t.Fatalf("exchanged claims %+v", c)
		}
	}

	// Removing factors: a step-up first; never the last one of a person who must have MFA.
	if code, _ := e.do("DELETE", "/v1/me/mfa/totp", e.admin, nil); code != 403 {
		t.Fatalf("remove totp without step-up: %d", code)
	}
	if code, _ := e.do("DELETE", "/v1/me/mfa/totp", stepped, nil); code != 204 {
		t.Fatalf("remove totp: %d", code)
	}
	if code, got := e.do("DELETE", "/v1/me/mfa/passkeys/"+pkID, stepped, nil); code != 409 || got["code"] != "mfa_last_factor" {
		t.Fatalf("remove the last factor: %d %v", code, got)
	}
	code, st := e.do("GET", "/v1/me/mfa", stepped, nil)
	if code != 200 || st["enrolled"] != true || st["required"] != true || st["recent"] != true || len(st["passkeys"].([]any)) != 1 || st["totp"] != nil {
		t.Fatalf("status: %d %v", code, st)
	}

	// The viewer is not required to: their password gives a session, and they may enrol on their own.
	got = login("viewer@x.test", "viewer-password-123")
	if got["token"] == nil {
		t.Fatalf("viewer sign-in: %v", got)
	}
	viewer := got["token"].(string)
	_, vs := e.do("POST", "/v1/me/mfa/totp/options", viewer, nil)
	secrets = append(secrets, vs["secret"].(string))
	if code, _ := e.do("POST", "/v1/me/mfa/totp", viewer, map[string]any{"challenge_id": vs["challenge_id"], "code": totpNow(t, vs["secret"].(string), -1)}); code != 201 {
		t.Fatalf("viewer enrols with a phone 30 s slow: %d", code)
	}
	_, users := e.do("GET", "/v1/users", stepped, nil)
	for _, u := range users["users"].([]any) {
		if m := u.(map[string]any); m["email"] == "viewer@x.test" && m["mfa_enrolled"] != true {
			t.Fatalf("users list: %v", m)
		}
	}

	// An administrator resets it, with a recent factor of their own; the viewer signs in with the password again.
	if code, got := e.do("DELETE", "/v1/users/viewer@x.test/mfa", e.admin, nil); code != 403 || got["code"] != auth.StepUpCode {
		t.Fatalf("reset without step-up: %d %v", code, got)
	}
	if code, _ := e.do("DELETE", "/v1/users/viewer@x.test/mfa", viewer, nil); code != 403 {
		t.Fatalf("a viewer reset MFA: %d", code)
	}
	if code, _ := e.do("DELETE", "/v1/users/viewer@x.test/mfa", stepped, nil); code != 204 {
		t.Fatalf("reset: %d", code)
	}
	if got := login("viewer@x.test", "viewer-password-123"); got["token"] == nil {
		t.Fatalf("after the reset: %v", got)
	}

	// Required for everyone: changing the policy needs a step-up, and the viewer must enrol at the next sign-in.
	cur, _ := e.svc.GetSettings(context.Background())
	doc := cur.Settings
	doc.Security.MFA = "required"
	if code, _ := e.do("PUT", "/v1/settings", e.admin, map[string]any{"version": cur.Version, "settings": doc}); code != 403 {
		t.Fatalf("policy change without step-up: %d", code)
	}
	if code, got := e.do("PUT", "/v1/settings", stepped, map[string]any{"version": cur.Version, "settings": doc}); code != 200 {
		t.Fatalf("policy change: %d %v", code, got)
	}
	if got := login("viewer@x.test", "viewer-password-123"); got["mfa"] != "enrol" {
		t.Fatalf("required for all: %v", got)
	}

	// Every change is audited.
	events, err := e.svc.Audit(context.Background(), 200)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, ev := range events {
		seen[ev.Action] = true
	}
	for _, a := range []string{"mfa.totp.add", "mfa.passkey.add", "mfa.totp.remove", "session.created", "session.failed", "mfa.step_up", "mfa.recovery.use", "mfa.reset", "settings.update"} {
		if !seen[a] {
			t.Errorf("no %s in the audit log", a)
		}
	}
	// No secret reaches the logs or the audit trail.
	var trail strings.Builder
	for _, ev := range events {
		trail.WriteString(ev.Detail + " " + ev.Target + "\n")
	}
	for _, sec := range secrets {
		norm := normaliseRecoveryCode(sec)
		if strings.Contains(logs.String(), sec) || strings.Contains(trail.String(), sec) || strings.Contains(strings.ReplaceAll(logs.String(), "-", ""), norm) {
			t.Errorf("a secret was written out: %.6s…", sec)
		}
	}
}
