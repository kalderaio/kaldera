package iam

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// Changing passwords. An administrator never chooses one for a person: a new account and a reset get a temporary
// one, shown once, that only opens the step where the person sets their own.

// TemporaryPasswordTTL is how long a temporary password can be used.
const TemporaryPasswordTTL = 72 * time.Hour

const ticketPassword = "password"

var (
	ErrTemporaryExpired = errors.New("this temporary password has expired; ask an administrator for a new one")
	// ErrCurrentPassword is a refusal, not a 401: the session itself is fine.
	ErrCurrentPassword = errors.New("the current password is not right")
)

const (
	errSamePassword   = invalid("choose a password that differs from the current one")
	errOwnReset       = invalid("change your own password in your profile")
	errChosenPassword = invalid("a new account gets a temporary password in the answer; leave password out")
	errOwnDisable     = invalid("you cannot disable your own account; ask another administrator")
)

// temporaryPassword is 16 characters of 32 without look-alikes (80 bits), grouped to be read out loud.
func temporaryPassword() (string, error) {
	const letters = "abcdefghjkmnpqrstvwxyz0123456789"
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	var out []byte
	for i, x := range b {
		if i > 0 && i%4 == 0 {
			out = append(out, '-')
		}
		out = append(out, letters[x&31])
	}
	return string(out), nil
}

func (s *Service) temporaryUntil() time.Time {
	return s.now().Add(TemporaryPasswordTTL).UTC().Truncate(time.Second)
}

// endAllSessions ends a person's sessions but the one to keep ("" for none), and any sign-in under way.
func (s *Service) endAllSessions(ctx context.Context, tx pgx.Tx, user int64, keep string) (int64, error) {
	tag, err := tx.Exec(ctx, `UPDATE user_sessions SET ended_at = $1 WHERE user_id = $2 AND ended_at IS NULL AND expires_at > $1 AND id <> $3`, s.now(), user, keep)
	if err != nil {
		return 0, err
	}
	_, err = tx.Exec(ctx, `DELETE FROM mfa_tickets WHERE user_id = $1`, user)
	return tag.RowsAffected(), err
}

// ResetPassword replaces a person's password with a temporary one, which it returns, and ends their sessions.
func (s *Service) ResetPassword(ctx context.Context, actor, email string) (string, time.Time, error) {
	email = lowerEmail(email)
	if actor == "user:"+email {
		return "", time.Time{}, errOwnReset
	}
	pw, err := temporaryPassword()
	if err != nil {
		return "", time.Time{}, err
	}
	hash, err := HashPassword(pw)
	if err != nil {
		return "", time.Time{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return "", time.Time{}, err
	}
	defer tx.Rollback(ctx)
	id, err := userID(ctx, tx, email)
	if err != nil {
		return "", time.Time{}, err
	}
	until := s.temporaryUntil()
	if _, err := tx.Exec(ctx, `UPDATE users SET password_hash = $2, password_temporary_until = $3 WHERE id = $1`, id, hash, until); err != nil {
		return "", time.Time{}, err
	}
	n, err := s.endAllSessions(ctx, tx, id, "")
	if err != nil {
		return "", time.Time{}, err
	}
	if err := s.audit(ctx, tx, actor, "password.reset", userName(email), fmt.Sprintf("until=%s sessions=%d", until.Format(time.RFC3339), n)); err != nil {
		return "", time.Time{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", time.Time{}, err
	}
	s.limits.reset("email:" + email) // the new password works at once, whatever was guessed before
	return pw, until, nil
}

// setPassword stores a person's own password. The account's hash is the one it replaces.
func (s *Service) setPassword(ctx context.Context, tx pgx.Tx, a account, pw, detail string) error {
	if CheckPassword(a.hash, pw) == nil {
		return errSamePassword
	}
	hash, err := HashPassword(pw)
	if err != nil {
		return invalid(err.Error())
	}
	// The hash in the condition: of two changes at once, only one wins.
	tag, err := tx.Exec(ctx, `UPDATE users SET password_hash = $2, password_temporary_until = NULL WHERE id = $1 AND password_hash = $3`, a.id, hash, a.hash)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrTicketGone
	}
	return s.audit(ctx, tx, "user:"+a.email, "password.change", userName(a.email), detail)
}

// ReplaceTemporary sets the person's own password in place of a temporary one, and goes on with the sign-in.
func (s *Service) ReplaceTemporary(ctx context.Context, ticketValue, pw string, from signInFrom) (SignInResult, error) {
	t, err := s.ticket(ctx, ticketValue)
	if err != nil {
		return SignInResult{}, err
	}
	if t.purpose != ticketPassword || t.a.temporaryUntil == nil {
		return SignInResult{}, ErrTicketGone
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return SignInResult{}, err
	}
	defer tx.Rollback(ctx)
	if err := s.setPassword(ctx, tx, t.a, pw, signInFrom{ip: from.ip}.detail("replaces=temporary")); err != nil {
		return SignInResult{}, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM mfa_tickets WHERE user_id = $1`, t.a.id); err != nil {
		return SignInResult{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return SignInResult{}, err
	}
	return s.afterPassword(ctx, t.a, from)
}

// ChangePassword is a signed-in person's own change. Their other sessions end.
func (s *Service) ChangePassword(ctx context.Context, c signedtoken.Claims, current, pw, ip string) error {
	a, err := s.activeAccount(ctx, c.Subject)
	if err != nil {
		return err
	}
	if CheckPassword(a.hash, current) != nil {
		return ErrCurrentPassword
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err := s.setPassword(ctx, tx, a, pw, "from="+ip); err != nil {
		return err
	}
	if _, err := s.endAllSessions(ctx, tx, a.id, c.Session); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Service) resetPassword(w http.ResponseWriter, r *http.Request, actor string) {
	if !s.recentMFA(w, r) {
		return
	}
	pw, until, err := s.ResetPassword(r.Context(), actor, r.PathValue("email"))
	w.Header().Set("Cache-Control", "no-store")
	writeResult(w, http.StatusOK, map[string]any{"password": pw, "expires_at": until}, err, "no such user")
}

func (s *Service) replaceTemporary(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Ticket   string `json:"ticket"`
		Password string `json:"password"`
	}
	if !decode(w, r, &req) {
		return
	}
	res, err := s.ReplaceTemporary(r.Context(), req.Ticket, req.Password, signInFrom{ip: clientIP(r), agent: r.UserAgent()})
	if err != nil {
		writeMFAError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s.signInJSON(res))
}

func (s *Service) changeMyPassword(w http.ResponseWriter, r *http.Request, c signedtoken.Claims) {
	var req struct {
		Current  string `json:"current_password"`
		Password string `json:"password"`
	}
	if !decode(w, r, &req) {
		return
	}
	if s.mfa != nil {
		a, err := s.activeAccount(r.Context(), c.Subject)
		if err != nil {
			writeMFAError(w, err)
			return
		}
		f, err := s.factors(r.Context(), s.db, a.id)
		if err != nil {
			writeMFAError(w, err)
			return
		}
		if f.enrolled() && !tokenOf(c).RecentMFA(s.now(), auth.StepUpMaxAge) {
			auth.WriteStepUp(w)
			return
		}
	}
	key := "password:" + lowerEmail(c.Subject)
	if blocked, wait := s.limits.blocked(key, maxFailuresPerKey, s.now()); blocked {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
		writeError(w, http.StatusTooManyRequests, "too many wrong passwords; try again later")
		return
	}
	err := s.ChangePassword(r.Context(), c, req.Current, req.Password, clientIP(r))
	if errors.Is(err, ErrCurrentPassword) {
		s.limits.fail(key, s.now())
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error(), "code": "wrong_password"})
		return
	}
	if err != nil {
		writeMFAError(w, err)
		return
	}
	s.limits.reset(key)
	w.WriteHeader(http.StatusNoContent)
}
