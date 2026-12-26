package iam

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"

	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// Sign-ins in the audit trail. A failed one has not shown who it is, so its actor is anonymous and its target the
// account that was tried. Text that names no account is never kept: people type passwords into the wrong box.
const (
	anonymous      = "anonymous"
	unknownAccount = "unknown account"
)

// errDisabled reads as a wrong password to the person; only the audit trail tells them apart.
var errDisabled = fmt.Errorf("%w: disabled", ErrBadPassword)

// signInFrom is where a sign-in comes from and how many failed before it, for the audit trail.
type signInFrom struct {
	ip     string
	agent  string
	failed int
}

func (f signInFrom) detail(how string) string {
	parts := []string{how}
	if f.ip != "" {
		parts = append(parts, "from="+f.ip)
	}
	if f.failed > 0 {
		parts = append(parts, fmt.Sprintf("failed_before=%d", f.failed))
	}
	return strings.Join(parts, " ")
}

// sessionLive holds for a row s of user_sessions, with its account u, that still lets its tokens in.
const sessionLive = `s.ended_at IS NULL AND NOT u.disabled AND (u.expires_at IS NULL OR u.expires_at > $1)`

// createSession records a new sign-in and returns its id, which every token made from it carries. Expired sessions
// are dropped here: where people signed in from is kept no longer than it is useful (the audit trail has its own copy).
func (s *Service) createSession(ctx context.Context, tx pgx.Tx, a account, method string, from signInFrom) (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	id, now := "ss-"+hex.EncodeToString(b), s.now()
	if _, err := tx.Exec(ctx, `DELETE FROM user_sessions WHERE expires_at < $1`, now); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO user_sessions (id, user_id, created_at, last_seen_at, expires_at, method, ip, user_agent)
		VALUES ($1, $2, $3, $3, $4, $5, $6, $7)`, id, a.id, now, a.capExpiry(now.Add(UserTokenTTL)), method, from.ip, agentText(from.agent)); err != nil {
		return "", err
	}
	return id, s.audit(ctx, tx, "user:"+a.email, "session.created", userName(a.email), from.detail("method="+method))
}

func agentText(v string) string {
	r := []rune(strings.Map(func(c rune) rune {
		if unicode.IsPrint(c) {
			return c
		}
		return -1
	}, strings.ToValidUTF8(v, "")))
	return string(r[:min(len(r), 300)])
}

// touchSession reports whether the session a person's token comes from goes on, and notes that it was used. Tokens of
// services and devices have none. One without a session, from before there were any, does not pass.
func (s *Service) touchSession(ctx context.Context, c signedtoken.Claims) (bool, error) {
	if c.Kind == signedtoken.KindService || c.Kind == signedtoken.KindDevice {
		return true, nil
	}
	now := s.now()
	var seen time.Time
	err := s.db.QueryRow(ctx, `SELECT s.last_seen_at FROM user_sessions s JOIN users u ON u.id = s.user_id
		WHERE s.id = $2 AND u.email = $3 AND `+sessionLive, now, c.Session, lowerEmail(c.Subject)).Scan(&seen)
	if isNoRows(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if now.Sub(seen) >= time.Minute {
		if _, err := s.db.Exec(ctx, `UPDATE user_sessions SET last_seen_at = $1 WHERE id = $2`, now, c.Session); err != nil {
			slog.Warn("iam: could not note a session's use", "err", err)
		}
	}
	return true, nil
}

// Session is one sign-in of a person that goes on.
type Session struct {
	ID         string    `json:"id"`
	CreatedAt  time.Time `json:"created_at"`
	LastSeenAt time.Time `json:"last_seen_at"`
	ExpiresAt  time.Time `json:"expires_at"`
	Method     string    `json:"method"`
	IP         string    `json:"ip"`
	UserAgent  string    `json:"user_agent"`
	// Current is the session the request was made with.
	Current bool `json:"current"`
}

// Sessions lists a person's sign-ins that go on, the last used first.
func (s *Service) Sessions(ctx context.Context, email string) ([]Session, error) {
	a, err := s.account(ctx, lowerEmail(email))
	if err != nil {
		return nil, err
	}
	rows, err := s.db.Query(ctx, `SELECT s.id, s.created_at, s.last_seen_at, s.expires_at, s.method, s.ip, s.user_agent
		FROM user_sessions s JOIN users u ON u.id = s.user_id
		WHERE s.user_id = $2 AND s.expires_at > $1 AND `+sessionLive+` ORDER BY s.last_seen_at DESC, s.id`, s.now(), a.id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Session{}
	for rows.Next() {
		var x Session
		if err := rows.Scan(&x.ID, &x.CreatedAt, &x.LastSeenAt, &x.ExpiresAt, &x.Method, &x.IP, &x.UserAgent); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// EndSessions ends one of a person's sessions, or with no id all of them and any sign-in under way. Ending one that
// has ended already changes nothing.
func (s *Service) EndSessions(ctx context.Context, actor, email, id string) error {
	email = lowerEmail(email)
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	user, err := userID(ctx, tx, email)
	if err != nil {
		return err
	}
	if id != "" {
		var from string
		err := tx.QueryRow(ctx, `UPDATE user_sessions SET ended_at = $1 WHERE id = $2 AND user_id = $3 AND ended_at IS NULL RETURNING ip`,
			s.now(), id, user).Scan(&from)
		if isNoRows(err) {
			var known bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM user_sessions WHERE id = $1 AND user_id = $2)`, id, user).Scan(&known); err != nil {
				return err
			}
			if !known {
				return ErrNotFound
			}
			return nil
		}
		if err != nil {
			return err
		}
		if err := s.audit(ctx, tx, actor, "session.revoked", userName(email), signInFrom{ip: from}.detail("sessions=1")); err != nil {
			return err
		}
		return tx.Commit(ctx)
	}
	tag, err := tx.Exec(ctx, `UPDATE user_sessions SET ended_at = $1 WHERE user_id = $2 AND ended_at IS NULL AND expires_at > $1`, s.now(), user)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM mfa_tickets WHERE user_id = $1`, user); err != nil {
		return err
	}
	if err := s.audit(ctx, tx, actor, "session.revoked", userName(email), fmt.Sprintf("sessions=%d", tag.RowsAffected())); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Service) listSessions(w http.ResponseWriter, r *http.Request, _ string) {
	c, ok := s.caller(w, r)
	if !ok {
		return
	}
	list, err := s.Sessions(r.Context(), r.PathValue("email"))
	if errors.Is(err, ErrNotFound) {
		writeError(w, http.StatusNotFound, "no such user")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not list the sessions")
		return
	}
	for i := range list {
		list[i].Current = list[i].ID == c.Session
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"sessions": list})
}

func (s *Service) endSessions(w http.ResponseWriter, r *http.Request, actor string) {
	err := s.EndSessions(r.Context(), actor, r.PathValue("email"), r.PathValue("id"))
	if errors.Is(err, ErrNotFound) {
		writeError(w, http.StatusNotFound, "no such user or session")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not end the session")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// signInFailed records the first failure for an address from one client, and the one that blocks further attempts.
// It does the same work whether or not the account exists, so timing does not tell.
func (s *Service) signInFailed(ctx context.Context, email, ip, reason string, count, limit int, now time.Time) error {
	first := s.limits.fail("audit:"+email+"|"+ip, now) == 1
	target := unknownAccount
	if _, err := s.account(ctx, email); err == nil {
		target = userName(email)
	} else if !errors.Is(err, ErrNotFound) {
		return err
	}
	if first {
		if err := s.audit(ctx, s.db, anonymous, "session.failed", target, "reason="+reason+" from="+ip); err != nil {
			return err
		}
	}
	if count == limit {
		return s.audit(ctx, s.db, anonymous, "session.blocked", target,
			fmt.Sprintf("failed=%d minutes=%d from=%s", count, int(loginWindow.Minutes()), ip))
	}
	return nil
}

// logout ends the caller's session, so a copy of its token stops working too.
func (s *Service) logout(w http.ResponseWriter, r *http.Request) {
	c, ok := s.caller(w, r)
	if !ok {
		return
	}
	if c.Kind != signedtoken.KindUser {
		writeError(w, http.StatusForbidden, "only a person's sign-in can be signed out")
		return
	}
	if err := s.signOut(r.Context(), c, clientIP(r)); err != nil {
		writeError(w, http.StatusInternalServerError, "could not end the session")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) signOut(ctx context.Context, c signedtoken.Claims, ip string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `UPDATE user_sessions SET ended_at = $1 WHERE id = $2 AND ended_at IS NULL`, s.now(), c.Session); err != nil {
		return err
	}
	if err := s.audit(ctx, tx, "user:"+c.Subject, "session.ended", userName(lowerEmail(c.Subject)), "from="+ip); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
