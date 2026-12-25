package events

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

// The alert routing is one versioned settings document (scope "routing") in the events database: channels, which
// name their secrets in the secret store, and routes. Every replica follows it.

const (
	RoutingSettingsKind  = "events.routing"
	RoutingScope         = "routing"
	routingSettingsTable = "events_routing_settings"
	permRoutingRead      = "events.routing.read"
	permRoutingUpdate    = "events.routing.update"
)

// ValidateRoutingSettings checks the routing document and returns it normalised (defaults filled).
func ValidateRoutingSettings(scope string, doc json.RawMessage) (json.RawMessage, error) {
	if scope != RoutingScope {
		return nil, settingsdoc.Invalid("the alert routing has one scope, %q", RoutingScope)
	}
	var r Routing
	if err := settingsdoc.Decode(doc, &r); err != nil {
		return nil, settingsdoc.Invalid("%v", err)
	}
	if err := r.resolve(); err != nil {
		return nil, settingsdoc.Invalid("%v", err)
	}
	return json.Marshal(r)
}

func (s *Settings) currentRouting() Routing {
	if r := s.routing.Load(); r != nil {
		return *r
	}
	r := Routing{}
	_ = r.resolve()
	return r
}

func (s *Settings) loadRouting(cur map[string]settingsdoc.Entry) error {
	r := Routing{}
	if e, ok := cur[RoutingScope]; ok && !e.Removed() {
		if err := json.Unmarshal(e.Doc, &r); err != nil {
			return err
		}
	}
	if err := r.resolve(); err != nil {
		return err
	}
	s.routing.Store(&r)
	return nil
}

// WatchRouting reloads the routing on every change until ctx ends. A document that does not load keeps the
// routing in use.
func (s *Settings) WatchRouting(ctx context.Context, every time.Duration) {
	s.RoutingStore.Watch(ctx, every, func(cur map[string]settingsdoc.Entry) {
		if err := s.loadRouting(cur); err != nil {
			slog.Error("events: alert routing not applied; keeping the routing in use", "err", err)
			return
		}
		if err := s.load(s.Store.Current()); err != nil {
			slog.Error("events: volcano settings not reloaded with the new routing", "err", err)
			return
		}
		r := s.currentRouting()
		slog.Info("events: alert routing loaded", "channels", len(r.Channels), "routes", len(r.Routes))
	})
}

// SeedRouting writes the seed file's routing when the database holds none.
func (s *Settings) SeedRouting(ctx context.Context, path string) (bool, error) {
	ok, err := s.RoutingStore.SeedFile(ctx, path, RoutingSettingsKind, ValidateRoutingSettings)
	if err != nil || !ok {
		return ok, err
	}
	if err := s.loadRouting(s.RoutingStore.Current()); err != nil {
		return true, err
	}
	return true, s.load(s.Store.Current())
}

func (a *API) mountRoutingSettings(mux *http.ServeMux) {
	if a.Settings.routingDocs == nil {
		return
	}
	a.Settings.routingDocs.Mount(mux, "/v1/alert-routing/settings", permRoutingRead, permRoutingUpdate, func(w http.ResponseWriter, r *http.Request, perm string) (string, bool) {
		t, ok := a.require(w, r, perm, resname.Platform)
		return t.Subject, ok
	})
}

// RoutingSettings stores the routing document in the events database.
func (s *Store) RoutingSettings() settingsdoc.Backend {
	return &settingsdoc.PG{Pool: s.db, Table: routingSettingsTable}
}
