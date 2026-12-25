package sitedata

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"slices"
	"sort"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

// collectionArea is an area made of records a service keeps one by one.
type collectionArea struct {
	name, title string
	colls       []*Collection
}

func (a *collectionArea) Name() string  { return a.name }
func (a *collectionArea) Title() string { return a.title }

func (a *collectionArea) Restricted() []string {
	var out []string
	for _, c := range a.colls {
		for _, f := range c.Restricted {
			out = append(out, c.Section+"[]."+f)
		}
	}
	return out
}

func (a *collectionArea) Sections() []Section {
	out := make([]Section, len(a.colls))
	for i, c := range a.colls {
		out[i] = Section{Name: c.Section, Fields: c.bundleFields()}
	}
	return out
}

func (a *collectionArea) Export(ctx context.Context, s *Site, withhold bool) (*File, error) {
	f := &File{Area: a.name, Body: map[string]any{}}
	if len(a.Restricted()) > 0 {
		f.Locations, f.Restricted = LocationsIncluded, a.Restricted()
		if withhold {
			f.Locations = LocationsWithheld
		}
	}
	for _, c := range a.colls {
		v, err := s.exportCollection(ctx, c, withhold)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", c.Section, err)
		}
		if v != nil {
			f.Body[c.Section] = v
		}
	}
	return f, nil
}

func (a *collectionArea) Plan(ctx context.Context, s *Site, f *File) (*Plan, error) {
	p := &Plan{Area: a.name}
	for _, c := range a.colls {
		if _, ok := f.Body[c.Section]; !ok {
			continue
		}
		items, err := s.planCollection(ctx, c, f)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", c.Section, err)
		}
		p.Items = append(p.Items, items...)
	}
	return p, nil
}

func (a *collectionArea) Apply(ctx context.Context, s *Site, f *File, p *Plan) error {
	for _, c := range a.colls {
		if err := s.applyCollection(ctx, c, f, p.Items); err != nil {
			return err
		}
	}
	p.Applied = true
	return nil
}

func (a *collectionArea) Validate(f *File, b *Bundle) []string {
	errs := checkHeader(a, f)
	for k := range f.Body {
		if !slices.ContainsFunc(a.colls, func(c *Collection) bool { return c.Section == k }) {
			errs = append(errs, fmt.Sprintf("unknown section %q", k))
		}
	}
	for _, c := range a.colls {
		errs = append(errs, validateCollection(c, f, b)...)
	}
	return append(errs, secrets(f.Body, nil)...)
}

// docArea is a service's settings documents (settingsdoc), imported through the service's own import route, which
// validates, diffs and writes every scope in one transaction.
type docArea struct {
	name, title, service, prefix, kind string
	validate                           func(scope string, doc json.RawMessage) (json.RawMessage, error)
	// restricted are paths inside one scope's document.
	restricted  []string
	secretNames []string
}

func (a *docArea) Name() string         { return a.name }
func (a *docArea) Title() string        { return a.title }
func (a *docArea) Sections() []Section  { return []Section{{Name: "scopes"}} }
func (a *docArea) Restricted() []string { return prefixed("scopes.*.", a.restricted) }
func prefixed(p string, l []string) []string {
	var out []string
	for _, x := range l {
		out = append(out, p+x)
	}
	return out
}

type settingsExport struct {
	Kind   string                     `json:"kind"`
	Scopes map[string]json.RawMessage `json:"scopes"`
}

func (a *docArea) Export(ctx context.Context, s *Site, withhold bool) (*File, error) {
	var ex settingsExport
	if err := s.C.Do(ctx, http.MethodGet, a.service, a.prefix+"/export", nil, &ex); err != nil {
		return nil, err
	}
	if ex.Kind != a.kind {
		return nil, fmt.Errorf("%s exported %q, not %q", a.service, ex.Kind, a.kind)
	}
	f := &File{Area: a.name, Kind: a.kind, Body: map[string]any{"scopes": plainMap(ex.Scopes)}}
	if len(a.restricted) > 0 {
		f.Locations, f.Restricted = LocationsIncluded, a.Restricted()
		if withhold {
			f.Locations = LocationsWithheld
			for _, p := range f.Restricted {
				deletePath(f.Body, p)
			}
		}
	}
	return f, nil
}

func (a *docArea) body(f *File) map[string]any {
	return map[string]any{"kind": a.kind, "scopes": f.Body["scopes"]}
}

func (a *docArea) Plan(ctx context.Context, s *Site, f *File) (*Plan, error) {
	p := &Plan{Area: a.name}
	scopes, _ := f.Body["scopes"].(map[string]any)
	if f.withheld() {
		for _, k := range sortedKeys(scopes) {
			p.Items = append(p.Items, &Item{Section: "scopes", Key: k, Action: Blocked, Note: errWithheld.Error()})
		}
		return p, nil
	}
	var res struct {
		Scopes []struct {
			Scope   string `json:"scope"`
			Status  string `json:"status"`
			Changes []struct {
				Path string `json:"path"`
				Old  any    `json:"old"`
				New  any    `json:"new"`
			} `json:"changes"`
		} `json:"scopes"`
	}
	if err := s.C.Do(ctx, http.MethodPost, a.service, a.prefix+"/import?dry_run=true", a.body(f), &res); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, sc := range res.Scopes {
		it := &Item{Section: "scopes", Key: sc.Scope, Action: map[string]string{"added": Add, "changed": Change}[sc.Status]}
		if it.Action == "" {
			it.Action = Unchanged
		}
		for _, c := range sc.Changes {
			it.Changes = append(it.Changes, pathChange(c.Path, c.Old, c.New))
		}
		seen[sc.Scope] = true
		p.Items = append(p.Items, it)
	}
	var cur struct {
		Scopes []struct {
			Scope string `json:"scope"`
		} `json:"scopes"`
	}
	if err := s.C.Do(ctx, http.MethodGet, a.service, a.prefix, nil, &cur); err != nil {
		return nil, err
	}
	for _, sc := range cur.Scopes {
		if !seen[sc.Scope] {
			p.Items = append(p.Items, &Item{Section: "scopes", Key: sc.Scope, Action: SiteOnly, Note: "kept; an import never removes"})
		}
	}
	return p, nil
}

func (a *docArea) Apply(ctx context.Context, s *Site, f *File, p *Plan) error {
	if !p.Pending() {
		p.Applied = true
		return nil
	}
	err := s.C.Do(ctx, http.MethodPost, a.service, a.prefix+"/import", a.body(f), nil)
	if StepUp(err) {
		return err
	}
	for _, it := range p.Items {
		if it.Action != Add && it.Action != Change {
			continue
		}
		if err != nil {
			it.Error = err.Error()
		} else {
			it.Done = true
		}
	}
	p.Applied = err == nil
	return nil
}

func (a *docArea) Validate(f *File, _ *Bundle) []string {
	errs := checkHeader(a, f)
	if f.Kind != a.kind {
		errs = append(errs, fmt.Sprintf("kind must be %q", a.kind))
	}
	for k := range f.Body {
		if k != "scopes" {
			errs = append(errs, fmt.Sprintf("unknown section %q", k))
		}
	}
	scopes, ok := f.Body["scopes"].(map[string]any)
	if !ok {
		return append(errs, "scopes must be a mapping of scope to document")
	}
	for _, k := range sortedKeys(scopes) {
		doc, ok := scopes[k].(map[string]any)
		if !ok {
			errs = append(errs, fmt.Sprintf("scopes.%s is not a mapping", k))
			continue
		}
		if a.validate != nil && !f.withheld() {
			raw, _ := json.Marshal(doc)
			if _, err := a.validate(k, raw); err != nil {
				errs = append(errs, err.Error())
			}
		}
	}
	return append(errs, secrets(f.Body, a.secretNames)...)
}

// thermalArea is the thermal service's documents: hotspot settings per volcano, and calibration and regions of
// interest per camera.
type thermalArea struct{}

var thermalSections = []struct{ section, list, listKey, idField, route string }{
	{"volcanoes", "/v1/volcanoes", "volcanoes", "id", "/v1/volcanoes/%s/settings"},
	{"cameras", "/v1/cameras", "cameras", "sid", "/v1/cameras/%s/settings"},
}

func (a *thermalArea) Name() string { return "thermal" }
func (a *thermalArea) Title() string {
	return "thermal hotspot settings, camera calibration and regions of interest"
}
func (a *thermalArea) Restricted() []string { return nil }
func (a *thermalArea) Sections() []Section {
	return []Section{{Name: "volcanoes"}, {Name: "cameras"}}
}

const thermalKind = "thermal.settings"

type thermalEntry struct {
	Version int            `json:"version"`
	Doc     map[string]any `json:"doc"`
}

func (a *thermalArea) current(ctx context.Context, s *Site) (map[string]map[string]thermalEntry, error) {
	out := map[string]map[string]thermalEntry{}
	for _, ts := range thermalSections {
		var l map[string][]map[string]any
		if err := s.C.Do(ctx, http.MethodGet, "thermal", ts.list, nil, &l); err != nil {
			return nil, err
		}
		out[ts.section] = map[string]thermalEntry{}
		for _, r := range l[ts.listKey] {
			if v, _ := r["settings_version"].(float64); v <= 0 {
				continue
			}
			id := scalar(r[ts.idField])
			var e thermalEntry
			if err := s.C.Do(ctx, http.MethodGet, "thermal", fmt.Sprintf(ts.route, escape(id)), nil, &e); err != nil {
				return nil, err
			}
			if e.Doc != nil {
				out[ts.section][id] = e
			}
		}
	}
	return out, nil
}

func (a *thermalArea) Export(ctx context.Context, s *Site, _ bool) (*File, error) {
	cur, err := a.current(ctx, s)
	if err != nil {
		return nil, err
	}
	f := &File{Area: a.Name(), Kind: thermalKind, Body: map[string]any{}}
	for sec, m := range cur {
		docs := map[string]any{}
		for id, e := range m {
			docs[id] = e.Doc
		}
		f.Body[sec] = docs
	}
	return f, nil
}

func (a *thermalArea) Plan(ctx context.Context, s *Site, f *File) (*Plan, error) {
	p := &Plan{Area: a.Name()}
	for _, ts := range thermalSections {
		docs, _ := f.Body[ts.section].(map[string]any)
		for _, id := range sortedKeys(docs) {
			it := &Item{Section: ts.section, Key: id}
			var e thermalEntry
			err := s.C.Do(ctx, http.MethodGet, "thermal", fmt.Sprintf(ts.route, escape(id)), nil, &e)
			switch {
			case NotFound(err):
				it.Action, it.Note = Blocked, "the site has no such "+strings.TrimSuffix(ts.section, "s")
			case err != nil:
				return nil, err
			case e.Doc == nil:
				it.Action = Add
			default:
				it.Changes = diffRecs(e.Doc, plainMap(docs[id]))
				it.Action = Unchanged
				if len(it.Changes) > 0 {
					it.Action = Change
				}
			}
			p.Items = append(p.Items, it)
		}
	}
	cur, err := a.current(ctx, s)
	if err != nil {
		return nil, err
	}
	for _, ts := range thermalSections {
		docs, _ := f.Body[ts.section].(map[string]any)
		for _, id := range sortedKeys(cur[ts.section]) {
			if _, ok := docs[id]; !ok {
				p.Items = append(p.Items, &Item{Section: ts.section, Key: id, Action: SiteOnly, Note: "kept; an import never removes"})
			}
		}
	}
	return p, nil
}

func (a *thermalArea) Apply(ctx context.Context, s *Site, f *File, p *Plan) error {
	for _, it := range p.Items {
		if (it.Action != Add && it.Action != Change) || it.Done {
			continue
		}
		route := thermalSections[0].route
		if it.Section == "cameras" {
			route = thermalSections[1].route
		}
		path := fmt.Sprintf(route, escape(it.Key))
		docs, _ := f.Body[it.Section].(map[string]any)
		var e thermalEntry
		err := s.C.Do(ctx, http.MethodGet, "thermal", path, nil, &e)
		if err == nil {
			err = s.C.Do(ctx, http.MethodPut, "thermal", path, map[string]any{"version": e.Version, "doc": docs[it.Key], "note": "site data import"}, nil)
		}
		if StepUp(err) {
			return err
		}
		if err != nil {
			it.Error = err.Error()
			continue
		}
		it.Done = true
	}
	p.Applied = true
	return nil
}

func (a *thermalArea) Validate(f *File, _ *Bundle) []string {
	errs := checkHeader(a, f)
	if f.Kind != thermalKind {
		errs = append(errs, fmt.Sprintf("kind must be %q", thermalKind))
	}
	for k, v := range f.Body {
		if k != "volcanoes" && k != "cameras" {
			errs = append(errs, fmt.Sprintf("unknown section %q", k))
			continue
		}
		m, ok := v.(map[string]any)
		if !ok {
			errs = append(errs, k+" must be a mapping of id to document")
			continue
		}
		for id, d := range m {
			if _, ok := d.(map[string]any); !ok {
				errs = append(errs, fmt.Sprintf("%s.%s is not a mapping", k, id))
			}
		}
	}
	return append(errs, secrets(f.Body, nil)...)
}

// secretFields are field names that hold credentials. A bundle never carries them.
var secretFields = []string{"password", "password_hash", "secret", "secrets", "token", "access_token", "api_key",
	"bot_token", "smtp_password", "private_key", "client_secret", "recovery_codes", "totp"}

// secrets finds credential fields anywhere in v, except at the allowed paths (which hold names, not values).
func secrets(v any, allowed []string) []string {
	var errs []string
	var visit func(v any, at string)
	visit = func(v any, at string) {
		switch x := v.(type) {
		case map[string]any:
			for _, k := range sortedKeys(x) {
				p := k
				if at != "" {
					p = at + "." + k
				}
				if slices.Contains(secretFields, strings.ToLower(k)) && !matchesAny(p, allowed) {
					errs = append(errs, p+": credentials are never kept in a bundle")
				}
				visit(x[k], p)
			}
		case []any:
			for i, e := range x {
				visit(e, fmt.Sprintf("%s[%d]", at, i))
			}
		}
	}
	visit(v, "")
	return errs
}

// matchesAny matches a concrete path ("scopes.routing.channels.ops.secret") against patterns with * segments.
func matchesAny(p string, patterns []string) bool {
	for _, pat := range patterns {
		if ok, _ := path.Match(strings.ReplaceAll(pat, ".", "/"), strings.ReplaceAll(p, ".", "/")); ok {
			return true
		}
	}
	return false
}

func pathChange(p string, old, new any) settingsdoc.PathChange {
	return settingsdoc.PathChange{Path: p, Old: old, New: new}
}

func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
