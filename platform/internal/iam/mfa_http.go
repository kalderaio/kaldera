package iam

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// Second factors over HTTP: the sign-in's second step and step-up, a person's own factors, and the
// administrator's reset.
//
//	POST   /v1/auth/mfa/challenge          {ticket?}: a passkey challenge and the methods; bearer = step-up
//	POST   /v1/auth/mfa/verify             {ticket?, method, challenge_id?, credential?, code?} -> a token
//	GET    /v1/me/mfa                      the person's factors and policy
//	POST   /v1/me/mfa/passkeys/options     {ticket?} -> creation options
//	POST   /v1/me/mfa/passkeys             {ticket?, challenge_id, name, credential}
//	DELETE /v1/me/mfa/passkeys/{id}
//	POST   /v1/me/mfa/totp/options         {ticket?} -> a new secret and its otpauth URI
//	POST   /v1/me/mfa/totp                 {ticket?, challenge_id, code}
//	DELETE /v1/me/mfa/totp
//	POST   /v1/me/mfa/recovery-codes       new codes, replacing the old
//	DELETE /v1/users/{email}/mfa           administrator: remove all of a person's factors
func (s *Service) mfaRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/auth/mfa/challenge", s.mfaChallenge)
	mux.HandleFunc("POST /v1/auth/mfa/verify", s.mfaVerify)
	mux.HandleFunc("GET /v1/me/mfa", s.myMFA)
	mux.HandleFunc("POST /v1/me/mfa/passkeys/options", s.passkeyOptions)
	mux.HandleFunc("POST /v1/me/mfa/passkeys", s.addPasskey)
	mux.HandleFunc("DELETE /v1/me/mfa/passkeys/{id}", s.removePasskey)
	mux.HandleFunc("POST /v1/me/mfa/totp/options", s.totpOptions)
	mux.HandleFunc("POST /v1/me/mfa/totp", s.addTOTP)
	mux.HandleFunc("DELETE /v1/me/mfa/totp", s.removeTOTP)
	mux.HandleFunc("POST /v1/me/mfa/recovery-codes", s.regenerateRecoveryCodes)
	mux.HandleFunc("DELETE /v1/users/{email}/mfa", s.can("iam.users.mfaReset", s.resetMFA))
}

// grantJSON is a token as sign-in returns it.
func (s *Service) grantJSON(tok string, exp time.Time) map[string]any {
	c, _ := s.Verify(tok)
	out := map[string]any{"token": tok, "expires_at": exp, "subject": c.Subject, "principal": auth.PrincipalOf(c.Kind, c.Subject),
		"amr": c.AMR, "auth_time": nil}
	if c.AMR == nil {
		out["amr"] = []string{}
	}
	if c.AuthTime != 0 {
		out["auth_time"] = time.Unix(c.AuthTime, 0).UTC()
	}
	return out
}

func writeMFAError(w http.ResponseWriter, err error) {
	code := func(status int, code string, e error) {
		writeJSON(w, status, map[string]string{"error": e.Error(), "code": code})
	}
	switch {
	case errors.Is(err, ErrMFAInvalid):
		code(http.StatusUnauthorized, "mfa_invalid", err)
	case errors.Is(err, ErrTicketGone):
		code(http.StatusUnauthorized, "ticket_expired", err)
	case errors.Is(err, ErrChallengeExpired):
		code(http.StatusGone, "challenge_expired", err)
	case errors.Is(err, ErrLastFactor):
		code(http.StatusConflict, "mfa_last_factor", err)
	case errors.Is(err, ErrTOTPExists), errors.Is(err, ErrAlreadyEnrolled):
		code(http.StatusConflict, "mfa_exists", err)
	case errors.Is(err, ErrMFAOff), errors.Is(err, ErrPasskeysOff):
		code(http.StatusNotImplemented, "mfa_unavailable", err)
	case errors.Is(err, ErrInactive):
		writeError(w, http.StatusUnauthorized, err.Error())
	case errors.Is(err, ErrNotSignIn):
		writeError(w, http.StatusForbidden, err.Error())
	default:
		writeResult(w, 0, nil, err, "not found")
	}
}

// mfaCaller is who acts on second factors: a signed-in person (bearer token), or one holding a sign-in ticket.
type mfaCaller struct {
	a      account
	claims signedtoken.Claims
	ticket *ticket
}

// mfaWho authenticates by the ticket when one is given (of purpose), otherwise by a person's own sign-in token.
func (s *Service) mfaWho(w http.ResponseWriter, r *http.Request, ticketValue, purpose string) (mfaCaller, bool) {
	if s.mfa == nil {
		writeMFAError(w, ErrMFAOff)
		return mfaCaller{}, false
	}
	if ticketValue != "" {
		t, err := s.ticket(r.Context(), ticketValue)
		if err == nil && t.purpose != purpose {
			err = ErrTicketGone
		}
		if err != nil {
			writeMFAError(w, err)
			return mfaCaller{}, false
		}
		return mfaCaller{a: t.a, ticket: &t}, true
	}
	c, ok := s.caller(w, r)
	if !ok {
		return mfaCaller{}, false
	}
	if c.Kind != signedtoken.KindUser {
		writeError(w, http.StatusForbidden, "second factors are for people signed in to the console")
		return mfaCaller{}, false
	}
	a, err := s.activeAccount(r.Context(), c.Subject)
	if err != nil {
		writeMFAError(w, err)
		return mfaCaller{}, false
	}
	return mfaCaller{a: a, claims: c}, true
}

// mayChange guards adding and removing factors: with an enrolment ticket only the first factor; with a token, a
// recent second factor once the person has one.
func (s *Service) mayChange(w http.ResponseWriter, r *http.Request, who mfaCaller) bool {
	f, err := s.factors(r.Context(), s.db, who.a.id)
	if err != nil {
		writeMFAError(w, err)
		return false
	}
	switch {
	case who.ticket != nil && f.enrolled():
		writeMFAError(w, ErrAlreadyEnrolled)
		return false
	case who.ticket == nil && f.enrolled() && !tokenOf(who.claims).RecentMFA(s.now(), auth.StepUpMaxAge):
		auth.WriteStepUp(w)
		return false
	}
	return true
}

// recentMFA writes the step-up refusal unless the caller's token has a recent second factor (people only). An IAM
// without second factors configured (tests, migrations) asks for none, but still refuses a delegated token.
func (s *Service) recentMFA(w http.ResponseWriter, r *http.Request) bool {
	c, ok := s.caller(w, r)
	if !ok {
		return false
	}
	if (s.mfa == nil && c.Kind != signedtoken.KindDelegated) || tokenOf(c).RecentMFA(s.now(), auth.StepUpMaxAge) {
		return true
	}
	auth.WriteStepUp(w)
	return false
}

// fresh is recentMFA in front of a handler, for critical IAM changes such as granting roles.
func (s *Service) fresh(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.recentMFA(w, r) {
			next(w, r)
		}
	}
}

// mfaThrottled writes 429 when the person has failed too many second factors.
func (s *Service) mfaThrottled(w http.ResponseWriter, email string) bool {
	if blocked, wait := s.limits.blocked("mfa:"+email, maxMFAFailures, s.now()); blocked {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
		writeError(w, http.StatusTooManyRequests, "too many wrong codes; try again later")
		return true
	}
	return false
}

func (s *Service) mfaOutcome(email string, err error) {
	if errors.Is(err, ErrMFAInvalid) {
		s.limits.fail("mfa:"+email, s.now())
	} else if err == nil {
		s.limits.reset("mfa:" + email)
	}
}

type ticketReq struct {
	Ticket string `json:"ticket"`
}

// decodeOptional reads a JSON body when there is one.
func decodeOptional(w http.ResponseWriter, r *http.Request, v any) bool {
	if r.ContentLength == 0 {
		return true
	}
	return decode(w, r, v)
}

func (s *Service) mfaChallenge(w http.ResponseWriter, r *http.Request) {
	var req ticketReq
	if !decodeOptional(w, r, &req) {
		return
	}
	who, ok := s.mfaWho(w, r, req.Ticket, ticketVerify)
	if !ok {
		return
	}
	ch, err := s.Challenge(r.Context(), who.a)
	if err != nil {
		writeMFAError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, ch)
}

type verifyReq struct {
	Ticket string `json:"ticket"`
	MFAProof
}

func (s *Service) mfaVerify(w http.ResponseWriter, r *http.Request) {
	var req verifyReq
	if !decodeLimit(w, r, &req, 64<<10) {
		return
	}
	who, ok := s.mfaWho(w, r, req.Ticket, ticketVerify)
	if !ok || s.mfaThrottled(w, who.a.email) {
		return
	}
	ip, key, now := clientIP(r), "mfa:"+who.a.email, s.now()
	var g SignedGrant
	var err error
	if who.ticket != nil {
		g, err = s.VerifySignIn(r.Context(), req.Ticket, req.MFAProof, signInFrom{ip: ip, agent: r.UserAgent(), failed: s.limits.count(key, now)})
	} else {
		g, err = s.StepUp(r.Context(), who.claims, req.MFAProof)
	}
	s.mfaOutcome(who.a.email, err)
	if who.ticket != nil && errors.Is(err, ErrMFAInvalid) {
		if err := s.signInFailed(r.Context(), who.a.email, ip, "second_factor", s.limits.count(key, now), maxMFAFailures, now); err != nil {
			slog.Error("iam: a failed sign-in is not in the audit trail", "err", err)
		}
	}
	if err != nil {
		writeMFAError(w, err)
		return
	}
	out := s.grantJSON(g.Token, g.ExpiresAt)
	if g.RecoveryLeft != nil {
		out["recovery_codes_remaining"] = *g.RecoveryLeft
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) myMFA(w http.ResponseWriter, r *http.Request) {
	who, ok := s.mfaWho(w, r, "", "")
	if !ok {
		return
	}
	st, err := s.MFAStatus(r.Context(), who.a, who.claims)
	if err != nil {
		writeMFAError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Service) passkeyOptions(w http.ResponseWriter, r *http.Request) {
	var req ticketReq
	if !decodeOptional(w, r, &req) {
		return
	}
	who, ok := s.mfaWho(w, r, req.Ticket, ticketEnrol)
	if !ok || !s.mayChange(w, r, who) {
		return
	}
	id, creation, err := s.BeginPasskey(r.Context(), who.a)
	if err != nil {
		writeMFAError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"challenge_id": id, "options": creation})
}

type addPasskeyReq struct {
	Ticket      string          `json:"ticket"`
	ChallengeID string          `json:"challenge_id"`
	Name        string          `json:"name"`
	Credential  json.RawMessage `json:"credential"`
}

func (s *Service) addPasskey(w http.ResponseWriter, r *http.Request) {
	var req addPasskeyReq
	if !decodeLimit(w, r, &req, 64<<10) {
		return
	}
	who, ok := s.mfaWho(w, r, req.Ticket, ticketEnrol)
	if !ok || !s.mayChange(w, r, who) {
		return
	}
	e, err := s.AddPasskey(r.Context(), who.a, req.ChallengeID, req.Name, req.Credential)
	if err != nil {
		writeMFAError(w, err)
		return
	}
	s.writeEnrolment(w, r, who, e, MethodPasskey)
}

func (s *Service) totpOptions(w http.ResponseWriter, r *http.Request) {
	var req ticketReq
	if !decodeOptional(w, r, &req) {
		return
	}
	who, ok := s.mfaWho(w, r, req.Ticket, ticketEnrol)
	if !ok || !s.mayChange(w, r, who) {
		return
	}
	setup, err := s.BeginTOTP(r.Context(), who.a)
	if err != nil {
		writeMFAError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, setup)
}

type addTOTPReq struct {
	Ticket      string `json:"ticket"`
	ChallengeID string `json:"challenge_id"`
	Code        string `json:"code"`
}

func (s *Service) addTOTP(w http.ResponseWriter, r *http.Request) {
	var req addTOTPReq
	if !decode(w, r, &req) {
		return
	}
	who, ok := s.mfaWho(w, r, req.Ticket, ticketEnrol)
	if !ok || !s.mayChange(w, r, who) || s.mfaThrottled(w, who.a.email) {
		return
	}
	e, err := s.AddTOTP(r.Context(), who.a, req.ChallengeID, req.Code)
	s.mfaOutcome(who.a.email, err)
	if err != nil {
		writeMFAError(w, err)
		return
	}
	s.writeEnrolment(w, r, who, e, MethodTOTP)
}

// writeEnrolment answers a new factor. Enrolling during sign-in ends the ticket and starts the session.
func (s *Service) writeEnrolment(w http.ResponseWriter, r *http.Request, who mfaCaller, e Enrolment, method string) {
	out := map[string]any{}
	if e.Passkey != nil {
		out["passkey"] = e.Passkey
	}
	if e.RecoveryCodes != nil {
		out["recovery_codes"] = e.RecoveryCodes
	}
	if who.ticket != nil {
		g, err := s.finishEnrolTicket(r.Context(), who, method, signInFrom{ip: clientIP(r), agent: r.UserAgent()})
		if err != nil {
			writeMFAError(w, err)
			return
		}
		out["grant"] = s.grantJSON(g.Token, g.ExpiresAt)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusCreated, out)
}

func (s *Service) finishEnrolTicket(ctx context.Context, who mfaCaller, method string, from signInFrom) (SignedGrant, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return SignedGrant{}, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `DELETE FROM mfa_tickets WHERE id_hash = $1`, tokenHash(who.ticket.value)); err != nil {
		return SignedGrant{}, err
	}
	session, err := s.createSession(ctx, tx, who.a, method, from)
	if err != nil {
		return SignedGrant{}, err
	}
	now := s.now()
	var g SignedGrant
	if g.Token, g.ExpiresAt, err = s.signUser(who.a, session, now.Add(UserTokenTTL), []string{"pwd", auth.AMRMFA, amrOf[method]}, now); err != nil {
		return SignedGrant{}, err
	}
	return g, tx.Commit(ctx)
}

func (s *Service) removePasskey(w http.ResponseWriter, r *http.Request) {
	s.removeOwn(w, r, func(ctx context.Context, a account) error { return s.RemovePasskey(ctx, a, r.PathValue("id")) })
}

func (s *Service) removeTOTP(w http.ResponseWriter, r *http.Request) {
	s.removeOwn(w, r, s.RemoveTOTP)
}

func (s *Service) removeOwn(w http.ResponseWriter, r *http.Request, remove func(context.Context, account) error) {
	who, ok := s.mfaWho(w, r, "", "")
	if !ok || !s.mayChange(w, r, who) {
		return
	}
	if err := remove(r.Context(), who.a); err != nil {
		writeMFAError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) regenerateRecoveryCodes(w http.ResponseWriter, r *http.Request) {
	who, ok := s.mfaWho(w, r, "", "")
	if !ok || !s.mayChange(w, r, who) {
		return
	}
	codes, err := s.RegenerateRecoveryCodes(r.Context(), who.a)
	if err != nil {
		writeMFAError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"recovery_codes": codes})
}

func (s *Service) resetMFA(w http.ResponseWriter, r *http.Request, actor string) {
	if !s.recentMFA(w, r) {
		return
	}
	err := s.ResetMFA(r.Context(), actor, r.PathValue("email"))
	if err != nil {
		writeResult(w, 0, nil, err, "no such user")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// signInJSON is the login answer: a token, or the ticket for the second step.
func (s *Service) signInJSON(res SignInResult) map[string]any {
	if res.MFA == "" {
		return s.grantJSON(res.Token, res.ExpiresAt)
	}
	return map[string]any{"mfa": res.MFA, "ticket": res.Ticket, "ticket_expires_at": res.TicketExpiresAt, "methods": res.Methods}
}
