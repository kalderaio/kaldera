package iam

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// Handler returns the IAM HTTP API.
//
//	POST /v1/auth/login                 email and password -> signed token
//	POST /v1/auth/refresh               a user token -> a new one, same expiry
//	GET  /v1/me                         the caller: principal, groups, apps and expiry
//	PATCH /v1/me                        a signed-in person: {display_name}
//	GET  /v1/me/permissions             ?resource=…&permission=… (each repeatable): what the caller may do
//	POST /v1/auth/logout                ends the caller's session
//	POST /v1/tokens:exchange            a sign-in token -> a short one for a registered app
//	POST /v1/tokens:delegate            a service's token and a person's app token -> a delegated one (delegate.go)
//	GET  /v1/apps, GET /v1/apps/{id}    first-party and external apps and the permissions each may use; ?kind=…
//	POST /v1/apps, PUT /v1/apps/{id}    platform owner: {manifest, approved_permissions}, an external app reviewed
//	POST /v1/apps/{id}/disable|enable, DELETE /v1/apps/{id}   platform owner
//	GET  /v1/presets                    sets of bindings for the common cases
//	POST /v1/presets/{id}/apply         {principal, resources, valid_until}
//	GET  /v1/bindings                   ?resource=…: who has access and why; ?principal=…: what one holds
//	PUT  /v1/bindings                   {bindings: [{resource, role, principal, valid_until}]}, owner of each resource
//	DELETE /v1/bindings                 the same body
//	GET  /v1/check                      ?principal&permission&resource
//	GET  /v1/users, POST /v1/users, PUT /v1/users/{email}   the last also disables and enables
//	POST /v1/users/{email}/password/reset   a temporary password, returned once
//	POST /v1/auth/password              {ticket, password}: replaces a temporary password during sign-in
//	PUT  /v1/me/password                {current_password, password}
//	groups                              see groups_http.go
//	GET/POST /v1/service-tokens, DELETE /v1/service-tokens/{id}
//	GET  /v1/revocations                ids of revoked tokens and ended sessions, for every service
//	GET  /v1/keys                       the public keys that verify IAM's tokens (JWKS), for every service
//	GET  /v1/audit                      ?limit ?offset ?service ?actor ?action (or group.*) ?since; {events, total, services, actors, actions}
//	GET  /v1/audit/integrity            whether the audit trail is as IAM wrote it; POST checks it now
//	POST /v1/audit/entries              {entries}; service:audit-writer only
//	GET  /v1/settings/public, GET /v1/settings, PUT /v1/settings
//	GET, DELETE /v1/users/{email}/sessions, DELETE …/sessions/{id}   a person's sign-ins, and ending them
//	profile pictures                    see avatar_http.go
//	second factors                      see mfa_http.go
func (s *Service) Handler() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/auth/login", s.login)
	mux.HandleFunc("POST /v1/auth/refresh", s.refresh)
	mux.HandleFunc("POST /v1/auth/logout", s.logout)
	mux.HandleFunc("POST /v1/auth/password", s.replaceTemporary)
	mux.HandleFunc("PUT /v1/me/password", s.person(s.changeMyPassword))
	mux.HandleFunc("GET /v1/me", s.me)
	mux.HandleFunc("PATCH /v1/me", s.person(s.patchMe))
	mux.HandleFunc("GET /v1/me/permissions", s.myPermissions)
	mux.HandleFunc("POST /v1/tokens:exchange", s.exchange)
	mux.HandleFunc("POST /v1/tokens:delegate", s.delegate)
	mux.HandleFunc("GET /v1/apps", s.listApps)
	mux.HandleFunc("GET /v1/apps/{id}", s.getApp)
	mux.HandleFunc("POST /v1/apps", s.can("iam.apps.manage", s.registerApp))
	mux.HandleFunc("PUT /v1/apps/{id}", s.can("iam.apps.manage", s.updateApp))
	mux.HandleFunc("POST /v1/apps/{id}/disable", s.can("iam.apps.manage", s.enableApp(false)))
	mux.HandleFunc("POST /v1/apps/{id}/enable", s.can("iam.apps.manage", s.enableApp(true)))
	mux.HandleFunc("DELETE /v1/apps/{id}", s.can("iam.apps.manage", s.removeApp))
	mux.HandleFunc("GET /v1/users", s.can("iam.users.list", s.listUsers))
	mux.HandleFunc("POST /v1/users", s.can("iam.users.create", s.createUser))
	mux.HandleFunc("PUT /v1/users/{email}", s.can("iam.users.update", s.updateUser))
	mux.HandleFunc("POST /v1/users/{email}/password/reset", s.can("iam.users.passwordReset", s.resetPassword))
	mux.HandleFunc("GET /v1/users/{email}/sessions", s.can("iam.sessions.list", s.listSessions))
	mux.HandleFunc("DELETE /v1/users/{email}/sessions", s.can("iam.sessions.end", s.endSessions))
	mux.HandleFunc("DELETE /v1/users/{email}/sessions/{id}", s.can("iam.sessions.end", s.endSessions))
	mux.HandleFunc("POST /v1/service-tokens", s.can("iam.serviceTokens.create", s.serviceToken))
	mux.HandleFunc("GET /v1/service-tokens", s.can("iam.serviceTokens.list", s.listServiceTokens))
	mux.HandleFunc("DELETE /v1/service-tokens/{id}", s.can("iam.serviceTokens.revoke", s.revokeServiceToken))
	// Not secret: the ids of revoked, unexpired tokens and ended sessions, for every service to refuse them.
	mux.HandleFunc("GET /v1/revocations", s.revocations)
	mux.HandleFunc("GET /v1/keys", s.publicKeys)
	mux.HandleFunc("POST /v1/audit/entries", s.appendAudit)
	mux.HandleFunc("GET /v1/audit/integrity", s.can("iam.audit.verify", s.auditIntegrity))
	mux.HandleFunc("POST /v1/audit/integrity", s.can("iam.audit.verify", s.verifyAudit))
	mux.HandleFunc("GET /v1/audit", s.can("iam.audit.read", s.auditLog))
	mux.HandleFunc("GET /v1/settings/public", s.publicSettings)
	mux.HandleFunc("GET /v1/settings", s.settings)
	mux.HandleFunc("PUT /v1/settings", s.can("iam.settings.update", s.putSettings))
	s.avatarRoutes(mux)
	s.groupRoutes(mux)
	s.bindingRoutes(mux)
	s.mfaRoutes(mux)
	return mux
}

type loginReq struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (s *Service) login(w http.ResponseWriter, r *http.Request) {
	var req loginReq
	if !decode(w, r, &req) {
		return
	}
	now := s.now()
	email, ip := strings.ToLower(strings.TrimSpace(req.Email)), clientIP(r)
	emailKey, ipKey := "email:"+email, "ip:"+ip
	for _, k := range []struct {
		key   string
		limit int
	}{{emailKey, maxFailuresPerKey}, {ipKey, maxFailuresPerIP}} {
		if blocked, wait := s.limits.blocked(k.key, k.limit, now); blocked {
			w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
			writeError(w, http.StatusTooManyRequests, "too many failed sign-in attempts; try again later")
			slog.Warn("iam: login throttled", "key", k.key)
			return
		}
	}
	res, err := s.SignIn(r.Context(), req.Email, req.Password, signInFrom{ip: ip, agent: r.UserAgent(), failed: s.limits.count(emailKey, now)})
	if errors.Is(err, ErrBadPassword) {
		n := s.limits.fail(emailKey, now)
		s.limits.fail(ipKey, now)
		reason := "password"
		if errors.Is(err, errDisabled) {
			reason = "disabled"
		}
		if err := s.signInFailed(r.Context(), email, ip, reason, n, maxFailuresPerKey, now); err != nil {
			slog.Error("iam: a failed sign-in is not in the audit trail", "err", err)
		}
		// The same answer for a wrong password, a missing user and a disabled user.
		writeError(w, http.StatusUnauthorized, "invalid email or password")
		return
	}
	if errors.Is(err, ErrExpired) {
		s.limits.reset(emailKey)
		if err := s.signInFailed(r.Context(), email, ip, "expired", 0, maxFailuresPerKey, now); err != nil {
			slog.Error("iam: a failed sign-in is not in the audit trail", "err", err)
		}
		writeError(w, http.StatusForbidden, "this account has expired; ask an administrator to extend it")
		return
	}
	if errors.Is(err, ErrTemporaryExpired) {
		s.limits.reset(emailKey)
		if err := s.signInFailed(r.Context(), email, ip, "temporary_password", 0, maxFailuresPerKey, now); err != nil {
			slog.Error("iam: a failed sign-in is not in the audit trail", "err", err)
		}
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error(), "code": "temporary_password_expired"})
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "login failed")
		return
	}
	s.limits.reset(emailKey)
	s.limits.reset("audit:" + email + "|" + ip)
	writeJSON(w, http.StatusOK, s.signInJSON(res))
}

func writeToken(w http.ResponseWriter, s *Service, tok string, exp time.Time) {
	writeJSON(w, http.StatusOK, s.grantJSON(tok, exp))
}

func (s *Service) refresh(w http.ResponseWriter, r *http.Request) {
	c, ok := s.caller(w, r)
	if !ok {
		return
	}
	tok, exp, err := s.Refresh(r.Context(), c)
	if errors.Is(err, ErrInactive) {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "refresh failed")
		return
	}
	writeToken(w, s, tok, exp)
}

type exchangeReq struct {
	Audience   string `json:"audience"`
	TTLSeconds int    `json:"ttl_seconds"`
}

func (s *Service) exchange(w http.ResponseWriter, r *http.Request) {
	c, ok := s.caller(w, r)
	if !ok {
		return
	}
	var req exchangeReq
	if !decode(w, r, &req) {
		return
	}
	tok, exp, perms, err := s.ExchangeToken(r.Context(), c, req.Audience, time.Duration(req.TTLSeconds)*time.Second)
	switch {
	case errors.Is(err, ErrInactive):
		writeError(w, http.StatusUnauthorized, err.Error())
	case errors.Is(err, ErrNotSignIn), errors.Is(err, ErrAppDisabled), errors.Is(err, ErrNotAppUser):
		writeError(w, http.StatusForbidden, err.Error())
	case err != nil:
		writeResult(w, 0, nil, err, "")
	default:
		writeJSON(w, http.StatusOK, map[string]any{"token": tok, "expires_at": exp, "audience": req.Audience, "permissions": perms})
	}
}

func (s *Service) me(w http.ResponseWriter, r *http.Request) {
	c, ok := s.caller(w, r)
	if !ok {
		return
	}
	p := auth.PrincipalOf(c.Kind, c.Subject)
	out := map[string]any{"principal": p, "name": principalName(p), "subject": c.Subject, "kind": c.Kind, "expires_at": nil}
	if c.ExpiresAt != 0 { // a device token that never expires has none
		out["expires_at"] = time.Unix(c.ExpiresAt, 0).UTC()
	}
	if c.Audience != "" {
		out["audience"] = c.Audience
	}
	if c.Actor != "" {
		out["actor"] = c.Actor
	}
	if c.Kind == signedtoken.KindUser || c.Kind == signedtoken.KindExchange || c.Kind == signedtoken.KindDelegated {
		a, err := s.activeAccount(r.Context(), c.Subject)
		if errors.Is(err, ErrInactive) {
			writeError(w, http.StatusUnauthorized, err.Error())
			return
		}
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "could not read the account")
			return
		}
		out["account_expires_at"] = a.expiresAt
		// The person's display name and when their picture last changed, for the console's avatar.
		var name string
		var avatarAt *time.Time
		err = s.db.QueryRow(r.Context(), `SELECT u.display_name, a.updated_at FROM users u LEFT JOIN user_avatars a ON a.user_id = u.id WHERE u.email = $1`, lowerEmail(c.Subject)).Scan(&name, &avatarAt)
		if err == nil {
			out["display_name"] = name
			if avatarAt != nil {
				out["avatar_version"] = avatarAt.UnixMilli()
			}
		}
		if c.Kind == signedtoken.KindUser {
			fav, err := s.FavoriteApps(r.Context(), c.Subject)
			if err != nil {
				writeError(w, http.StatusServiceUnavailable, "could not read the account")
				return
			}
			out["favorite_apps"] = fav
		}
	}
	groups, err := s.Groups(r.Context(), p)
	if err == nil {
		out["groups"] = groups
		out["apps"], err = s.Apps(r.Context(), p)
	}
	if err != nil {
		slog.Warn("iam: groups and apps unavailable", "err", err)
		writeError(w, http.StatusServiceUnavailable, "authorization unavailable")
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// maxPermissionChecks bounds one me/permissions request: resources × permissions.
const maxPermissionChecks = 200

type permissionResult struct {
	Resource   string `json:"resource"`
	Permission string `json:"permission"`
	Allowed    bool   `json:"allowed"`
}

func (s *Service) myPermissions(w http.ResponseWriter, r *http.Request) {
	c, ok := s.caller(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	res, perms := q["resource"], q["permission"]
	if len(res) == 0 || len(perms) == 0 || len(res)*len(perms) > maxPermissionChecks {
		writeError(w, http.StatusBadRequest, "give 1 to 200 resource × permission pairs: ?resource=…&permission=…")
		return
	}
	var reqs []authz.Request
	for _, rs := range res {
		for _, p := range perms {
			reqs = append(reqs, authz.Request{Permission: p, Resource: rs})
		}
	}
	allowed, err := s.authz.BatchCheckToken(r.Context(), auth.Token{Principal: auth.PrincipalOf(c.Kind, c.Subject), Kind: c.Kind, Audience: c.Audience}, reqs)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "authorization unavailable")
		return
	}
	out := make([]permissionResult, len(reqs))
	for i, rq := range reqs {
		out[i] = permissionResult{Resource: rq.Resource, Permission: rq.Permission, Allowed: allowed[i]}
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": out})
}

type mePatch struct {
	DisplayName *string `json:"display_name"`
}

func (s *Service) patchMe(w http.ResponseWriter, r *http.Request, c signedtoken.Claims) {
	var p mePatch
	if !decode(w, r, &p) {
		return
	}
	if p.DisplayName != nil {
		name := strings.TrimSpace(*p.DisplayName)
		if len(name) > 120 {
			writeError(w, http.StatusBadRequest, "a display name is at most 120 characters")
			return
		}
		tx, err := s.db.Begin(r.Context())
		if err != nil {
			writeError(w, http.StatusInternalServerError, "could not save")
			return
		}
		defer tx.Rollback(r.Context())
		if _, err := tx.Exec(r.Context(), `UPDATE users SET display_name = $2 WHERE email = $1`, lowerEmail(c.Subject), name); err != nil {
			writeError(w, http.StatusInternalServerError, "could not save")
			return
		}
		if err := s.audit(r.Context(), tx, "user:"+c.Subject, "user.rename", userName(lowerEmail(c.Subject)), name); err != nil || tx.Commit(r.Context()) != nil {
			writeError(w, http.StatusInternalServerError, "could not save")
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) listUsers(w http.ResponseWriter, r *http.Request, _ string) {
	var within time.Duration
	if v := r.URL.Query().Get("expiring_within"); v != "" {
		d, err := parseWithin(v)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		within = d
	}
	users, err := s.ListUsers(r.Context(), within)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not list users")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

type createUserReq struct {
	Email       string `json:"email"`
	DisplayName string `json:"display_name"`
	// Password is refused rather than ignored, so a caller that chose one does not hand it out.
	Password *string `json:"password"`
	// Bindings are granted to the new user; their principal is ignored.
	Bindings []Binding `json:"bindings"`
}

func (s *Service) createUser(w http.ResponseWriter, r *http.Request, actor string) {
	var req createUserReq
	if !decode(w, r, &req) {
		return
	}
	if len(req.Bindings) > 0 && !s.recentMFA(w, r) {
		return
	}
	if req.Password != nil {
		writeError(w, http.StatusBadRequest, errChosenPassword.Error())
		return
	}
	pw, until, err := s.CreateUser(r.Context(), actor, req.Email, req.DisplayName, req.Bindings)
	switch {
	case errors.Is(err, ErrExists):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, ErrForbidden):
		writeError(w, http.StatusForbidden, err.Error())
	case errors.Is(err, authz.ErrUnavailable):
		writeError(w, http.StatusServiceUnavailable, "authorization unavailable")
	case err != nil:
		// Validation failures (email, bindings) are the caller's to fix.
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		e := strings.ToLower(strings.TrimSpace(req.Email))
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusCreated, map[string]any{"email": e, "name": userName(e), "principal": "user:" + e, "password": pw, "password_expires_at": until})
	}
}

// parseWithin reads a window such as 7d or 36h, up to a year.
func parseWithin(v string) (time.Duration, error) {
	var d time.Duration
	var err error
	if n, ok := strings.CutSuffix(v, "d"); ok {
		var days int
		days, err = strconv.Atoi(n)
		d = time.Duration(days) * 24 * time.Hour
	} else {
		d, err = time.ParseDuration(v)
	}
	if err != nil || d <= 0 || d > 366*24*time.Hour {
		return 0, errors.New("expiring_within is a duration such as 7d or 36h, up to a year")
	}
	return d, nil
}

type userUpdateReq struct {
	// absent: unchanged; null: no expiry
	ExpiresAt json.RawMessage `json:"expires_at"`
	Disabled  *bool           `json:"disabled"`
}

func (s *Service) updateUser(w http.ResponseWriter, r *http.Request, actor string) {
	var req userUpdateReq
	if !decode(w, r, &req) {
		return
	}
	// Taking access away is immediate; giving it back needs a recent second factor.
	if req.Disabled != nil && !*req.Disabled && !s.recentMFA(w, r) {
		return
	}
	upd := UserUpdate{Disabled: req.Disabled}
	if len(req.ExpiresAt) > 0 {
		upd.SetExpiry = true
		if err := json.Unmarshal(req.ExpiresAt, &upd.ExpiresAt); err != nil {
			writeError(w, http.StatusBadRequest, "expires_at must be an RFC 3339 time or null")
			return
		}
	}
	u, err := s.UpdateUser(r.Context(), actor, r.PathValue("email"), upd)
	writeResult(w, http.StatusOK, u, err, "no such user")
}

// writeResult answers v, or the error: 404 for ErrNotFound, 400 for a broken rule, 403, 503 when the authorization
// service is down, 500 otherwise.
func writeResult(w http.ResponseWriter, status int, v any, err error, notFound string) {
	var bad invalid
	switch {
	case errors.Is(err, ErrNotFound):
		writeError(w, http.StatusNotFound, notFound)
	case errors.As(err, &bad):
		writeError(w, http.StatusBadRequest, bad.Error())
	case errors.Is(err, ErrForbidden):
		writeError(w, http.StatusForbidden, err.Error())
	case errors.Is(err, authz.ErrUnavailable):
		writeError(w, http.StatusServiceUnavailable, "authorization unavailable")
	case err != nil:
		slog.Error("iam: request failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not save")
	default:
		writeJSON(w, status, v)
	}
}

type serviceTokenReq struct {
	Subject  string `json:"subject"`
	Kind     string `json:"kind"`
	TTLHours int    `json:"ttl_hours"`
	// NeverExpires asks for a device token without an expiry.
	NeverExpires bool `json:"never_expires"`
}

func (s *Service) serviceToken(w http.ResponseWriter, r *http.Request, actor string) {
	var req serviceTokenReq
	if !decode(w, r, &req) {
		return
	}
	ttl := time.Duration(req.TTLHours) * time.Hour
	if req.TTLHours == 0 {
		ttl = 365 * 24 * time.Hour
	}
	if req.NeverExpires {
		ttl = NeverExpires
	}
	tok, exp, err := s.IssueServiceToken(r.Context(), actor, req.Kind, req.Subject, ttl)
	if err != nil {
		writeResult(w, 0, nil, err, "")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"token": tok, "subject": req.Subject, "kind": req.Kind,
		"principal": req.Kind + ":" + req.Subject, "expires_at": exp, "never_expires": req.NeverExpires})
}

// auditLog serves one page of the audit log: ?limit (1–500, default 100), ?offset, ?service, ?actor, ?via, ?action, ?since (RFC 3339).
func (s *Service) auditLog(w http.ResponseWriter, r *http.Request, _ string) {
	q := r.URL.Query()
	limit, err := strconv.Atoi(q.Get("limit"))
	if err != nil || limit <= 0 || limit > 500 {
		limit = 100
	}
	offset, err := strconv.Atoi(q.Get("offset"))
	if err != nil || offset < 0 {
		offset = 0
	}
	aq := AuditQuery{Limit: limit, Offset: offset, Service: q.Get("service"), Actor: q.Get("actor"), Via: q.Get("via"), Action: q.Get("action")}
	if v := q.Get("since"); v != "" {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			writeError(w, http.StatusBadRequest, "since must be an RFC 3339 time")
			return
		}
		aq.Since = &t
	}
	page, err := s.AuditPaged(r.Context(), aq)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read audit log")
		return
	}
	writeJSON(w, http.StatusOK, page)
}

// can passes sign-in and service tokens whose principal holds permission on the platform; exchanged app tokens and
// devices never manage IAM. The handler gets the caller's principal.
func (s *Service) can(permission string, next func(http.ResponseWriter, *http.Request, string)) http.HandlerFunc {
	return s.manager(func(w http.ResponseWriter, r *http.Request, actor string) {
		if s.allowedOn(w, r, actor, permission, resname.Platform) {
			next(w, r, actor)
		}
	})
}

// caller verifies the bearer token and that its session goes on. It writes 401 and returns false when the token is
// missing or invalid.
func (s *Service) caller(w http.ResponseWriter, r *http.Request) (signedtoken.Claims, bool) {
	h := r.Header.Get("Authorization")
	const prefix = "Bearer "
	if len(h) <= len(prefix) || !strings.EqualFold(h[:len(prefix)], prefix) {
		writeError(w, http.StatusUnauthorized, "missing bearer token")
		return signedtoken.Claims{}, false
	}
	c, err := s.Verify(strings.TrimSpace(h[len(prefix):]))
	if err != nil || auth.PrincipalOf(c.Kind, c.Subject) == "" {
		writeError(w, http.StatusUnauthorized, "invalid or expired token")
		return signedtoken.Claims{}, false
	}
	live, err := s.touchSession(r.Context(), c)
	if err != nil {
		slog.Warn("iam: could not read a session", "err", err)
		writeError(w, http.StatusServiceUnavailable, "could not read the session")
		return signedtoken.Claims{}, false
	}
	if !live {
		writeError(w, http.StatusUnauthorized, "this session has ended; sign in again")
		return signedtoken.Claims{}, false
	}
	return c, true
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	return decodeLimit(w, r, v, 16<<10)
}

func decodeLimit(w http.ResponseWriter, r *http.Request, v any, limit int64) bool {
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (s *Service) listServiceTokens(w http.ResponseWriter, r *http.Request, _ string) {
	ts, err := s.ServiceTokens(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not list tokens")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tokens": ts})
}

func (s *Service) revokeServiceToken(w http.ResponseWriter, r *http.Request, actor string) {
	err := s.RevokeServiceToken(r.Context(), actor, r.PathValue("id"))
	if errors.Is(err, ErrUnknownToken) {
		writeError(w, http.StatusNotFound, "no such service token")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not revoke the token")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) publicKeys(w http.ResponseWriter, _ *http.Request) {
	b, err := signedtoken.MarshalJWKS(s.keys.Public)
	if err != nil || len(s.keys.Public) == 0 {
		writeError(w, http.StatusServiceUnavailable, "no public keys")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "max-age=60")
	w.Write(b)
}

func (s *Service) revocations(w http.ResponseWriter, r *http.Request) {
	ids, err := s.Revoked(r.Context())
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "revocations unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"revoked": ids, "at": s.now().UTC()})
}
