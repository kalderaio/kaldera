package events

import (
	"maps"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/auth/stepuptest"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

// The routes the code steps up are those the contract marks, and publishing or withdrawing an assessment refuses a
// delegated token even for a reviewer: the step-up comes before the database is read.
func TestStepUpRoutesRefuseDelegatedTokens(t *testing.T) {
	stepuptest.Match(t, "events", slices.Collect(maps.Keys(stepUp)))
	az := authztest.New(t,
		authz.Tuple{User: "user:sei", Relation: "analyst", Object: "catalogue:main"},
		authz.Tuple{User: "user:sei", Relation: "reviewer", Object: "catalogue:main"},
	).WithApps(map[string][]string{"assistant": {permAssessmentsWrite, permAssessmentsReview}})
	as := &auth.Store{}
	as.SetPublicKeys(signedtokentest.PublicKeys())
	api := &API{Store: &Store{Authz: az}, Auth: as}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/assessments/{id}/{action}", api.moveAssessment)
	for route, actions := range stepUp {
		method, path, _ := strings.Cut(route, " ")
		for _, action := range actions {
			p := strings.NewReplacer("{id}", "as-1", "{action}", action).Replace(path)
			stepuptest.Refuses(t, mux, method, p, "sei", "assistant", map[string]string{"comment": "c"}, "If-Match", etag(3))
		}
	}
}
