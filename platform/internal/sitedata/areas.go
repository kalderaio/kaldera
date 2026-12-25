package sitedata

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/alarms"
	"github.com/openkaldera/kaldera/platform/internal/events"
)

// Areas are in import order: what a later area refers to comes first.
var areas = []Area{
	&collectionArea{name: "platform", title: "the observatory's name, defaults, support contact, notice and sign-in policy",
		colls: register(&Collection{Name: "iam.settings", Section: "settings", Service: "iam", List: "/v1/settings",
			Singleton: true, Envelope: "settings", Fields: []string{"observatory", "defaults", "support", "notice", "security"},
			Update: "PUT /v1/settings", UpdateNote: "changing security.mfa needs a second factor from the last ten minutes"})},
	&docArea{name: "volcanoes", title: "volcanoes and their per-volcano settings", service: "events", prefix: "/v1/settings",
		kind: "events.volcanoes", validate: events.ValidateVolcanoSettings},
	&docArea{name: "criteria", title: "forecast rules: multi-parameter alarm criteria per volcano", service: "alarms",
		prefix: "/v1/criteria", kind: "alarms.criteria", validate: alarms.ValidateCriteria},
	&docArea{name: "alert-routing", title: "where event alerts go", service: "events", prefix: "/v1/alert-routing/settings",
		kind: "events.routing", validate: events.ValidateRoutingSettings,
		// The name of a file in the secret store, never its content.
		secretNames: []string{"scopes.*.channels.*.secret"}},
	&docArea{name: "deformation", title: "GNSS, tilt and EDM networks per volcano", service: "deformation", prefix: "/v1/settings",
		kind: "deformation.network", restricted: []string{
			"stations[].lon", "stations[].lat", "stations[].height_m",
			"edm[].benchmark.lon", "edm[].benchmark.lat", "edm[].benchmark.height_m",
			"edm[].reflector.lon", "edm[].reflector.lat", "edm[].reflector.height_m"}},
	&docArea{name: "infrasound", title: "infrasound arrays per volcano", service: "infrasound", prefix: "/v1/settings",
		kind: "infrasound.arrays", restricted: []string{"arrays[].elements[].lon", "arrays[].elements[].lat", "arrays[].elements[].elevation_m"}},
	&thermalArea{},
	&collectionArea{name: "people", title: "people, groups and who may do what where", colls: register(
		&Collection{Name: "iam.users", Section: "users", Service: "iam", List: "/v1/users", ListKey: "users", ID: "email",
			Key: []string{"email"}, Fields: []string{"email", "display_name", "expires_at"}, Info: []string{"display_name"},
			Omit: []string{"email"}, Update: "PUT /v1/users/{id}",
			CreateNote: "create this person in Access first: signing in needs a password, which a bundle never holds",
			Ignore:     func(r map[string]any) bool { return r["disabled"] == true }},
		&Collection{Name: "iam.groups", Section: "groups", Service: "iam", List: "/v1/groups", ListKey: "groups",
			Key: []string{"id"}, Fields: []string{"id", "display_name", "description", "members"},
			Create: "POST /v1/groups", Update: "PUT /v1/groups/{id}",
			Subs:  []Sub{{Field: "members", Route: "PUT /v1/groups/{id}/members", Wrap: "members"}},
			Clean: dropExpiredMembers},
		&Collection{Name: "iam.bindings", Section: "bindings", Service: "iam", Lister: listBindings,
			Key: []string{"principal", "resource", "role"}, Fields: []string{"principal", "resource", "role", "valid_until"},
			Batch: &Batch{Route: "PUT /v1/bindings", Wrap: "bindings", Max: 90}, Check: personOnSite,
			Ignore: func(r map[string]any) bool { return expired(r["valid_until"]) }},
	)},
	&collectionArea{name: "oncall", title: "on-call teams, their rota and alarm routing", colls: register(
		&Collection{Name: "alarms.teams", Section: "teams", Service: "alarms", List: "/v1/teams", ListKey: "teams",
			Key: []string{"display_name"}, Fields: []string{"display_name", "description", "members", "head", "rotation", "escalation", "channels"},
			Create: "POST /v1/teams", Update: "PUT /v1/teams/{id}"},
		&Collection{Name: "alarms.rules", Section: "rules", Service: "alarms", List: "/v1/rules", ListKey: "rules",
			Key:    []string{"display_name"},
			Fields: []string{"display_name", "order", "sources", "subject_kinds", "subject_ids", "min_severity", "team_id", "notify", "enabled"},
			Refs:   []Ref{{Path: "team_id", As: "team", To: "alarms.teams"}},
			Create: "POST /v1/rules", Update: "PUT /v1/rules/{id}"},
	)},
	&collectionArea{name: "broadcast", title: "public warning contacts, channels and templates", colls: register(
		&Collection{Name: "broadcast.settings", Section: "settings", Service: "broadcast", List: "/v1/settings", Singleton: true,
			Fields: []string{"quiet_hours", "approval_priorities", "default_timezone", "retention_days", "stop_keywords", "ack_keywords"},
			Update: "PUT /v1/settings"},
		&Collection{Name: "broadcast.channels", Section: "channels", Service: "broadcast", List: "/v1/channels", ListKey: "channels",
			Key: []string{"id"}, Fields: []string{"id", "config", "daily_quota", "rate_per_minute", "requires_opt_in"},
			Omit: []string{"id"}, Update: "PUT /v1/channels/{id}",
			CreateNote: "the channels are fixed: whatsapp, email, sms and telegram",
			UpdateNote: "credentials are not in a bundle: set them in Broadcast → Channels"},
		&Collection{Name: "broadcast.organisations", Section: "organisations", Service: "broadcast", List: "/v1/organisations",
			ListKey: "organisations", Key: []string{"display_name"},
			Fields: []string{"display_name", "type", "region", "phone", "email", "website", "notes"},
			Create: "POST /v1/organisations", Update: "PUT /v1/organisations/{id}"},
		&Collection{Name: "broadcast.groups", Section: "groups", Service: "broadcast", List: "/v1/groups", ListKey: "groups",
			Key: []string{"display_name"}, Fields: []string{"display_name", "description", "colour", "kind", "rules"},
			Refs:   []Ref{{Path: "rules.organisations", To: "broadcast.organisations"}, {Path: "rules.groups", To: "broadcast.groups"}},
			Create: "POST /v1/groups", Update: "PUT /v1/groups/{id}"},
		&Collection{Name: "broadcast.contacts", Section: "contacts", Service: "broadcast", List: "/v1/contacts", ListKey: "contacts",
			Key: []string{"display_name"}, Person: contactPerson,
			Fields: []string{"display_name", "organisation_id", "role", "region", "language", "phones", "emails", "whatsapp",
				"telegram", "notes", "groups", "consent"},
			Strip: []string{"consent.*.at"},
			Refs: []Ref{{Path: "organisation_id", As: "organisation", To: "broadcast.organisations"},
				{Path: "groups", To: "broadcast.groups"}},
			Subs:   []Sub{{Field: "consent", Route: "PUT /v1/contacts/{id}/consent/{key}", PerKey: true, OnCreate: true}},
			Create: "POST /v1/contacts", Update: "PUT /v1/contacts/{id}"},
		&Collection{Name: "broadcast.suppressions", Section: "suppressions", Service: "broadcast", List: "/v1/suppressions",
			ListKey: "suppressions", Key: []string{"channel", "address"}, Fields: []string{"channel", "address", "reason", "note"},
			Create: "POST /v1/suppressions"},
		&Collection{Name: "broadcast.templates", Section: "templates", Service: "broadcast", List: "/v1/templates", ListKey: "templates",
			Key: []string{"display_name"}, Fields: []string{"display_name", "purpose", "priority", "variants"},
			Strip:  []string{"variants[].whatsapp_approval", "variants[].whatsapp_reason"},
			Create: "POST /v1/templates", Update: "PUT /v1/templates/{id}",
			AddNote:    "created as a draft: submit it and have someone else approve it in Broadcast",
			UpdateNote: "the template goes back to draft and needs approval again"},
	)},
	&collectionArea{name: "aviation", title: "VONA settings and recipients", colls: register(
		&Collection{Name: "aviation.settings", Section: "settings", Service: "aviation", List: "/v1/settings", Singleton: true,
			Fields: []string{"svo", "contacts", "cloud_unit", "elev_unit", "numbering", "reissue", "two_person_rule",
				"broadcast_priority", "aftn", "eruption_types"},
			Update: "PUT /v1/settings"},
		&Collection{Name: "aviation.recipients", Section: "recipients", Service: "aviation", List: "/v1/recipients", ListKey: "recipients",
			Key:    []string{"channel", "address"},
			Fields: []string{"channel", "address", "display_name", "kind", "broadcast_contact_id", "active", "notes"},
			Refs:   []Ref{{Path: "broadcast_contact_id", As: "broadcast_contact", To: "broadcast.contacts"}},
			Create: "POST /v1/recipients", Update: "PUT /v1/recipients/{id}"},
	)},
	&collectionArea{name: "lahar", title: "lahar rivers, places along them, rain gauges and flow detectors", colls: register(
		&Collection{Name: "lahar.rivers", Section: "rivers", Service: "lahar", List: "/v1/rivers", ListKey: "rivers",
			Key:    []string{"volcano_id", "display_name"},
			Fields: []string{"volcano_id", "display_name", "sector", "channel", "catchment", "deposit", "thresholds", "warning"},
			Refs: []Ref{{Path: "warning.template_id", As: "template", To: "broadcast.templates"},
				{Path: "warning.group_ids", As: "groups", To: "broadcast.groups"}},
			Subs: []Sub{{Field: "thresholds", Route: "PUT /v1/rivers/{id}/thresholds"},
				{Field: "warning", Route: "PUT /v1/rivers/{id}/warning"}},
			Fixed: []string{"volcano_id"}, Create: "POST /v1/rivers", Update: "PATCH /v1/rivers/{id}"},
		&Collection{Name: "lahar.points", Section: "points", Service: "lahar", List: "/v1/points", ListKey: "points",
			Key:    []string{"river", "display_name"},
			Fields: []string{"river_id", "display_name", "kind", "distance_km", "lon", "lat", "population", "note"},
			Refs:   []Ref{{Path: "river_id", As: "river", To: "lahar.rivers"}},
			Create: "POST /v1/points", Update: "PATCH /v1/points/{id}"},
		&Collection{Name: "lahar.gauges", Section: "gauges", Service: "lahar", List: "/v1/gauges", ListKey: "gauges",
			Key: []string{"display_name"},
			Fields: []string{"display_name", "site_id", "instrument_id", "station", "channel", "lon", "lat", "elevation_m",
				"river_ids", "active"},
			Refs:       []Ref{{Path: "river_ids", As: "rivers", To: "lahar.rivers"}},
			Restricted: []string{"lon", "lat", "elevation_m"},
			Create:     "POST /v1/gauges", Update: "PATCH /v1/gauges/{id}"},
		&Collection{Name: "lahar.detectors", Section: "detectors", Service: "lahar", List: "/v1/detectors", ListKey: "detectors",
			Key: []string{"river", "display_name"},
			Fields: []string{"river_id", "display_name", "kind", "site_id", "station", "channel", "distance_km", "lon", "lat",
				"camera", "cctv_url", "active"},
			Refs:       []Ref{{Path: "river_id", As: "river", To: "lahar.rivers"}},
			Restricted: []string{"lon", "lat"},
			Create:     "POST /v1/detectors", Update: "PATCH /v1/detectors/{id}"},
	)},
	&collectionArea{name: "gas", title: "gas instruments, fumaroles and flux thresholds", colls: register(
		&Collection{Name: "gas.instruments", Section: "instruments", Service: "gas", List: "/v1/instruments", ListKey: "instruments",
			Key: []string{"id"},
			Fields: []string{"id", "volcano_id", "display_name", "kind", "lon", "lat", "elevation_m", "station", "scan", "active",
				"notes"},
			Restricted: []string{"lon", "lat", "elevation_m"},
			Fixed:      []string{"id", "kind"}, Create: "POST /v1/instruments", Update: "PATCH /v1/instruments/{id}"},
		&Collection{Name: "gas.fumaroles", Section: "fumaroles", Service: "gas", List: "/v1/fumaroles", ListKey: "fumaroles",
			Key: []string{"volcano_id", "display_name"}, Fields: []string{"volcano_id", "display_name", "field", "lon", "lat", "notes"},
			Fixed: []string{"volcano_id"}, Create: "POST /v1/fumaroles", Update: "PATCH /v1/fumaroles/{id}"},
		&Collection{Name: "gas.thresholds", Section: "thresholds", Service: "gas", Lister: listGasThresholds, ID: "volcano_id",
			Key: []string{"volcano_id"},
			Fields: []string{"volcano_id", "flux_watch_t_d", "flux_warning_t_d", "flux_window_h", "ratio_window_h", "baseline_days",
				"co2_so2_jump", "co2_so2_warning", "h2s_so2_jump", "min_good_scans"},
			Omit: []string{"volcano_id"}, Create: "PUT /v1/thresholds/{key}", Update: "PUT /v1/thresholds/{id}",
			Ignore: func(r map[string]any) bool { return r["defaults_in_use"] == true }},
	)},
}

// Areas lists every area in import order.
func Areas() []Area { return slices.Clone(areas) }

// AreaByName returns the area, or nil.
func AreaByName(name string) Area {
	for _, a := range areas {
		if a.Name() == name {
			return a
		}
	}
	return nil
}

func escape(s string) string { return url.PathEscape(s) }

func expired(v any) bool {
	s, _ := v.(string)
	t, err := time.Parse(time.RFC3339, s)
	return err == nil && t.Before(time.Now())
}

func dropExpiredMembers(rec map[string]any) {
	ms, ok := rec["members"].([]any)
	if !ok {
		return
	}
	out := []any{}
	for _, m := range ms {
		if mm, _ := m.(map[string]any); mm != nil && !expired(mm["expires_at"]) {
			out = append(out, m)
		}
	}
	rec["members"] = out
}

// listBindings reads what each person and group holds directly; IAM has no list of every binding.
func listBindings(ctx context.Context, s *Site) ([]map[string]any, error) {
	var principals []string
	for _, l := range []struct{ coll, prefix string }{{"iam.users", "user:"}, {"iam.groups", "group:"}} {
		ix, err := s.index(ctx, l.coll)
		if err != nil {
			return nil, err
		}
		for _, r := range ix.recs {
			principals = append(principals, l.prefix+r.ID)
		}
	}
	var out []map[string]any
	for _, p := range principals {
		var b struct {
			Bindings []map[string]any `json:"bindings"`
		}
		if err := s.C.Do(ctx, http.MethodGet, "iam", "/v1/bindings?principal="+url.QueryEscape(p), nil, &b); err != nil {
			return nil, err
		}
		for _, x := range b.Bindings {
			if x["principal"] == p {
				out = append(out, x)
			}
		}
	}
	return out, nil
}

// personOnSite blocks a binding of someone the site does not have, which IAM would refuse with the whole batch.
func personOnSite(ctx context.Context, s *Site, rec map[string]any) (string, error) {
	email, ok := strings.CutPrefix(scalar(rec["principal"]), "user:")
	if !ok || email == "*" {
		return "", nil
	}
	ix, err := s.index(ctx, "iam.users")
	if err != nil {
		return "", err
	}
	if _, ok := ix.byID[strings.ToLower(email)]; !ok {
		return "create " + email + " in Access first, then import again", nil
	}
	return "", nil
}

// listGasThresholds reads the thresholds of every volcano the events service knows.
func listGasThresholds(ctx context.Context, s *Site) ([]map[string]any, error) {
	ids, err := volcanoIDs(ctx, s)
	if err != nil {
		return nil, err
	}
	var out []map[string]any
	for _, id := range ids {
		var t map[string]any
		if err := s.C.Do(ctx, http.MethodGet, "gas", "/v1/thresholds?volcano="+url.QueryEscape(id), nil, &t); err != nil {
			return nil, fmt.Errorf("gas thresholds of %s: %w", id, err)
		}
		t["volcano_id"] = id
		out = append(out, t)
	}
	return out, nil
}

func volcanoIDs(ctx context.Context, s *Site) ([]string, error) {
	var out struct {
		Scopes []struct {
			Scope string `json:"scope"`
		} `json:"scopes"`
	}
	if err := s.C.Do(ctx, http.MethodGet, "events", "/v1/settings", nil, &out); err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(out.Scopes))
	for _, sc := range out.Scopes {
		ids = append(ids, sc.Scope)
	}
	return ids, nil
}
