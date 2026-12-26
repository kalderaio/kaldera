package iam

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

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

func (s *Service) sessionCreated(ctx context.Context, q dbtx, a account, method string, from signInFrom) error {
	return s.audit(ctx, q, "user:"+a.email, "session.created", userName(a.email), from.detail("method="+method))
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

// logout records that a person signed out. The console forgets the token; one copied elsewhere works until it expires.
func (s *Service) logout(w http.ResponseWriter, r *http.Request) {
	c, ok := s.caller(w, r)
	if !ok {
		return
	}
	if c.Kind != signedtoken.KindUser {
		writeError(w, http.StatusForbidden, "only a person's sign-in can be signed out")
		return
	}
	if err := s.audit(r.Context(), s.db, "user:"+c.Subject, "session.ended", userName(lowerEmail(c.Subject)), "from="+clientIP(r)); err != nil {
		writeError(w, http.StatusInternalServerError, "could not record the sign-out")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
