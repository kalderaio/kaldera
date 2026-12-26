package iam

// Second factors for people: passkeys (WebAuthn, the primary method; no outside service, so it works air-gapped),
// TOTP authenticator apps as the fallback, and recovery codes shown once. There is no email or SMS code: both are
// phishable and depend on systems that may be down in a crisis.
//
// A sign-in with a factor enrolled takes two steps: the password yields a short ticket, the second factor turns it
// into a token whose amr includes mfa. A person for whom MFA is required and who has none gets an enrolment ticket
// instead, and a token only once a factor is set up. A signed-in person proves a factor again (step-up) for a fresh
// auth_time; services check that locally for critical actions.

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/jackc/pgx/v5"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// MFAConfig configures second factors. Key is required; without RPID passkeys are unavailable and TOTP remains.
type MFAConfig struct {
	// Key is 32 bytes from the secret store: it seals TOTP secrets and keys the recovery-code hashes.
	Key []byte
	// RPID is the console's hostname; Origins are its https origins, e.g. https://console.example.org.
	RPID    string
	RPName  string
	Origins []string
}

type mfaConfig struct {
	keys *mfaKeys
	wa   *webauthn.WebAuthn
}

// ConfigureMFA enables second factors. Without it, sign-in is by password only.
func (s *Service) ConfigureMFA(c MFAConfig) error {
	keys, err := newMFAKeys(c.Key)
	if err != nil {
		return err
	}
	m := &mfaConfig{keys: keys}
	if c.RPID != "" {
		if len(c.Origins) == 0 {
			return errors.New("iam: passkeys need the console's origins")
		}
		m.wa, err = webauthn.New(&webauthn.Config{
			RPID:                  c.RPID,
			RPDisplayName:         cmp.Or(c.RPName, c.RPID),
			RPOrigins:             c.Origins,
			AttestationPreference: protocol.PreferNoAttestation,
			AuthenticatorSelection: protocol.AuthenticatorSelection{
				ResidentKey:      protocol.ResidentKeyRequirementPreferred,
				UserVerification: protocol.VerificationPreferred,
			},
		})
		if err != nil {
			return fmt.Errorf("iam: passkeys: %w", err)
		}
	}
	s.mfa = m
	s.seals.key = keys.audit
	return nil
}

const (
	ticketTTL         = 10 * time.Minute
	challengeTTL      = 10 * time.Minute
	maxTicketAttempts = 5
	// maxMFAFailures is per person, over the sign-in throttling window.
	maxMFAFailures = 10
)

const (
	ticketVerify = "verify"
	ticketEnrol  = "enrol"

	chPasskeyAdd   = "passkey.add"
	chPasskeyLogin = "passkey.login"
	chTOTPAdd      = "totp.add"

	MethodPasskey  = "webauthn"
	MethodTOTP     = "totp"
	MethodRecovery = "recovery"
)

// amrOf is the RFC 8176 value for each method.
var amrOf = map[string]string{MethodPasskey: "hwk", MethodTOTP: "otp", MethodRecovery: "rcv"}

var (
	ErrMFAInvalid       = errors.New("the code or key was not accepted")
	ErrTicketGone       = errors.New("this sign-in has expired; sign in again")
	ErrLastFactor       = errors.New("two-step sign-in is required for you: add another method before removing this one")
	ErrMFAOff           = errors.New("two-step sign-in is not configured on this installation")
	ErrPasskeysOff      = errors.New("passkeys are not configured on this installation")
	ErrAlreadyEnrolled  = errors.New("a second factor is already set up")
	ErrTOTPExists       = errors.New("an authenticator app is already set up; remove it first")
	ErrChallengeExpired = errors.New("this set-up has expired; start again")
)

// Passkey is an enrolled WebAuthn credential, without its key material.
type Passkey struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	CreatedAt  time.Time  `json:"created_at"`
	LastUsedAt *time.Time `json:"last_used_at"`
	// Synced passkeys are backed up by a platform (iCloud Keychain, Google Password Manager) rather than bound to
	// one device.
	Synced bool `json:"synced"`
}

type TOTPInfo struct {
	CreatedAt  time.Time  `json:"created_at"`
	LastUsedAt *time.Time `json:"last_used_at"`
}

type factors struct {
	passkeys     []Passkey
	creds        []webauthn.Credential
	totp         *TOTPInfo
	recoveryLeft int
}

func (f factors) enrolled() bool { return len(f.passkeys) > 0 || f.totp != nil }

func (f factors) count() int {
	n := len(f.passkeys)
	if f.totp != nil {
		n++
	}
	return n
}

// methods are what the person can prove at sign-in.
func (s *Service) methods(f factors) []string {
	out := []string{}
	if len(f.passkeys) > 0 && s.mfa.wa != nil {
		out = append(out, MethodPasskey)
	}
	if f.totp != nil {
		out = append(out, MethodTOTP)
	}
	if f.recoveryLeft > 0 && f.enrolled() {
		out = append(out, MethodRecovery)
	}
	return out
}

// enrollable are the methods a person can set up here.
func (s *Service) enrollable() []string {
	if s.mfa.wa != nil {
		return []string{MethodPasskey, MethodTOTP}
	}
	return []string{MethodTOTP}
}

func (s *Service) factors(ctx context.Context, q dbtx, userID int64) (factors, error) {
	var f factors
	rows, err := q.Query(ctx, `SELECT id, name, credential, created_at, last_used_at FROM user_passkeys WHERE user_id = $1 ORDER BY id`, userID)
	if err != nil {
		return f, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var raw []byte
		var p Passkey
		if err := rows.Scan(&id, &p.Name, &raw, &p.CreatedAt, &p.LastUsedAt); err != nil {
			return f, err
		}
		var c webauthn.Credential
		if err := json.Unmarshal(raw, &c); err != nil {
			return f, fmt.Errorf("iam: passkey %d: %w", id, err)
		}
		p.ID, p.Synced = passkeyID(id), c.Flags.BackupEligible
		f.passkeys = append(f.passkeys, p)
		f.creds = append(f.creds, c)
	}
	if err := rows.Err(); err != nil {
		return f, err
	}
	var t TOTPInfo
	err = q.QueryRow(ctx, `SELECT created_at, last_used_at FROM user_totp WHERE user_id = $1`, userID).Scan(&t.CreatedAt, &t.LastUsedAt)
	switch {
	case err == nil:
		f.totp = &t
	case !isNoRows(err):
		return f, err
	}
	err = q.QueryRow(ctx, `SELECT count(*) FROM user_recovery_codes WHERE user_id = $1 AND used_at IS NULL`, userID).Scan(&f.recoveryLeft)
	return f, err
}

func passkeyID(id int64) string { return "pk-" + strconv.FormatInt(id, 10) }

func parsePasskeyID(id string) (int64, bool) {
	n, err := strconv.ParseInt(strings.TrimPrefix(id, "pk-"), 10, 64)
	return n, err == nil && strings.HasPrefix(id, "pk-")
}

// highImpact are the permissions whose holders must use a second factor whatever the policy: administration of
// the platform and IAM, issuing VONAs and public warnings, publishing alert levels, and remote access.
var highImpact = []authz.Request{
	{Permission: "iam.settings.update", Resource: platformName},
	{Permission: "aviation.notices.send", Resource: platformName},
	{Permission: "broadcast.messages.send", Resource: platformName},
	{Permission: "broadcast.pages.send", Resource: platformName},
	{Permission: "events.assessments.review", Resource: resname.MustBuild("catalogue", "main")},
}

// MFARequired reports whether principal must have a second factor: by the platform policy, or for holding a
// high-impact permission.
func (s *Service) MFARequired(ctx context.Context, principal string) (bool, error) {
	set, err := s.GetSettings(ctx)
	if err != nil {
		return false, err
	}
	if mfaPolicy(set.Settings.Security.MFA) == "required" {
		return true, nil
	}
	if s.authz == nil {
		return false, nil
	}
	held, err := s.authz.BatchCheck(ctx, principal, highImpact)
	if err != nil {
		return false, err
	}
	if slices.Contains(held, true) {
		return true, nil
	}
	targets, err := s.authz.ListObjects(ctx, principal, "access.certificates.create")
	return len(targets) > 0, err
}

func mfaPolicy(v string) string {
	if v == "required" {
		return v
	}
	return "optional"
}

// SignInResult is a token, or a ticket for the next step (MFA verify or enrol, or password to replace a temporary one).
type SignInResult struct {
	Token           string
	ExpiresAt       time.Time
	MFA             string
	Ticket          string
	TicketExpiresAt time.Time
	Methods         []string
}

// SignIn checks the password and decides whether a second step is needed.
func (s *Service) SignIn(ctx context.Context, email, password string, from signInFrom) (SignInResult, error) {
	a, err := s.checkPassword(ctx, email, password)
	if err != nil {
		return SignInResult{}, err
	}
	if a.temporaryUntil != nil {
		t, exp, err := s.newTicket(ctx, a.id, ticketPassword)
		return SignInResult{MFA: ticketPassword, Ticket: t, TicketExpiresAt: exp, Methods: []string{}}, err
	}
	return s.afterPassword(ctx, a, from)
}

// afterPassword goes on once the password was right: a session, or a ticket for the second factor.
func (s *Service) afterPassword(ctx context.Context, a account, from signInFrom) (SignInResult, error) {
	now := s.now()
	if s.mfa == nil {
		return s.passwordSession(ctx, a, from, now)
	}
	f, err := s.factors(ctx, s.db, a.id)
	if err != nil {
		return SignInResult{}, err
	}
	purpose, methods := "", []string(nil)
	switch {
	case f.enrolled():
		purpose, methods = ticketVerify, s.methods(f)
	default:
		required, err := s.MFARequired(ctx, "user:"+a.email)
		if err != nil {
			// Critical actions still need a step-up, which needs a factor; the sign-in itself goes on.
			slog.Warn("iam: could not tell whether MFA is required; signing in without", "err", err)
		}
		if required {
			purpose, methods = ticketEnrol, s.enrollable()
		}
	}
	if purpose == "" {
		return s.passwordSession(ctx, a, from, now)
	}
	t, exp, err := s.newTicket(ctx, a.id, purpose)
	return SignInResult{MFA: purpose, Ticket: t, TicketExpiresAt: exp, Methods: methods}, err
}

func (s *Service) passwordSession(ctx context.Context, a account, from signInFrom, now time.Time) (SignInResult, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return SignInResult{}, err
	}
	defer tx.Rollback(ctx)
	id, err := s.createSession(ctx, tx, a, "password", from)
	if err != nil {
		return SignInResult{}, err
	}
	tok, exp, err := s.signUser(a, id, now.Add(UserTokenTTL), []string{"pwd"}, now)
	if err != nil {
		return SignInResult{}, err
	}
	return SignInResult{Token: tok, ExpiresAt: exp}, tx.Commit(ctx)
}

func (s *Service) newTicket(ctx context.Context, userID int64, purpose string) (string, time.Time, error) {
	now := s.now()
	if _, err := s.db.Exec(ctx, `DELETE FROM mfa_tickets WHERE expires_at < $1`, now); err != nil {
		return "", time.Time{}, err
	}
	tok, h := randomToken()
	exp := now.Add(ticketTTL)
	_, err := s.db.Exec(ctx, `INSERT INTO mfa_tickets (id_hash, user_id, purpose, expires_at) VALUES ($1, $2, $3, $4)`, h, userID, purpose, exp)
	return tok, exp, err
}

type ticket struct {
	value   string
	purpose string
	a       account
}

// ticket returns a live ticket's account, or ErrTicketGone.
func (s *Service) ticket(ctx context.Context, value string) (ticket, error) {
	var t ticket
	var email string
	var attempts int
	var exp time.Time
	err := s.db.QueryRow(ctx, `SELECT t.purpose, t.attempts, t.expires_at, u.email FROM mfa_tickets t JOIN users u ON u.id = t.user_id
		WHERE t.id_hash = $1`, tokenHash(value)).Scan(&t.purpose, &attempts, &exp, &email)
	if isNoRows(err) || (err == nil && (attempts >= maxTicketAttempts || !s.now().Before(exp))) {
		return t, ErrTicketGone
	}
	if err != nil {
		return t, err
	}
	t.value = value
	t.a, err = s.activeAccount(ctx, email)
	if errors.Is(err, ErrInactive) {
		return t, ErrTicketGone
	}
	return t, err
}

func (s *Service) ticketFailed(ctx context.Context, value string) {
	if _, err := s.db.Exec(ctx, `UPDATE mfa_tickets SET attempts = attempts + 1 WHERE id_hash = $1`, tokenHash(value)); err != nil {
		slog.Warn("iam: could not count a failed second factor", "err", err)
	}
}

func (s *Service) putChallenge(ctx context.Context, userID int64, purpose, data string) (string, error) {
	now := s.now()
	if _, err := s.db.Exec(ctx, `DELETE FROM mfa_challenges WHERE expires_at < $1`, now); err != nil {
		return "", err
	}
	id, h := randomToken()
	_, err := s.db.Exec(ctx, `INSERT INTO mfa_challenges (id_hash, user_id, purpose, data, expires_at) VALUES ($1, $2, $3, $4, $5)`,
		h, userID, purpose, data, now.Add(challengeTTL))
	return id, err
}

// challenge reads a live challenge; take also removes it, so it is used once.
func (s *Service) challenge(ctx context.Context, q dbtx, id string, userID int64, purpose string, take bool) (string, error) {
	sql := `SELECT data FROM mfa_challenges WHERE id_hash = $1 AND user_id = $2 AND purpose = $3 AND expires_at > $4`
	if take {
		sql = `DELETE FROM mfa_challenges WHERE id_hash = $1 AND user_id = $2 AND purpose = $3 AND expires_at > $4 RETURNING data`
	}
	var data string
	err := q.QueryRow(ctx, sql, tokenHash(id), userID, purpose, s.now()).Scan(&data)
	if isNoRows(err) {
		return "", ErrChallengeExpired
	}
	return data, err
}

// waUser is a person as WebAuthn sees them. The user handle is the row id, never the email.
type waUser struct {
	a     account
	name  string
	creds []webauthn.Credential
}

func (u waUser) WebAuthnID() []byte {
	b := make([]byte, 8)
	binary.BigEndian.PutUint64(b, uint64(u.a.id))
	return b
}
func (u waUser) WebAuthnName() string                       { return u.a.email }
func (u waUser) WebAuthnDisplayName() string                { return cmp.Or(u.name, u.a.email) }
func (u waUser) WebAuthnCredentials() []webauthn.Credential { return u.creds }

func (s *Service) displayName(ctx context.Context, userID int64) string {
	var n string
	_ = s.db.QueryRow(ctx, `SELECT display_name FROM users WHERE id = $1`, userID).Scan(&n)
	return n
}

// MFAChallenge starts a second-factor proof: a WebAuthn assertion when the person has passkeys.
type MFAChallenge struct {
	ID       string                        `json:"challenge_id"`
	Methods  []string                      `json:"methods"`
	WebAuthn *protocol.CredentialAssertion `json:"webauthn"`
}

func (s *Service) Challenge(ctx context.Context, a account) (MFAChallenge, error) {
	if s.mfa == nil {
		return MFAChallenge{}, ErrMFAOff
	}
	f, err := s.factors(ctx, s.db, a.id)
	if err != nil {
		return MFAChallenge{}, err
	}
	out := MFAChallenge{Methods: s.methods(f)}
	if len(f.creds) == 0 || s.mfa.wa == nil {
		return out, nil
	}
	assertion, sess, err := s.mfa.wa.BeginLogin(waUser{a: a, creds: f.creds}, webauthn.WithUserVerification(protocol.VerificationPreferred))
	if err != nil {
		return MFAChallenge{}, err
	}
	data, _ := json.Marshal(sess)
	if out.ID, err = s.putChallenge(ctx, a.id, chPasskeyLogin, string(data)); err != nil {
		return MFAChallenge{}, err
	}
	out.WebAuthn = assertion
	return out, nil
}

// MFAProof is one second factor: a passkey assertion (ChallengeID and Credential), a TOTP code or a recovery code.
type MFAProof struct {
	Method      string          `json:"method"`
	ChallengeID string          `json:"challenge_id"`
	Credential  json.RawMessage `json:"credential"`
	Code        string          `json:"code"`
}

// verifyFactor checks p for a and records its use in tx. It returns ErrMFAInvalid for a wrong proof.
func (s *Service) verifyFactor(ctx context.Context, tx pgx.Tx, a account, p MFAProof) (recoveryLeft int, err error) {
	now := s.now()
	switch p.Method {
	case MethodTOTP:
		var sealed string
		var last int64
		err := tx.QueryRow(ctx, `SELECT secret_sealed, last_step FROM user_totp WHERE user_id = $1 FOR UPDATE`, a.id).Scan(&sealed, &last)
		if isNoRows(err) {
			return 0, ErrMFAInvalid
		}
		if err != nil {
			return 0, err
		}
		secret, err := s.mfa.keys.open(sealed, a.id)
		if err != nil {
			return 0, err
		}
		step, ok := totpMatch(secret, p.Code, now, last)
		if !ok {
			return 0, ErrMFAInvalid
		}
		_, err = tx.Exec(ctx, `UPDATE user_totp SET last_step = $2, last_used_at = $3 WHERE user_id = $1`, a.id, step, now)
		return 0, err
	case MethodPasskey:
		if s.mfa.wa == nil {
			return 0, ErrPasskeysOff
		}
		data, err := s.challenge(ctx, tx, p.ChallengeID, a.id, chPasskeyLogin, true)
		if errors.Is(err, ErrChallengeExpired) {
			return 0, ErrMFAInvalid
		}
		if err != nil {
			return 0, err
		}
		var sess webauthn.SessionData
		if err := json.Unmarshal([]byte(data), &sess); err != nil {
			return 0, err
		}
		parsed, err := protocol.ParseCredentialRequestResponseBytes(p.Credential)
		if err != nil {
			return 0, ErrMFAInvalid
		}
		f, err := s.factors(ctx, tx, a.id)
		if err != nil {
			return 0, err
		}
		cred, err := s.mfa.wa.ValidateLogin(waUser{a: a, creds: f.creds}, sess, parsed)
		if err != nil {
			return 0, ErrMFAInvalid
		}
		if cred.Authenticator.CloneWarning {
			slog.Warn("iam: passkey signature counter went backwards; refused as a possible clone", "user", userName(a.email))
			return 0, ErrMFAInvalid
		}
		raw, _ := json.Marshal(cred)
		_, err = tx.Exec(ctx, `UPDATE user_passkeys SET credential = $3, last_used_at = $4 WHERE user_id = $1 AND credential_id = $2`,
			a.id, cred.ID, raw, now)
		return 0, err
	case MethodRecovery:
		if s.mfa == nil {
			return 0, ErrMFAOff
		}
		tag, err := tx.Exec(ctx, `UPDATE user_recovery_codes SET used_at = $3 WHERE id = (SELECT id FROM user_recovery_codes
			WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL LIMIT 1)`, a.id, s.mfa.keys.hashRecoveryCode(a.id, p.Code), now)
		if err != nil {
			return 0, err
		}
		if tag.RowsAffected() != 1 {
			return 0, ErrMFAInvalid
		}
		err = tx.QueryRow(ctx, `SELECT count(*) FROM user_recovery_codes WHERE user_id = $1 AND used_at IS NULL`, a.id).Scan(&recoveryLeft)
		return recoveryLeft, err
	}
	return 0, invalid("method is webauthn, totp or recovery")
}

// SignedGrant is a signed token as the API returns it.
type SignedGrant struct {
	Token     string
	ExpiresAt time.Time
	// RecoveryLeft is set after a recovery code was used: how many remain.
	RecoveryLeft *int
}

// VerifySignIn finishes a two-step sign-in: the ticket and a second factor give a new session.
func (s *Service) VerifySignIn(ctx context.Context, ticketValue string, p MFAProof, from signInFrom) (SignedGrant, error) {
	if s.mfa == nil {
		return SignedGrant{}, ErrMFAOff
	}
	t, err := s.ticket(ctx, ticketValue)
	if err != nil {
		return SignedGrant{}, err
	}
	if t.purpose != ticketVerify {
		return SignedGrant{}, ErrTicketGone
	}
	now := s.now()
	g, err := s.proveFactor(ctx, t.a, p, func(tx pgx.Tx) (string, error) {
		if _, err := tx.Exec(ctx, `DELETE FROM mfa_tickets WHERE id_hash = $1`, tokenHash(t.value)); err != nil {
			return "", err
		}
		return s.createSession(ctx, tx, t.a, p.Method, from)
	}, now.Add(UserTokenTTL))
	if errors.Is(err, ErrMFAInvalid) {
		s.ticketFailed(ctx, t.value)
	}
	return g, err
}

// StepUp proves a second factor again for a signed-in person: the same session, with a fresh auth_time.
func (s *Service) StepUp(ctx context.Context, c signedtoken.Claims, p MFAProof) (SignedGrant, error) {
	if s.mfa == nil {
		return SignedGrant{}, ErrMFAOff
	}
	if c.Kind != signedtoken.KindUser {
		return SignedGrant{}, ErrNotSignIn
	}
	a, err := s.activeAccount(ctx, c.Subject)
	if err != nil {
		return SignedGrant{}, err
	}
	return s.proveFactor(ctx, a, p, func(tx pgx.Tx) (string, error) {
		return c.Session, s.audit(ctx, tx, "user:"+a.email, "mfa.step_up", userName(a.email), "method="+p.Method)
	}, time.Unix(c.ExpiresAt, 0))
}

// proveFactor checks the factor and signs a token for the session that record returns.
func (s *Service) proveFactor(ctx context.Context, a account, p MFAProof, record func(pgx.Tx) (string, error), exp time.Time) (SignedGrant, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return SignedGrant{}, err
	}
	defer tx.Rollback(ctx)
	left, err := s.verifyFactor(ctx, tx, a, p)
	if err != nil {
		return SignedGrant{}, err
	}
	session, err := record(tx)
	if err != nil {
		return SignedGrant{}, err
	}
	g := SignedGrant{}
	if p.Method == MethodRecovery {
		if err := s.audit(ctx, tx, "user:"+a.email, "mfa.recovery.use", userName(a.email), fmt.Sprintf("%d left", left)); err != nil {
			return SignedGrant{}, err
		}
		g.RecoveryLeft = &left
	}
	now := s.now()
	if g.Token, g.ExpiresAt, err = s.signUser(a, session, exp, []string{"pwd", auth.AMRMFA, amrOf[p.Method]}, now); err != nil {
		return SignedGrant{}, err
	}
	return g, tx.Commit(ctx)
}

// BeginPasskey starts adding a passkey: the options for navigator.credentials.create.
func (s *Service) BeginPasskey(ctx context.Context, a account) (string, *protocol.CredentialCreation, error) {
	if s.mfa == nil {
		return "", nil, ErrMFAOff
	}
	if s.mfa.wa == nil {
		return "", nil, ErrPasskeysOff
	}
	f, err := s.factors(ctx, s.db, a.id)
	if err != nil {
		return "", nil, err
	}
	u := waUser{a: a, name: s.displayName(ctx, a.id), creds: f.creds}
	creation, sess, err := s.mfa.wa.BeginRegistration(u, webauthn.WithExclusions(webauthn.Credentials(f.creds).CredentialDescriptors()))
	if err != nil {
		return "", nil, err
	}
	data, _ := json.Marshal(sess)
	id, err := s.putChallenge(ctx, a.id, chPasskeyAdd, string(data))
	return id, creation, err
}

// Enrolment is what adding a factor returns: recovery codes when it was the first one (shown once).
type Enrolment struct {
	Passkey       *Passkey
	RecoveryCodes []string
}

// AddPasskey finishes adding a passkey from the authenticator's response.
func (s *Service) AddPasskey(ctx context.Context, a account, challengeID, name string, credential []byte) (Enrolment, error) {
	if s.mfa == nil {
		return Enrolment{}, ErrMFAOff
	}
	if s.mfa.wa == nil {
		return Enrolment{}, ErrPasskeysOff
	}
	name = strings.TrimSpace(name)
	if len([]rune(name)) > 60 {
		return Enrolment{}, invalid("a passkey name is at most 60 characters")
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Enrolment{}, err
	}
	defer tx.Rollback(ctx)
	data, err := s.challenge(ctx, tx, challengeID, a.id, chPasskeyAdd, true)
	if err != nil {
		return Enrolment{}, err
	}
	var sess webauthn.SessionData
	if err := json.Unmarshal([]byte(data), &sess); err != nil {
		return Enrolment{}, err
	}
	parsed, err := protocol.ParseCredentialCreationResponseBytes(credential)
	if err != nil {
		return Enrolment{}, ErrMFAInvalid
	}
	before, err := s.factors(ctx, tx, a.id)
	if err != nil {
		return Enrolment{}, err
	}
	cred, err := s.mfa.wa.CreateCredential(waUser{a: a, creds: before.creds}, sess, parsed)
	if err != nil {
		return Enrolment{}, ErrMFAInvalid
	}
	if name == "" {
		name = "Passkey " + strconv.Itoa(len(before.passkeys)+1)
	}
	raw, _ := json.Marshal(cred)
	p := Passkey{Name: name, CreatedAt: s.now(), Synced: cred.Flags.BackupEligible}
	var id int64
	if err := tx.QueryRow(ctx, `INSERT INTO user_passkeys (user_id, credential_id, name, credential, created_at) VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (credential_id) DO NOTHING RETURNING id`, a.id, cred.ID, name, raw, p.CreatedAt).Scan(&id); err != nil {
		if isNoRows(err) {
			return Enrolment{}, invalid("this passkey is already registered")
		}
		return Enrolment{}, err
	}
	p.ID = passkeyID(id)
	e := Enrolment{Passkey: &p}
	if err := s.afterEnrol(ctx, tx, a, before, &e, "mfa.passkey.add", name); err != nil {
		return Enrolment{}, err
	}
	return e, tx.Commit(ctx)
}

func (s *Service) afterEnrol(ctx context.Context, tx pgx.Tx, a account, before factors, e *Enrolment, action, detail string) error {
	if err := s.audit(ctx, tx, "user:"+a.email, action, userName(a.email), detail); err != nil {
		return err
	}
	if before.enrolled() {
		return nil
	}
	codes, err := s.replaceRecoveryCodes(ctx, tx, a)
	e.RecoveryCodes = codes
	return err
}

func (s *Service) replaceRecoveryCodes(ctx context.Context, tx pgx.Tx, a account) ([]string, error) {
	if _, err := tx.Exec(ctx, `DELETE FROM user_recovery_codes WHERE user_id = $1`, a.id); err != nil {
		return nil, err
	}
	codes := make([]string, recoveryCodeCount)
	for i := range codes {
		codes[i] = newRecoveryCode()
		if _, err := tx.Exec(ctx, `INSERT INTO user_recovery_codes (user_id, code_hash) VALUES ($1, $2)`, a.id, s.mfa.keys.hashRecoveryCode(a.id, codes[i])); err != nil {
			return nil, err
		}
	}
	return codes, nil
}

// TOTPSetup is a new secret awaiting its first code.
type TOTPSetup struct {
	ChallengeID string `json:"challenge_id"`
	Secret      string `json:"secret"`
	URI         string `json:"uri"`
}

func (s *Service) BeginTOTP(ctx context.Context, a account) (TOTPSetup, error) {
	if s.mfa == nil {
		return TOTPSetup{}, ErrMFAOff
	}
	secret := make([]byte, totpSecretN)
	if _, err := rand.Read(secret); err != nil {
		return TOTPSetup{}, err
	}
	id, err := s.putChallenge(ctx, a.id, chTOTPAdd, s.mfa.keys.seal(secret, a.id))
	if err != nil {
		return TOTPSetup{}, err
	}
	issuer := "kaldera"
	if set, err := s.GetSettings(ctx); err == nil {
		issuer = cmp.Or(set.Settings.Observatory.ShortName, set.Settings.Observatory.Name, issuer)
	}
	return TOTPSetup{ChallengeID: id, Secret: b32.EncodeToString(secret), URI: totpURI(issuer, a.email, secret)}, nil
}

// AddTOTP finishes setting up an authenticator app with its first code. A wrong code keeps the set-up open, so the
// person can try again without scanning a new QR code.
func (s *Service) AddTOTP(ctx context.Context, a account, challengeID, code string) (Enrolment, error) {
	if s.mfa == nil {
		return Enrolment{}, ErrMFAOff
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Enrolment{}, err
	}
	defer tx.Rollback(ctx)
	sealed, err := s.challenge(ctx, tx, challengeID, a.id, chTOTPAdd, false)
	if err != nil {
		return Enrolment{}, err
	}
	secret, err := s.mfa.keys.open(sealed, a.id)
	if err != nil {
		return Enrolment{}, err
	}
	step, ok := totpMatch(secret, code, s.now(), 0)
	if !ok {
		return Enrolment{}, ErrMFAInvalid
	}
	before, err := s.factors(ctx, tx, a.id)
	if err != nil {
		return Enrolment{}, err
	}
	if before.totp != nil {
		return Enrolment{}, ErrTOTPExists
	}
	if _, err := tx.Exec(ctx, `DELETE FROM mfa_challenges WHERE id_hash = $1`, tokenHash(challengeID)); err != nil {
		return Enrolment{}, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO user_totp (user_id, secret_sealed, last_step, created_at) VALUES ($1, $2, $3, $4)`,
		a.id, sealed, step, s.now()); err != nil {
		return Enrolment{}, err
	}
	var e Enrolment
	if err := s.afterEnrol(ctx, tx, a, before, &e, "mfa.totp.add", ""); err != nil {
		return Enrolment{}, err
	}
	return e, tx.Commit(ctx)
}

// removeFactor deletes one factor, refusing the last one when MFA is required for the person.
func (s *Service) removeFactor(ctx context.Context, a account, del func(pgx.Tx) (bool, error), action, detail string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	before, err := s.factors(ctx, tx, a.id)
	if err != nil {
		return err
	}
	found, err := del(tx)
	if err != nil {
		return err
	}
	if !found {
		return ErrNotFound
	}
	if before.count() == 1 {
		required, err := s.MFARequired(ctx, "user:"+a.email)
		if err != nil {
			return err
		}
		if required {
			return ErrLastFactor
		}
		if _, err := tx.Exec(ctx, `DELETE FROM user_recovery_codes WHERE user_id = $1`, a.id); err != nil {
			return err
		}
	}
	if err := s.audit(ctx, tx, "user:"+a.email, action, userName(a.email), detail); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Service) RemovePasskey(ctx context.Context, a account, id string) error {
	n, ok := parsePasskeyID(id)
	if !ok {
		return ErrNotFound
	}
	var name string
	return s.removeFactor(ctx, a, func(tx pgx.Tx) (bool, error) {
		err := tx.QueryRow(ctx, `DELETE FROM user_passkeys WHERE id = $1 AND user_id = $2 RETURNING name`, n, a.id).Scan(&name)
		if isNoRows(err) {
			return false, nil
		}
		return err == nil, err
	}, "mfa.passkey.remove", id)
}

func (s *Service) RemoveTOTP(ctx context.Context, a account) error {
	return s.removeFactor(ctx, a, func(tx pgx.Tx) (bool, error) {
		tag, err := tx.Exec(ctx, `DELETE FROM user_totp WHERE user_id = $1`, a.id)
		return tag.RowsAffected() == 1, err
	}, "mfa.totp.remove", "")
}

// RegenerateRecoveryCodes replaces the person's recovery codes; the old ones stop working.
func (s *Service) RegenerateRecoveryCodes(ctx context.Context, a account) ([]string, error) {
	if s.mfa == nil {
		return nil, ErrMFAOff
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	f, err := s.factors(ctx, tx, a.id)
	if err != nil {
		return nil, err
	}
	if !f.enrolled() {
		return nil, invalid("set up a passkey or an authenticator app first")
	}
	codes, err := s.replaceRecoveryCodes(ctx, tx, a)
	if err != nil {
		return nil, err
	}
	if err := s.audit(ctx, tx, "user:"+a.email, "mfa.recovery.regenerate", userName(a.email), ""); err != nil {
		return nil, err
	}
	return codes, tx.Commit(ctx)
}

// ResetMFA removes every second factor of a person, for one who lost them; they enrol again at their next sign-in.
func (s *Service) ResetMFA(ctx context.Context, actor, email string) error {
	email, err := NormaliseEmail(email)
	if err != nil {
		return ErrNotFound
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	id, err := userID(ctx, tx, email)
	if err != nil {
		return err
	}
	var removed []string
	for _, t := range []struct{ table, what string }{
		{"user_passkeys", "passkeys"}, {"user_totp", "authenticator app"}, {"user_recovery_codes", "recovery codes"},
		{"mfa_tickets", ""}, {"mfa_challenges", ""},
	} {
		tag, err := tx.Exec(ctx, `DELETE FROM `+t.table+` WHERE user_id = $1`, id)
		if err != nil {
			return err
		}
		if t.what != "" && tag.RowsAffected() > 0 {
			removed = append(removed, t.what)
		}
	}
	detail := "nothing enrolled"
	if len(removed) > 0 {
		detail = "removed " + strings.Join(removed, ", ")
	}
	if err := s.audit(ctx, tx, actor, "mfa.reset", userName(email), detail); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// MFAStatus is the person's own view of their second factors.
type MFAStatus struct {
	Enrolled          bool      `json:"enrolled"`
	Required          bool      `json:"required"`
	Policy            string    `json:"policy"`
	Recent            bool      `json:"recent"`
	PasskeysAvailable bool      `json:"passkeys_available"`
	Passkeys          []Passkey `json:"passkeys"`
	TOTP              *TOTPInfo `json:"totp"`
	RecoveryLeft      int       `json:"recovery_codes_remaining"`
}

func (s *Service) MFAStatus(ctx context.Context, a account, c signedtoken.Claims) (MFAStatus, error) {
	if s.mfa == nil {
		return MFAStatus{}, ErrMFAOff
	}
	f, err := s.factors(ctx, s.db, a.id)
	if err != nil {
		return MFAStatus{}, err
	}
	set, err := s.GetSettings(ctx)
	if err != nil {
		return MFAStatus{}, err
	}
	required, err := s.MFARequired(ctx, "user:"+a.email)
	if err != nil {
		slog.Warn("iam: could not tell whether MFA is required", "err", err)
	}
	st := MFAStatus{Enrolled: f.enrolled(), Required: required, Policy: mfaPolicy(set.Settings.Security.MFA),
		Recent: tokenOf(c).RecentMFA(s.now(), auth.StepUpMaxAge), PasskeysAvailable: s.mfa.wa != nil,
		Passkeys: f.passkeys, TOTP: f.totp, RecoveryLeft: f.recoveryLeft}
	if st.Passkeys == nil {
		st.Passkeys = []Passkey{}
	}
	return st, nil
}

// tokenOf is the claims as services see them, for the step-up rule.
func tokenOf(c signedtoken.Claims) auth.Token {
	t := auth.Token{Kind: c.Kind, Subject: c.Subject, Actor: c.Actor, AMR: c.AMR}
	if c.AuthTime != 0 {
		t.AuthTime = time.Unix(c.AuthTime, 0)
	}
	return t
}
