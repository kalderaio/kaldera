package iam

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// Delegation: a service acting for a person in an app. The service presents its own token and the person's token
// exchanged for the app; IAM signs a short token (kind delegated) for the same person and app that names the service
// (act). Every check made with it needs the person to hold the permission and the app to have declared it. It carries
// no second factor, so step-up routes refuse it whatever the person did, and it cannot be exchanged, delegated again
// or used to manage IAM.
const (
	DelegateDefaultTTL = 5 * time.Minute
	DelegateMaxTTL     = 15 * time.Minute
	delegateMinTTL     = time.Minute
)

const permDelegate = "iam.tokens.delegate"

var (
	// ErrNotDelegator is returned when the caller is not a live service token granted delegation for the app.
	ErrNotDelegator = errors.New("only a service granted iam.tokens.delegate on the app can act for its users")
	// ErrSubjectToken is returned for a subject token that is not a person's unexpired token exchanged for an app.
	ErrSubjectToken = errors.New("subject_token must be the person's unexpired token exchanged for the app")
)

// Delegation is a delegated token and what it speaks for.
type Delegation struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expires_at"`
	Principal string    `json:"principal"`
	Actor     string    `json:"actor"`
	Audience  string    `json:"audience"`
	// Permissions are what the app declared; the token can use these where the person holds them.
	Permissions []string `json:"permissions"`
}

// DelegateToken signs a token for the person behind subjectToken, on behalf of the calling service.
func (s *Service) DelegateToken(ctx context.Context, caller signedtoken.Claims, subjectToken string, ttl time.Duration) (Delegation, error) {
	if caller.Kind != signedtoken.KindService || caller.ID == "" {
		return Delegation{}, ErrNotDelegator
	}
	subject, err := s.Verify(subjectToken)
	if err != nil || subject.Kind != signedtoken.KindExchange || subject.Audience == "" || !audienceRe.MatchString(subject.Audience) {
		return Delegation{}, ErrSubjectToken
	}
	actor := "service:" + caller.Subject
	app := authz.AppID(subject.Audience)
	ok, err := s.authz.Check(ctx, actor, permDelegate, appName(app))
	if err != nil {
		return Delegation{}, err
	}
	if !ok {
		return Delegation{}, ErrNotDelegator
	}
	if live, err := s.serviceTokenLive(ctx, caller); err != nil || !live {
		return Delegation{}, cmp.Or(err, ErrNotDelegator)
	}
	if live, err := s.touchSession(ctx, subject); err != nil || !live {
		return Delegation{}, cmp.Or(err, ErrSubjectToken)
	}
	perms, err := s.exchangeable(ctx, subject.Audience)
	if err != nil {
		return Delegation{}, err
	}
	a, err := s.activeAccount(ctx, subject.Subject)
	if err != nil {
		return Delegation{}, err
	}
	if ok, err := s.mayOpen(ctx, "user:"+a.email, app); err != nil || !ok {
		return Delegation{}, cmp.Or(err, ErrNotAppUser)
	}
	now := s.now()
	exp, err := delegationExpiry(now, ttl, subject.ExpiresAt)
	if err != nil {
		return Delegation{}, err
	}
	exp = a.capExpiry(exp)
	if !exp.After(now) {
		return Delegation{}, ErrInactive
	}
	id := make([]byte, 12)
	if _, err := rand.Read(id); err != nil {
		return Delegation{}, err
	}
	jti := "dt-" + hex.EncodeToString(id)
	tok, err := s.sign(signedtoken.Claims{Subject: a.email, Kind: signedtoken.KindDelegated, Audience: subject.Audience, Actor: actor,
		ExpiresAt: exp.Unix(), ID: jti, Session: subject.Session}, now)
	if err != nil {
		return Delegation{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Delegation{}, err
	}
	defer tx.Rollback(ctx)
	if err := s.auditVia(ctx, tx, "user:"+a.email, actor, "token.delegate", appName(app), jti+" until "+exp.UTC().Format(time.RFC3339)); err != nil {
		return Delegation{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Delegation{}, err
	}
	return Delegation{Token: tok, ExpiresAt: exp, Principal: "user:" + a.email, Actor: actor, Audience: subject.Audience, Permissions: perms}, nil
}

// delegationExpiry is when a delegated token asked for with ttl ends: 5 minutes by default, 1 to 15, and never after
// the token it was traded for.
func delegationExpiry(now time.Time, ttl time.Duration, subjectExp int64) (time.Time, error) {
	if ttl <= 0 {
		ttl = DelegateDefaultTTL
	}
	exp := now.Add(min(max(ttl, delegateMinTTL), DelegateMaxTTL))
	if sub := time.Unix(subjectExp, 0); subjectExp == 0 || !sub.After(now) {
		return time.Time{}, ErrSubjectToken
	} else if exp.After(sub) {
		exp = sub
	}
	return exp, nil
}

// serviceTokenLive reports whether the caller's service token is on record and not revoked.
func (s *Service) serviceTokenLive(ctx context.Context, c signedtoken.Claims) (bool, error) {
	n, err := strconv.ParseInt(strings.TrimPrefix(c.ID, "st-"), 10, 64)
	if err != nil || !strings.HasPrefix(c.ID, "st-") {
		return false, nil
	}
	var live bool
	err = s.db.QueryRow(ctx, `SELECT revoked_at IS NULL AND expires_at > now() FROM service_tokens WHERE id = $1 AND kind = $2 AND subject = $3`,
		n, signedtoken.KindService, c.Subject).Scan(&live)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return live, err
}

type delegateReq struct {
	SubjectToken string `json:"subject_token"`
	TTLSeconds   int    `json:"ttl_seconds"`
}

// POST /v1/tokens:delegate: a service's token, and {subject_token, ttl_seconds} -> a delegated token.
func (s *Service) delegate(w http.ResponseWriter, r *http.Request) {
	c, ok := s.caller(w, r)
	if !ok {
		return
	}
	var req delegateReq
	if !decode(w, r, &req) {
		return
	}
	d, err := s.DelegateToken(r.Context(), c, req.SubjectToken, time.Duration(req.TTLSeconds)*time.Second)
	code := func(status int, code string) {
		writeJSON(w, status, map[string]string{"error": err.Error(), "code": code})
	}
	switch {
	case errors.Is(err, ErrNotDelegator):
		code(http.StatusForbidden, "not_delegator")
	case errors.Is(err, ErrSubjectToken):
		code(http.StatusForbidden, "subject_token_invalid")
	case errors.Is(err, ErrInactive):
		code(http.StatusForbidden, "account_inactive")
	case errors.Is(err, ErrNotAppUser), errors.Is(err, ErrAppDisabled):
		code(http.StatusForbidden, "app_refused")
	case err != nil:
		writeResult(w, 0, nil, err, "")
	default:
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, d)
	}
}
