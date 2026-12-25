package auth

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// AuditWho is who an audit line names: "by" the principal and, when a service acted for the person, "via" that
// service, so a delegated change reads by user:ana@… via service:assistant.
func AuditWho(by, via string) []any {
	if via == "" {
		return []any{"by", by}
	}
	return []any{"by", by, "via", via}
}

// AuditWho is the token's "by" and "via" for an audit line.
func (t Token) AuditWho() []any { return AuditWho(t.Principal, t.Actor) }

// RequestVia is the service acting for the person on a request already authenticated, read from its bearer token;
// "" when it is not a delegated token. It does not verify the token again: call it only after authentication.
func RequestVia(r *http.Request) string {
	payload, _, ok := strings.Cut(bearer(r), ".")
	if !ok {
		return ""
	}
	b, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil {
		return ""
	}
	var c struct {
		Kind  string `json:"kind"`
		Actor string `json:"act"`
	}
	if json.Unmarshal(b, &c) != nil || c.Kind != signedtoken.KindDelegated {
		return ""
	}
	return c.Actor
}
