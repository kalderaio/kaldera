// Package apierrtest checks the shape of a service's refusals in its tests.
package apierrtest

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

// Check fails the test when a response of 400 or more is not the catalogue's shape, with the code's own status.
func Check(t testing.TB, res *http.Response, body []byte) {
	t.Helper()
	if res.StatusCode < 400 {
		return
	}
	at := res.Request.Method + " " + res.Request.URL.Path
	var r apierr.Reply
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&r); err != nil || r.Error == "" {
		t.Errorf("%s: %d is not a refusal of the catalogue's shape: %s", at, res.StatusCode, body)
		return
	}
	for _, c := range apierr.All {
		if c.String() != r.Code {
			continue
		}
		if c.Status() != res.StatusCode {
			t.Errorf("%s: %s came with %d, not %d", at, r.Code, res.StatusCode, c.Status())
		}
		if (c == apierr.InvalidField || c == apierr.FieldRequired) && r.Field == "" {
			t.Errorf("%s: %s does not name its field: %s", at, r.Code, r.Error)
		}
		return
	}
	t.Errorf("%s: code %q is not in the catalogue: %s", at, r.Code, body)
}
