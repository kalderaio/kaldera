package broadcast

import (
	"maps"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/auth/stepuptest"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

// The routes the code steps up are those the contract marks, and each refuses a delegated token even when the person
// had just given a second factor.
func TestStepUpRoutesRefuseDelegatedTokens(t *testing.T) {
	stepuptest.Match(t, "broadcast", slices.Collect(maps.Keys(stepUp)))
	fx := newFixture(t)
	fx.svc.Auth.SetPublicKeys(signedtokentest.PublicKeys())
	fx.svc.Authz.WithApps(map[string][]string{"assistant": {"broadcast.messages.send", "broadcast.pages.send"}})
	mux := http.NewServeMux()
	fx.svc.Routes(mux)
	for route := range stepUp {
		method, path, _ := strings.Cut(route, " ")
		stepuptest.Check(t, mux, method, strings.ReplaceAll(path, "{id}", "no-such-broadcast"), admin, "assistant", nil)
	}
}
