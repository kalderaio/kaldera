package iam

import (
	"context"
	"crypto/ed25519"
	"embed"
	"errors"
	"fmt"
	"net/mail"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/migrate"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

// UserTokenTTL is how long a sign-in lasts, unless its session is ended first (sessions.go).
const UserTokenTTL = 8 * time.Hour

// Service is the IAM core, independent of HTTP.
type Service struct {
	db *pgxpool.Pool
	// priv signs tokens, published as kid; keys verifies them.
	priv   ed25519.PrivateKey
	kid    string
	keys   signedtoken.KeySet
	now    func() time.Time
	limits *limiter
	authz  *authz.Authorizer
	mfa    *mfaConfig
}

type User struct {
	Name        string    `json:"name"`
	Principal   string    `json:"principal"`
	Email       string    `json:"email"`
	DisplayName string    `json:"display_name"`
	Disabled    bool      `json:"disabled"`
	CreatedAt   time.Time `json:"created_at"`
	// AvatarVersion changes when the person's picture does; absent without one.
	AvatarVersion int64      `json:"avatar_version,omitempty"`
	ExpiresAt     *time.Time `json:"expires_at"`
	MFAEnrolled   bool       `json:"mfa_enrolled"`
	// PasswordTemporaryUntil is set while the person has yet to replace a password from a reset.
	PasswordTemporaryUntil *time.Time `json:"password_temporary_until"`
}

// dbtx is a transaction or the pool.
type dbtx interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func isNoRows(err error) bool { return errors.Is(err, pgx.ErrNoRows) }

func userName(email string) string { return resname.MustBuild("user", email) }

// principalName is the full name of a principal, for the audit log.
func principalName(p string) string {
	kind, id, _ := strings.Cut(p, ":")
	typ := map[string]string{"user": "user", "service": "service_account", "device": "device", "group": "group"}[kind]
	if n, err := resname.Build(typ, id); err == nil {
		return n
	}
	return p
}

var ErrNotFound = errors.New("not found")

// ErrExists is returned when an email address is already registered.
var ErrExists = errors.New("an account with this email already exists")

// Keys are what IAM signs and verifies tokens with.
type Keys struct {
	// Private signs every token IAM issues. Only IAM holds it.
	Private ed25519.PrivateKey
	// Public holds other keys IAM accepts and publishes: the next one before a rotation, the previous one after.
	Public map[string]ed25519.PublicKey
}

var errNoSigningKey = errors.New("iam: no signing key")

// New connects to IAM's database; roles, groups' memberships and app access are read and written through az.
// keys.Private may be left out by commands that sign nothing, such as migrations.
func New(ctx context.Context, dsn string, keys Keys, az *authz.Authorizer) (*Service, error) {
	s := &Service{now: time.Now, limits: newLimiter(), authz: az, keys: signedtoken.KeySet{Public: map[string]ed25519.PublicKey{}}}
	for kid, k := range keys.Public {
		s.keys.Public[kid] = k
	}
	if keys.Private != nil {
		if len(keys.Private) != ed25519.PrivateKeySize {
			return nil, signedtoken.ErrBadKey
		}
		pub := keys.Private.Public().(ed25519.PublicKey)
		s.priv, s.kid = keys.Private, signedtoken.KeyID(pub)
		if other, ok := s.keys.Public[s.kid]; ok && !other.Equal(pub) {
			return nil, fmt.Errorf("iam: public key %s does not match the signing key", s.kid)
		}
		s.keys.Public[s.kid] = pub
	}
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, fmt.Errorf("iam: connect: %w", err)
	}
	s.db = pool
	if az != nil {
		// IAM narrows external apps' tokens from its own registrations.
		az.WithExternalApps(s, 0)
	}
	return s, nil
}

func (s *Service) Close() { s.db.Close() }

// migrator returns the IAM migration runner.
func (s *Service) migrator() *migrate.PG {
	return &migrate.PG{Pool: s.db, Table: "schema_migrations", LockKey: lockKeyIAM}
}

// lockKeyIAM is the advisory lock for IAM migrations. Other services sharing the server use other keys.
const lockKeyIAM = 0x63646e01 // "cdn" 01

// Migrations returns the embedded migrations, checked for layout and lint.
func Migrations() ([]migrate.Migration, error) {
	ms, err := migrate.Load(migrationFiles, "migrations")
	if err != nil {
		return nil, err
	}
	for _, m := range ms {
		if err := migrate.Lint(m, migrate.Postgres); err != nil {
			return nil, err
		}
	}
	return ms, nil
}

// Migrate applies pending migrations under the advisory lock.
func (s *Service) Migrate(ctx context.Context) ([]int, error) {
	ms, err := Migrations()
	if err != nil {
		return nil, err
	}
	return s.migrator().Up(ctx, ms)
}

// CheckSchema refuses to serve when migrations are pending or an applied one changed.
func (s *Service) CheckSchema(ctx context.Context) error {
	ms, err := Migrations()
	if err != nil {
		return err
	}
	return s.migrator().Check(ctx, ms)
}

func (s *Service) MigrationStatus(ctx context.Context) (migrate.Status, error) {
	ms, err := Migrations()
	if err != nil {
		return migrate.Status{}, err
	}
	return s.migrator().Status(ctx, ms)
}

// Ping checks the database, for the readiness probe.
func (s *Service) Ping(ctx context.Context) error { return s.db.Ping(ctx) }

// Bootstrap creates the first administrator, an admin of the platform, when there are no users yet. It does
// nothing otherwise.
func (s *Service) Bootstrap(ctx context.Context, email, password string) (created bool, err error) {
	var n int
	if err := s.db.QueryRow(ctx, `SELECT count(*) FROM users`).Scan(&n); err != nil {
		return false, err
	}
	if n > 0 {
		return false, nil
	}
	if err := s.insertUser(ctx, "bootstrap", email, "Administrator", password, nil, func(e string) []authz.Tuple {
		return []authz.Tuple{{User: "user:" + e, Relation: "admin", Object: authz.Platform}}
	}); err != nil {
		return false, err
	}
	return true, nil
}

// CreateUser adds a person and grants them bindings (each with the new user as principal), all or nothing. The
// actor must own every resource a binding is on. It returns the temporary password they first sign in with.
func (s *Service) CreateUser(ctx context.Context, actor, email, displayName string, bindings []Binding) (string, time.Time, error) {
	e, err := NormaliseEmail(email)
	if err != nil {
		return "", time.Time{}, err
	}
	if len(bindings) > maxBindings {
		return "", time.Time{}, invalid(fmt.Sprintf("at most %d bindings", maxBindings))
	}
	var tuples []authz.Tuple
	for i := range bindings {
		bindings[i].Principal = "user:" + e
		t, err := s.tupleOf(bindings[i])
		if err != nil {
			return "", time.Time{}, err
		}
		ok, err := s.authz.Check(ctx, actor, "iam.bindings.set", bindings[i].Resource)
		if err != nil {
			return "", time.Time{}, err
		}
		if !ok {
			return "", time.Time{}, fmt.Errorf("%w: granting roles on %s needs owner", ErrForbidden, bindings[i].Resource)
		}
		tuples = append(tuples, t)
	}
	pw, err := temporaryPassword()
	if err != nil {
		return "", time.Time{}, err
	}
	until := s.temporaryUntil()
	if err := s.insertUser(ctx, actor, e, displayName, pw, &until, func(string) []authz.Tuple { return tuples }); err != nil {
		return "", time.Time{}, err
	}
	return pw, until, nil
}

func (s *Service) insertUser(ctx context.Context, actor, email, displayName, password string, temporaryUntil *time.Time, grants func(email string) []authz.Tuple) error {
	email, err := NormaliseEmail(email)
	if err != nil {
		return err
	}
	if len(displayName) > 100 {
		return errors.New("display name must be 100 characters or fewer")
	}
	hash, err := HashPassword(password)
	if err != nil {
		return err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	var id int64
	err = tx.QueryRow(ctx, `INSERT INTO users (email, display_name, password_hash, password_temporary_until) VALUES ($1, $2, $3, $4) RETURNING id`,
		email, displayName, hash, temporaryUntil).Scan(&id)
	if err != nil {
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23505" { // unique_violation on users.email
			return ErrExists
		}
		return err
	}
	tuples := grants(email)
	var granted []string
	for _, t := range tuples {
		granted = append(granted, t.Relation+" on "+t.Object)
	}
	if err := s.audit(ctx, tx, actor, "user.create", userName(email), strings.Join(granted, ", ")); err != nil {
		return err
	}
	if err := s.authz.Write(ctx, tuples, nil); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ListUsers lists every user, or with expiringWithin > 0 only those whose account ends within it.
func (s *Service) ListUsers(ctx context.Context, expiringWithin time.Duration) ([]User, error) {
	if expiringWithin > 0 {
		now := s.now()
		return s.queryUsers(ctx, `WHERE u.expires_at > $1 AND u.expires_at <= $2`, now, now.Add(expiringWithin))
	}
	return s.queryUsers(ctx, "")
}

func (s *Service) getUser(ctx context.Context, email string) (User, error) {
	us, err := s.queryUsers(ctx, `WHERE u.email = $1`, email)
	if err != nil {
		return User{}, err
	}
	if len(us) == 0 {
		return User{}, ErrNotFound
	}
	return us[0], nil
}

func (s *Service) queryUsers(ctx context.Context, where string, args ...any) ([]User, error) {
	rows, err := s.db.Query(ctx, `
		SELECT u.email, u.display_name, u.disabled, u.created_at,
			COALESCE((SELECT (extract(epoch FROM a.updated_at) * 1000)::bigint FROM user_avatars a WHERE a.user_id = u.id), 0),
			u.expires_at, u.password_temporary_until,
			EXISTS (SELECT 1 FROM user_passkeys p WHERE p.user_id = u.id) OR EXISTS (SELECT 1 FROM user_totp t WHERE t.user_id = u.id)
		FROM users u `+where+` ORDER BY u.email`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []User{}
	for rows.Next() {
		var u User
		if err := rows.Scan(&u.Email, &u.DisplayName, &u.Disabled, &u.CreatedAt, &u.AvatarVersion, &u.ExpiresAt, &u.PasswordTemporaryUntil, &u.MFAEnrolled); err != nil {
			return nil, err
		}
		u.Name, u.Principal = userName(u.Email), "user:"+u.Email
		out = append(out, u)
	}
	return out, rows.Err()
}

// UserUpdate changes only what is set. SetExpiry with a nil ExpiresAt removes the expiry.
type UserUpdate struct {
	SetExpiry bool
	ExpiresAt *time.Time
	// Disabled stops the person at once, sessions included, until it is set back.
	Disabled *bool
}

func (s *Service) UpdateUser(ctx context.Context, actor, email string, upd UserUpdate) (User, error) {
	email, err := NormaliseEmail(email)
	if err != nil {
		return User{}, ErrNotFound
	}
	if upd.SetExpiry && upd.ExpiresAt != nil && !upd.ExpiresAt.After(s.now()) {
		return User{}, invalid("expires_at must be in the future")
	}
	if upd.Disabled != nil && *upd.Disabled && actor == "user:"+email {
		return User{}, errOwnDisable
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return User{}, err
	}
	defer tx.Rollback(ctx)
	id, err := userID(ctx, tx, email)
	if err != nil {
		return User{}, err
	}
	if upd.SetExpiry {
		if _, err := tx.Exec(ctx, `UPDATE users SET expires_at = $2 WHERE id = $1`, id, upd.ExpiresAt); err != nil {
			return User{}, err
		}
		detail := "none"
		if upd.ExpiresAt != nil {
			detail = upd.ExpiresAt.UTC().Format(time.RFC3339)
		}
		if err := s.audit(ctx, tx, actor, "user.expiry", userName(email), detail); err != nil {
			return User{}, err
		}
	}
	if upd.Disabled != nil {
		tag, err := tx.Exec(ctx, `UPDATE users SET disabled = $2 WHERE id = $1 AND disabled <> $2`, id, *upd.Disabled)
		if err != nil {
			return User{}, err
		}
		action, detail := "user.enable", ""
		if *upd.Disabled {
			n, err := s.endAllSessions(ctx, tx, id, "")
			if err != nil {
				return User{}, err
			}
			action, detail = "user.disable", fmt.Sprintf("sessions=%d", n)
		}
		if tag.RowsAffected() > 0 {
			if err := s.audit(ctx, tx, actor, action, userName(email), detail); err != nil {
				return User{}, err
			}
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return User{}, err
	}
	return s.getUser(ctx, email)
}

// Login checks a password and returns a signed token naming the user, with no second factor: people sign in
// through SignIn, which asks for one when they have it.
func (s *Service) Login(ctx context.Context, email, password string) (string, time.Time, error) {
	a, err := s.checkPassword(ctx, email, password)
	if err != nil {
		return "", time.Time{}, err
	}
	res, err := s.passwordSession(ctx, a, signInFrom{}, s.now())
	return res.Token, res.ExpiresAt, err
}

func (s *Service) checkPassword(ctx context.Context, email, password string) (account, error) {
	// A malformed address gets the same answer as a wrong password.
	email, nerr := NormaliseEmail(email)
	if nerr != nil {
		_ = CheckPassword("$2a$10$0000000000000000000000000000000000000000000000000000", password)
		return account{}, ErrBadPassword
	}
	a, err := s.account(ctx, email)
	if errors.Is(err, ErrNotFound) {
		// Spend the same time as a real check so a missing user is not detectable by timing.
		_ = CheckPassword("$2a$10$0000000000000000000000000000000000000000000000000000", password)
		return account{}, ErrBadPassword
	}
	if err != nil {
		return account{}, err
	}
	if err := CheckPassword(a.hash, password); err != nil {
		return account{}, err
	}
	if a.disabled {
		return account{}, errDisabled
	}
	if a.expired(s.now()) {
		return account{}, ErrExpired
	}
	if a.temporaryUntil != nil && !s.now().Before(*a.temporaryUntil) {
		return account{}, ErrTemporaryExpired
	}
	return a, nil
}

// Refresh re-signs a user token while the account is still active. The expiry is not extended, so a session still
// ends UserTokenTTL after sign-in, or earlier when the account expires first.
func (s *Service) Refresh(ctx context.Context, c signedtoken.Claims) (string, time.Time, error) {
	if c.Kind != "user" {
		return "", time.Time{}, ErrInactive
	}
	a, err := s.activeAccount(ctx, c.Subject)
	if err != nil {
		return "", time.Time{}, err
	}
	var authTime time.Time
	if c.AuthTime != 0 {
		authTime = time.Unix(c.AuthTime, 0)
	}
	return s.signUser(a, c.Session, time.Unix(c.ExpiresAt, 0), c.AMR, authTime)
}

// signUser signs a person's token for a session; amr and authTime say how and when they last proved who they are.
func (s *Service) signUser(a account, session string, exp time.Time, amr []string, authTime time.Time) (string, time.Time, error) {
	exp = a.capExpiry(exp)
	c := signedtoken.Claims{Subject: a.email, ExpiresAt: exp.Unix(), Kind: signedtoken.KindUser, Session: session, AMR: amr}
	if !authTime.IsZero() {
		c.AuthTime = authTime.Unix()
	}
	tok, err := s.sign(c, s.now())
	return tok, exp, err
}

// NeverExpires, as a ttl, asks for a device token without an expiry.
const NeverExpires time.Duration = -1

// NeverExpiresAt is the expiry recorded for a token that never expires: a revoked one stays on the revocation list
// (which lists revoked tokens not yet expired) for good.
var NeverExpiresAt = time.Date(9999, 12, 31, 0, 0, 0, 0, time.UTC)

// IssueServiceToken signs a long-lived token for a service account (kind service) or a device (kind device) and
// records it in the audit trail. What the principal may do is granted separately, with bindings.
func (s *Service) IssueServiceToken(ctx context.Context, actor, kind, subject string, ttl time.Duration) (string, time.Time, error) {
	switch {
	case kind == signedtoken.KindService && serviceNameRe.MatchString(subject):
	case kind == signedtoken.KindDevice && deviceIDRe.MatchString(subject):
	default:
		return "", time.Time{}, invalid("kind is service (subject a-z, 0-9 and dash) or device (subject a station or gateway id)")
	}
	now := s.now()
	never := ttl == NeverExpires
	var exp time.Time
	switch {
	case never:
		if kind != signedtoken.KindDevice {
			return "", time.Time{}, invalid("only device tokens can be issued without an expiry")
		}
		exp = NeverExpiresAt
	case ttl <= 0 || ttl > 5*365*24*time.Hour:
		return "", time.Time{}, invalid("ttl must be between one second and five years")
	default:
		exp = now.Add(ttl)
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return "", time.Time{}, err
	}
	defer tx.Rollback(ctx)
	var id int64
	if err := tx.QueryRow(ctx, `INSERT INTO service_tokens (subject, kind, issued_by, expires_at) VALUES ($1, $2, $3, $4) RETURNING id`,
		subject, kind, actor, exp).Scan(&id); err != nil {
		return "", time.Time{}, err
	}
	claimExp := exp.Unix()
	if never {
		claimExp = 0 // verifiers accept no expiry only for device tokens (signedtoken.NeverExpires)
	}
	tok, err := s.sign(signedtoken.Claims{Subject: subject, ExpiresAt: claimExp, Kind: kind, ID: fmt.Sprintf("st-%d", id)}, now)
	if err != nil {
		return "", time.Time{}, err
	}
	detail := "until " + exp.UTC().Format(time.RFC3339)
	if never {
		detail = "never expires"
	}
	if err := s.audit(ctx, tx, actor, "token.issue", principalName(kind+":"+subject), detail); err != nil {
		return "", time.Time{}, err
	}
	return tok, exp, tx.Commit(ctx)
}

func (s *Service) sign(c signedtoken.Claims, now time.Time) (string, error) {
	if s.priv == nil {
		return "", errNoSigningKey
	}
	return signedtoken.SignEd25519(c, s.priv, s.kid, now)
}

func (s *Service) Verify(token string) (signedtoken.Claims, error) {
	return s.keys.Verify(token, s.now())
}

// PublicKeys returns the keys IAM verifies with, which services trust: its signing key's and the others it was given.
func (s *Service) PublicKeys() map[string]ed25519.PublicKey { return s.keys.Public }

func (s *Service) Audit(ctx context.Context, limit int) ([]AuditEvent, error) {
	rows, err := s.db.Query(ctx, `SELECT at, service, actor, via, action, target, detail FROM audit_events ORDER BY at DESC, id DESC LIMIT $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AuditEvent{}
	for rows.Next() {
		var e AuditEvent
		if err := rows.Scan(&e.At, &e.Service, &e.Actor, &e.Via, &e.Action, &e.Target, &e.Detail); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

type AuditEvent struct {
	At time.Time `json:"at"`
	// Service is where the change was made.
	Service string `json:"service"`
	Actor   string `json:"actor"`
	// Via is the service that acted for the actor with a delegated token.
	Via    string `json:"via,omitempty"`
	Action string `json:"action"`
	Target string `json:"target"`
	Detail string `json:"detail"`
}

func (s *Service) audit(ctx context.Context, tx dbtx, actor, action, target, detail string) error {
	return s.auditVia(ctx, tx, actor, "", action, target, detail)
}

// auditVia records an action by actor that the service via took for them ("" when they acted themselves).
func (s *Service) auditVia(ctx context.Context, tx dbtx, actor, via, action, target, detail string) error {
	if !auditActions[action] {
		return fmt.Errorf("audit action %q is not in audit_actions.json", action)
	}
	if via != "" {
		via = principalName(via)
	}
	_, err := tx.Exec(ctx, `INSERT INTO audit_events (actor, via, action, target, detail) VALUES ($1, $2, $3, $4, $5)`, principalName(actor), via, action, target, detail)
	return err
}

func userID(ctx context.Context, tx pgx.Tx, email string) (int64, error) {
	var id int64
	err := tx.QueryRow(ctx, `SELECT id FROM users WHERE email = $1`, email).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, ErrNotFound
	}
	return id, err
}

// NormaliseEmail lower-cases and trims an address, then checks it is a bare address (no display name).
func NormaliseEmail(raw string) (string, error) {
	e := strings.ToLower(strings.TrimSpace(raw))
	if len(e) == 0 || len(e) > 254 {
		return "", errors.New("enter a valid email address")
	}
	addr, err := mail.ParseAddress(e)
	if err != nil || addr.Address != e || !strings.Contains(e, ".") || strings.ContainsAny(e, "/:#*?") {
		return "", errors.New("enter a valid email address")
	}
	return e, nil
}

// ServiceToken is an issued service or device token's record (never the token itself).
type ServiceToken struct {
	ID        string     `json:"id"`
	Subject   string     `json:"subject"`
	Kind      string     `json:"kind"`
	Principal string     `json:"principal"`
	IssuedBy  string     `json:"issued_by"`
	IssuedAt  time.Time  `json:"issued_at"`
	ExpiresAt time.Time  `json:"expires_at"`
	Never     bool       `json:"never_expires,omitempty"`
	RevokedAt *time.Time `json:"revoked_at,omitempty"`
	RevokedBy string     `json:"revoked_by,omitempty"`
}

func (s *Service) ServiceTokens(ctx context.Context) ([]ServiceToken, error) {
	rows, err := s.db.Query(ctx, `SELECT id, subject, kind, issued_by, issued_at, expires_at, revoked_at, COALESCE(revoked_by, '')
		FROM service_tokens ORDER BY id DESC LIMIT 1000`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ServiceToken{}
	for rows.Next() {
		var t ServiceToken
		var id int64
		if err := rows.Scan(&id, &t.Subject, &t.Kind, &t.IssuedBy, &t.IssuedAt, &t.ExpiresAt, &t.RevokedAt, &t.RevokedBy); err != nil {
			return nil, err
		}
		t.Principal = t.Kind + ":" + t.Subject
		t.ID = fmt.Sprintf("st-%d", id)
		t.Never = !t.ExpiresAt.Before(NeverExpiresAt)
		out = append(out, t)
	}
	return out, rows.Err()
}

var ErrUnknownToken = errors.New("iam: no such service token")

// RevokeServiceToken marks a token revoked. Revoking twice keeps the first time.
func (s *Service) RevokeServiceToken(ctx context.Context, actor, id string) error {
	n, err := strconv.ParseInt(strings.TrimPrefix(id, "st-"), 10, 64)
	if err != nil || !strings.HasPrefix(id, "st-") {
		return ErrUnknownToken
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var subject, kind string
	if err := tx.QueryRow(ctx, `UPDATE service_tokens SET revoked_at = COALESCE(revoked_at, now()), revoked_by = COALESCE(revoked_by, $2)
		WHERE id = $1 RETURNING subject, kind`, n, actor).Scan(&subject, &kind); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrUnknownToken
		}
		return err
	}
	if err := s.audit(ctx, tx, actor, "token.revoke", principalName(kind+":"+subject), id); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Revoked lists the ids of revoked tokens and ended sessions that have not expired yet (expired ones are refused
// anyway). A session also ends with its account.
func (s *Service) Revoked(ctx context.Context) ([]string, error) {
	rows, err := s.db.Query(ctx, `SELECT 'st-' || id FROM service_tokens WHERE revoked_at IS NOT NULL AND expires_at > $1
		UNION ALL SELECT s.id FROM user_sessions s JOIN users u ON u.id = s.user_id
		WHERE s.expires_at > $1 AND NOT (`+sessionLive+`)
		ORDER BY 1`, s.now())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

type account struct {
	id        int64
	email     string
	hash      string
	disabled  bool
	expiresAt *time.Time
	// temporaryUntil is set while the password is one an administrator handed out.
	temporaryUntil *time.Time
}

func (a account) expired(now time.Time) bool { return a.expiresAt != nil && !now.Before(*a.expiresAt) }

func (a account) capExpiry(exp time.Time) time.Time {
	if a.expiresAt != nil && a.expiresAt.Before(exp) {
		return *a.expiresAt
	}
	return exp
}

func (s *Service) account(ctx context.Context, email string) (account, error) {
	a := account{email: email}
	err := s.db.QueryRow(ctx, `SELECT id, password_hash, disabled, expires_at, password_temporary_until FROM users WHERE email = $1`, email).
		Scan(&a.id, &a.hash, &a.disabled, &a.expiresAt, &a.temporaryUntil)
	if errors.Is(err, pgx.ErrNoRows) {
		return a, ErrNotFound
	}
	return a, err
}

// activeAccount returns the account behind a user token, or ErrInactive when it may no longer act.
func (s *Service) activeAccount(ctx context.Context, subject string) (account, error) {
	a, err := s.account(ctx, lowerEmail(subject))
	if errors.Is(err, ErrNotFound) || (err == nil && (a.disabled || a.expired(s.now()))) {
		return a, ErrInactive
	}
	return a, err
}
