package iam

import (
	"cmp"
	"context"
	"fmt"
	"regexp"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// Token exchange: a signed-in user trades their token for a short-lived one for a first-party app or an enabled
// external app that they hold app_user on. It speaks for the same person and names the app (aud); every check made
// with it also needs the app to have declared the permission (an external app: to have been approved for it). The
// app never sees the user's own token, and the exchanged one cannot manage IAM.
const (
	ExchangeDefaultTTL = 15 * time.Minute
	ExchangeMaxTTL     = time.Hour
)

var audienceRe = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{0,63}$`)

var (
	// ErrNotSignIn is returned when a token other than a person's sign-in is presented where one is needed.
	ErrNotSignIn = fmt.Errorf("only a user's sign-in token can be exchanged")
	// ErrNotAppUser is returned when the person may not open the app.
	ErrNotAppUser = fmt.Errorf("you do not have access to this app")
)

// ExchangeToken signs a token for audience on behalf of the caller, and returns what the app may use.
func (s *Service) ExchangeToken(ctx context.Context, caller signedtoken.Claims, audience string, ttl time.Duration) (string, time.Time, []string, error) {
	if caller.Kind != signedtoken.KindUser {
		return "", time.Time{}, nil, ErrNotSignIn
	}
	if !audienceRe.MatchString(audience) {
		return "", time.Time{}, nil, invalid("audience must be 1 to 64 characters of a-z, 0-9, dot and dash")
	}
	a, err := s.activeAccount(ctx, caller.Subject)
	if err != nil {
		return "", time.Time{}, nil, err
	}
	perms, err := s.exchangeable(ctx, audience)
	if err != nil {
		return "", time.Time{}, nil, err
	}
	if ok, err := s.mayOpen(ctx, "user:"+a.email, authz.AppID(audience)); err != nil || !ok {
		return "", time.Time{}, nil, cmp.Or(err, ErrNotAppUser)
	}
	if ttl <= 0 {
		ttl = ExchangeDefaultTTL
	}
	ttl = min(max(ttl, time.Minute), ExchangeMaxTTL)
	now := s.now()
	exp := now.Add(ttl)
	if userExp := time.Unix(caller.ExpiresAt, 0); exp.After(userExp) {
		exp = userExp // never outlive the sign-in it came from
	}
	exp = a.capExpiry(exp)
	// The app's token carries the sign-in's second factor, so services can ask for a recent one.
	tok, err := s.sign(signedtoken.Claims{Subject: a.email, Kind: signedtoken.KindExchange, Audience: audience, ExpiresAt: exp.Unix(),
		Session: caller.Session, AMR: caller.AMR, AuthTime: caller.AuthTime}, now)
	if err != nil {
		return "", time.Time{}, nil, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return "", time.Time{}, nil, err
	}
	defer tx.Rollback(ctx)
	if err := s.audit(ctx, tx, "user:"+a.email, "token.exchange", appName(authz.AppID(audience)), "until "+exp.UTC().Format(time.RFC3339)); err != nil {
		return "", time.Time{}, nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", time.Time{}, nil, err
	}
	return tok, exp, perms, nil
}

// mayOpen reports whether principal holds app_user on the app, or on the platform for every app.
func (s *Service) mayOpen(ctx context.Context, principal, id string) (bool, error) {
	if ok, err := s.authz.CheckRelation(ctx, principal, "app_user", authz.Platform); err != nil || ok {
		return ok, err
	}
	return s.authz.CheckRelation(ctx, principal, "app_user", appObject(id))
}
