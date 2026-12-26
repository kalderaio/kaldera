// Package stepuptest checks a service's step-up routes against its OpenAPI contract, and signs the delegated tokens
// that must never pass them.
package stepuptest

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"gopkg.in/yaml.v3"

	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

// Contract returns the operations of contracts/openapi/<service>.yaml marked x-step-up: true, as "METHOD /path",
// sorted.
func Contract(t testing.TB, service string) []string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(root(t), "contracts", "openapi", service+".yaml"))
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Paths map[string]map[string]yaml.Node `yaml:"paths"`
	}
	if err := yaml.Unmarshal(raw, &spec); err != nil {
		t.Fatalf("%s contract: %v", service, err)
	}
	var out []string
	for path, methods := range spec.Paths {
		for method, node := range methods {
			if method == "parameters" {
				continue
			}
			var op struct {
				StepUp *bool `yaml:"x-step-up"`
			}
			if err := node.Decode(&op); err != nil {
				t.Fatalf("%s %s %s: x-step-up: %v", service, method, path, err)
			}
			if op.StepUp != nil && *op.StepUp {
				out = append(out, strings.ToUpper(method)+" "+path)
			}
		}
	}
	slices.Sort(out)
	return out
}

// Match fails t unless the routes the service's code steps up are exactly those its contract marks.
func Match(t testing.TB, service string, routes []string) {
	t.Helper()
	got := slices.Sorted(slices.Values(routes))
	if want := Contract(t, service); !slices.Equal(got, want) {
		t.Errorf("%s steps up %q but its contract marks x-step-up on %q", service, got, want)
	}
}

// Delegated returns a token the service:assistant holds for the person email in app, with no second factor.
func Delegated(t testing.TB, email, app string) string {
	t.Helper()
	now := time.Now()
	return signedtokentest.Sign(t, signedtoken.Claims{Subject: email, Kind: signedtoken.KindDelegated, Audience: app,
		Actor: "service:assistant", ExpiresAt: now.Add(5 * time.Minute).Unix(), ID: "dt-test"}, now)
}

// Fresh returns the person's token exchanged for app right after a second factor: what the delegated token was
// traded for.
func Fresh(t testing.TB, email, app string) string {
	t.Helper()
	now := time.Now()
	return signedtokentest.Sign(t, signedtoken.Claims{Subject: email, Kind: signedtoken.KindExchange, Audience: app,
		ExpiresAt: now.Add(time.Hour).Unix(), AMR: []string{"pwd", auth.AMRMFA, "hwk"}, AuthTime: now.Unix()}, now)
}

// IsStepUp reports whether a response is the step-up refusal: 403 with code mfa_required.
func IsStepUp(status int, body []byte) bool {
	var b struct {
		Code string `json:"code"`
	}
	return status == 403 && json.Unmarshal(body, &b) == nil && b.Code == apierr.MFARequired.String()
}

// Check calls method path on h with a delegated token for email in app, then with the person's fresh exchanged
// token: the first must be refused with mfa_required, the second must get past step-up. header is name, value pairs.
func Check(t testing.TB, h http.Handler, method, path, email, app string, body any, header ...string) {
	t.Helper()
	Refuses(t, h, method, path, email, app, body, header...)
	if code, b := Call(h, method, path, Fresh(t, email, app), body, header...); IsStepUp(code, b) {
		t.Errorf("%s %s with the person's own fresh token: %d %s", method, path, code, b)
	}
}

// Refuses fails t unless method path on h refuses a delegated token for email in app with mfa_required.
func Refuses(t testing.TB, h http.Handler, method, path, email, app string, body any, header ...string) {
	t.Helper()
	if code, b := Call(h, method, path, Delegated(t, email, app), body, header...); !IsStepUp(code, b) {
		t.Errorf("%s %s with a delegated token: %d %s", method, path, code, b)
	}
}

// Call serves one request with the bearer token tok and returns the status and body.
func Call(h http.Handler, method, path, tok string, body any, header ...string) (int, []byte) {
	var b bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&b).Encode(body)
	}
	r := httptest.NewRequest(method, path, &b)
	r.Header.Set("Authorization", "Bearer "+tok)
	r.Header.Set("Content-Type", "application/json")
	for i := 0; i+1 < len(header); i += 2 {
		r.Header.Set(header[i], header[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w.Code, w.Body.Bytes()
}

func root(t testing.TB) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, "contracts", "openapi")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatal("no contracts/openapi above the test's directory")
		}
		dir = parent
	}
}
