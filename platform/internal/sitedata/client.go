package sitedata

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
)

// Client calls the platform's services the way the console does: BASE/api/<service>/v1/..., with a person's token.
type Client struct {
	Base  string
	Token string
	HTTP  *http.Client
}

// APIError is a service's refusal.
type APIError struct {
	Method, Path string
	Status       int
	Code         string
	Message      string
}

func (e *APIError) Error() string {
	msg := e.Message
	if msg == "" {
		msg = http.StatusText(e.Status)
	}
	return fmt.Sprintf("%s %s: %d %s", e.Method, e.Path, e.Status, msg)
}

// ErrStepUp stops a run: the token has no second factor from the last ten minutes, which critical changes need.
var ErrStepUp = errors.New("this change needs a second factor from the last ten minutes: sign in again with your " +
	"authenticator app or passkey, write the new token to the token file and run the import again (it applies only " +
	"what still differs)")

// StepUp reports whether err is a refusal for want of a recent second factor.
func StepUp(err error) bool {
	var e *APIError
	return errors.Is(err, ErrStepUp) || (errors.As(err, &e) && e.Status == http.StatusForbidden && e.Code == "mfa_required")
}

// NotFound reports whether err is a 404.
func NotFound(err error) bool {
	var e *APIError
	return errors.As(err, &e) && e.Status == http.StatusNotFound
}

// Do sends body (JSON) to the service and decodes the answer into out (when not nil).
func (c *Client) Do(ctx context.Context, method, service, path string, body, out any) error {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	url := strings.TrimRight(c.Base, "/") + "/api/" + service + path
	req, err := http.NewRequestWithContext(ctx, method, url, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	h := c.HTTP
	if h == nil {
		h = &http.Client{Timeout: 60 * time.Second}
	}
	resp, err := h.Do(req)
	if err != nil {
		return fmt.Errorf("%s %s: %w", method, service+path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode >= 300 {
		e := &APIError{Method: method, Path: "/api/" + service + path, Status: resp.StatusCode}
		var b struct {
			Error   string `json:"error"`
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		if json.Unmarshal(raw, &b) == nil {
			e.Code, e.Message = b.Code, b.Error
			if e.Message == "" {
				e.Message = b.Message
			}
		} else {
			e.Message = strings.TrimSpace(string(raw[:min(len(raw), 300)]))
		}
		if StepUp(e) {
			return fmt.Errorf("%s: %w", e.Path, ErrStepUp)
		}
		return e
	}
	if out == nil || len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	return json.Unmarshal(raw, out)
}

// PreciseLocations reports whether the caller may read the precise coordinates of every station and site.
func (c *Client) PreciseLocations(ctx context.Context) (bool, error) {
	var out struct {
		Results []struct {
			Allowed bool `json:"allowed"`
		} `json:"results"`
	}
	q := "/v1/me/permissions?resource=" + url.QueryEscape(resname.Platform) + "&permission=registry.network.readPreciseLocation"
	if err := c.Do(ctx, http.MethodGet, "iam", q, nil, &out); err != nil {
		return false, err
	}
	return len(out.Results) == 1 && out.Results[0].Allowed, nil
}
