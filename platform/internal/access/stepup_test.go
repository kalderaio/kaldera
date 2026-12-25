package access

import (
	"maps"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth/stepuptest"
)

// stepUp are the routes whose handlers also ask for the person's recent second factor: those that open a way into
// the platform's servers or a station.
var stepUp = map[string]bool{"POST /v1/access/ssh-certificates": true, "POST /v1/access/station-sessions": true}

// The routes the code steps up are those the contract marks: a person's sign-in without a recent second factor gets
// mfa_required on each. A delegated token, even traded for a sign-in with a fresh second factor, is refused before
// that, since only a person's own sign-in may open remote access, and nothing is signed or opened.
func TestStepUpRoutesRefuseDelegatedTokens(t *testing.T) {
	stepuptest.Match(t, "access", slices.Collect(maps.Keys(stepUp)))
	e := newStationEnv(t)
	e.svc.Authz.WithApps(map[string][]string{"assistant": {"access.certificates.create", "access.stationSessions.create"}})
	_, line := edKey(t)
	bodies := map[string]any{
		"POST /v1/access/ssh-certificates": map[string]any{"target": DefaultTarget, "public_key": line, "reason": reason, "duration_minutes": 30},
		"POST /v1/access/station-sessions": map[string]any{"station": "ST01", "public_key": line, "reason": stationReason, "duration_minutes": 30},
	}
	for route := range stepUp {
		method, path, _ := strings.Cut(route, " ")
		if rec := e.call(method, path, passwordOnlyToken(t, "ops@example.org", time.Now()), bodies[route]); !stepuptest.IsStepUp(rec.Code, rec.Body.Bytes()) {
			t.Errorf("%s without a recent second factor: %d %s", route, rec.Code, rec.Body)
		}
		if rec := e.call(method, path, stepuptest.Delegated(t, "ops@example.org", "assistant"), bodies[route]); rec.Code != http.StatusForbidden {
			t.Errorf("%s with a delegated token: %d %s", route, rec.Code, rec.Body)
		}
	}
	if len(e.bao.signed) != 0 {
		t.Error("a certificate was signed")
	}
}
