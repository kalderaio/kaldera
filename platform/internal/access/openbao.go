package access

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Bao signs through OpenBao's SSH secrets engine. It logs in with an AppRole and renews or repeats the login before
// the token runs out; a static token (development) is used as given.
type Bao struct {
	URL      string // e.g. https://openbao.openbao.svc:8200
	SSHMount string
	SSHRole  string
	// StationRole signs certificates for station sessions, on the same mount.
	StationRole string
	HostMount   string
	// AppRole: RoleID and SecretID, at auth/<AppRoleMount>/login. Token instead skips the login.
	AppRoleMount string
	RoleID       string
	SecretID     string
	Token        string
	HTTP         *http.Client

	mu        sync.Mutex
	token     string
	expires   time.Time // zero: does not expire
	lease     time.Duration
	renewable bool
	hostCA    string
}

type baoError struct {
	status int
	msg    string
}

func (e *baoError) Error() string { return fmt.Sprintf("openbao: status %d: %s", e.status, e.msg) }

func (b *Bao) do(ctx context.Context, method, path, token string, in, out any) error {
	var body io.Reader
	if in != nil {
		j, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(j)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(b.URL, "/")+"/v1/"+path, body)
	if err != nil {
		return err
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("X-Vault-Token", token)
	}
	resp, err := b.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("openbao: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("openbao: %w", err)
	}
	if resp.StatusCode/100 != 2 {
		var e struct {
			Errors []string `json:"errors"`
		}
		_ = json.Unmarshal(raw, &e)
		return &baoError{status: resp.StatusCode, msg: strings.Join(e.Errors, "; ")}
	}
	if out == nil {
		return nil
	}
	if s, ok := out.(*string); ok {
		*s = string(raw)
		return nil
	}
	return json.Unmarshal(raw, out)
}

type baoAuth struct {
	Auth struct {
		ClientToken   string `json:"client_token"`
		LeaseDuration int    `json:"lease_duration"`
		Renewable     bool   `json:"renewable"`
	} `json:"auth"`
}

func (b *Bao) setToken(a baoAuth, now time.Time) {
	b.token, b.renewable = a.Auth.ClientToken, a.Auth.Renewable
	b.lease = time.Duration(a.Auth.LeaseDuration) * time.Second
	b.expires = time.Time{}
	if b.lease > 0 {
		b.expires = now.Add(b.lease)
	}
}

// currentToken returns a token with more than a third of its lease left, renewing or logging in again as needed.
func (b *Bao) currentToken(ctx context.Context, forceLogin bool) (string, error) {
	if b.Token != "" {
		return b.Token, nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	now := time.Now()
	if !forceLogin && b.token != "" {
		if b.fresh(now) {
			return b.token, nil
		}
		if b.renewable && b.expires.After(now) {
			var a baoAuth
			err := b.do(ctx, http.MethodPost, "auth/token/renew-self", b.token, map[string]any{}, &a)
			if err == nil && a.Auth.ClientToken != "" {
				b.setToken(a, now)
				if b.fresh(now) {
					return b.token, nil
				}
			} else {
				slog.Warn("access: openbao token renewal failed; logging in again", "err", err)
			}
		}
	}
	if b.RoleID == "" || b.SecretID == "" {
		return "", errors.New("openbao: no AppRole credentials and no token")
	}
	mount := b.AppRoleMount
	if mount == "" {
		mount = "approle"
	}
	var a baoAuth
	if err := b.do(ctx, http.MethodPost, "auth/"+mount+"/login", "", map[string]string{"role_id": b.RoleID, "secret_id": b.SecretID}, &a); err != nil {
		return "", err
	}
	if a.Auth.ClientToken == "" {
		return "", errors.New("openbao: AppRole login returned no token")
	}
	b.setToken(a, now)
	return b.token, nil
}

func (b *Bao) fresh(now time.Time) bool {
	return b.expires.IsZero() || b.expires.Sub(now) > b.lease/3
}

// authed calls with the current token, logging in again once when OpenBao refuses it.
func (b *Bao) authed(ctx context.Context, method, path string, in, out any) error {
	tok, err := b.currentToken(ctx, false)
	if err != nil {
		return err
	}
	err = b.do(ctx, method, path, tok, in, out)
	var be *baoError
	if errors.As(err, &be) && be.status == http.StatusForbidden && b.Token == "" {
		if tok, err = b.currentToken(ctx, true); err != nil {
			return err
		}
		err = b.do(ctx, method, path, tok, in, out)
	}
	return err
}

// SignRequest is exactly what is sent to {mount}/sign/{role}.
type SignRequest struct {
	PublicKey       string            `json:"public_key"`
	ValidPrincipals string            `json:"valid_principals"`
	TTL             string            `json:"ttl"`
	CertType        string            `json:"cert_type"`
	KeyID           string            `json:"key_id"`
	Extensions      map[string]string `json:"extensions"`
}

// Sign returns the signed certificate in OpenSSH's one-line form.
func (b *Bao) Sign(ctx context.Context, req SignRequest) (string, error) {
	return b.sign(ctx, b.SSHRole, req)
}

// SignStation signs with the station role.
func (b *Bao) SignStation(ctx context.Context, req SignRequest) (string, error) {
	role := b.StationRole
	if role == "" {
		role = "station-admin"
	}
	return b.sign(ctx, role, req)
}

func (b *Bao) sign(ctx context.Context, role string, req SignRequest) (string, error) {
	var out struct {
		Data struct {
			SignedKey string `json:"signed_key"`
		} `json:"data"`
	}
	if err := b.authed(ctx, http.MethodPost, b.SSHMount+"/sign/"+role, req, &out); err != nil {
		return "", err
	}
	if out.Data.SignedKey == "" {
		return "", errors.New("openbao: no certificate in the response")
	}
	return strings.TrimSpace(out.Data.SignedKey), nil
}

// HostCA returns the host CA's public key. The public_key path needs no token; config/ca is tried with one.
func (b *Bao) HostCA(ctx context.Context) (string, error) {
	b.mu.Lock()
	cached := b.hostCA
	b.mu.Unlock()
	if cached != "" {
		return cached, nil
	}
	var key string
	err := b.do(ctx, http.MethodGet, b.HostMount+"/public_key", "", nil, &key)
	if err != nil || !strings.HasPrefix(strings.TrimSpace(key), "ssh-") {
		var out struct {
			Data struct {
				PublicKey string `json:"public_key"`
			} `json:"data"`
		}
		if err2 := b.authed(ctx, http.MethodGet, b.HostMount+"/config/ca", nil, &out); err2 != nil {
			if err == nil {
				err = err2
			}
			return "", err
		}
		key = out.Data.PublicKey
	}
	key = strings.TrimSpace(key)
	if !strings.HasPrefix(key, "ssh-") {
		return "", errors.New("openbao: host CA public key not found")
	}
	b.mu.Lock()
	b.hostCA = key
	b.mu.Unlock()
	return key, nil
}

// Ping checks OpenBao is initialised and unsealed (a standby counts).
func (b *Bao) Ping(ctx context.Context) error {
	return b.do(ctx, http.MethodGet, "sys/health?standbyok=true", "", nil, nil)
}
