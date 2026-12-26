// Package broadcast keeps the contacts the platform warns and informs (with their organisations, groups, segments
// and consent per channel), reviewed message templates, the channels messages leave by, and broadcasts: who gets
// them, their approval, sending at each channel's rate, delivery, replies and acknowledgements.
// contracts/openapi/broadcast.yaml is its contract.
package broadcast

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

type Service struct {
	Store Store
	Auth  *auth.Store
	Authz *authz.Authorizer
	// Providers send each channel's messages; a channel without one uses the simulated provider.
	Providers map[string]Provider
	// Sealer encrypts the channel secrets written through the API. Nil: only references to secrets are accepted.
	Sealer *Sealer
	// Resolver reads referenced secrets (ref:env:…, ref:file:…).
	Resolver SecretResolver
	// Webhooks holds the shared secrets inbound provider callbacks are verified with.
	Webhooks WebhookSecrets
	Now      func() time.Time

	routes   []Route
	wakeCh   chan struct{}
	wakeOnce sync.Once
}

// Route is one operation, with the permission it needs.
type Route = api.Route

func (s *Service) now() time.Time { return api.Clock(s.Now) }

func (s *Service) server() api.Server {
	return api.Server{Name: "broadcast", Title: "the broadcast service", Auth: s.Auth, Authz: s.Authz, Now: s.Now, StepUp: stepUp, MaxBody: 8 << 20}
}

// stepUp are the routes that need a person's recent second factor: sending a public warning or a page.
var stepUp = map[string]bool{"POST /v1/broadcasts/{id}/send": true, "POST /v1/pages": true}

// handle registers an operation that needs permission on the platform.
func (s *Service) handle(mux *http.ServeMux, pattern, permission string, fn func(c *call)) {
	s.routes = append(s.routes, s.server().Handle(mux, pattern, permission, func(c *api.Call) { fn(&call{Call: c, s: s}) }))
}

// public registers an operation without a token: fn verifies the caller by the provider's signature.
func (s *Service) public(mux *http.ServeMux, pattern string, fn func(c *call)) {
	s.routes = append(s.routes, s.server().Public(mux, pattern, func(c *api.Call) { fn(&call{Call: c, s: s}) }))
}

type call struct {
	*api.Call
	s *Service
}

func (c *call) read(fn func(t tx)) { docstore.Run(c.Ctx(), c.s.Store.Read, fn) }

func (c *call) write(fn func(t tx)) { docstore.Run(c.Ctx(), c.s.Store.Write, fn) }

// decode reads the body as a JSON object; an empty body is an empty object when optional.
func (c *call) decode(optional bool) map[string]any {
	b := c.Body()
	if len(strings.TrimSpace(string(b))) == 0 && optional {
		return map[string]any{}
	}
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		api.Refuse(apierr.InvalidBody, "a JSON object is required")
	}
	m, ok := v.(map[string]any)
	if !ok {
		api.Refuse(apierr.InvalidBody, "the body must be a JSON object")
	}
	return m
}

// Routes registers every operation of the contract.
func (s *Service) Routes(mux *http.ServeMux) []Route {
	s.routes = nil
	s.contactRoutes(mux)
	s.templateRoutes(mux)
	s.channelRoutes(mux)
	s.broadcastRoutes(mux)
	s.pageRoutes(mux)
	s.webhookRoutes(mux)
	return s.routes
}
