package iam

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// Binding grants a role (a relation of the resource's type) on a resource to a principal: user:<email>,
// group:<id> (its members), service:<name>, device:<id>, or user:* (everyone signed in).
type Binding struct {
	Resource   string     `json:"resource"`
	Role       string     `json:"role"`
	Principal  string     `json:"principal"`
	ValidUntil *time.Time `json:"valid_until,omitempty"`
}

// maxBindings is how many bindings one request may change; OpenFGA applies up to 100 tuples atomically.
const maxBindings = 90

var (
	serviceNameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)
	deviceIDRe    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
)

var ErrForbidden = errors.New("forbidden")

func fgaUser(principal string) (string, error) {
	kind, id, ok := strings.Cut(principal, ":")
	if !ok || id == "" {
		return "", invalid("a principal is user:<email>, group:<id>, service:<name>, device:<id> or user:*")
	}
	switch kind {
	case "user":
		if id == "*" {
			return principal, nil
		}
		if _, err := NormaliseEmail(id); err != nil {
			return "", invalid("principal " + principal + ": " + err.Error())
		}
		return "user:" + strings.ToLower(id), nil
	case "group":
		if !groupIDRe.MatchString(id) {
			return "", invalid("principal " + principal + ": not a group id")
		}
		return "group:" + id + "#member", nil
	case "service":
		if !serviceNameRe.MatchString(id) {
			return "", invalid("principal " + principal + ": not a service name")
		}
		return principal, nil
	case "device":
		if !deviceIDRe.MatchString(id) {
			return "", invalid("principal " + principal + ": not a device id")
		}
		return principal, nil
	}
	return "", invalid("a principal is user:<email>, group:<id>, service:<name>, device:<id> or user:*")
}

func principalOf(user string) string { return strings.TrimSuffix(user, "#member") }

// tupleOf checks b against the model and returns its tuple.
func (s *Service) tupleOf(b Binding) (authz.Tuple, error) {
	n, err := resname.Parse(b.Resource)
	if err != nil {
		return authz.Tuple{}, invalid(fmt.Sprintf("resource %q is not a full resource name", b.Resource))
	}
	obj, err := n.Object()
	if err != nil {
		return authz.Tuple{}, invalid(fmt.Sprintf("roles cannot be granted on %s", b.Resource))
	}
	user, err := fgaUser(b.Principal)
	if err != nil {
		return authz.Tuple{}, err
	}
	m := s.authz.Model()
	typ, _ := authz.SplitObject(obj)
	// The events service's members API writes the same tuples; reading by everyone is the catalogue's visibility.
	if typ == "catalogue" && user == "user:*" {
		return authz.Tuple{}, invalid("everyone's access to a catalogue is its visibility, set on the catalogue")
	}
	grantable := false
	for _, r := range m.Grantable(typ) {
		grantable = grantable || r == b.Role
	}
	if !grantable {
		return authz.Tuple{}, invalid(fmt.Sprintf("%q is not a role on a %s; roles: %s", b.Role, typ, strings.Join(m.Grantable(typ), ", ")))
	}
	cond := ""
	if b.ValidUntil != nil {
		cond = "valid_until"
		if !b.ValidUntil.After(s.now()) {
			return authz.Tuple{}, invalid("valid_until must be in the future")
		}
	}
	if !m.Accepts(typ, b.Role, user, cond) {
		what := "cannot be granted"
		if cond != "" && m.Accepts(typ, b.Role, user, "") {
			what = "cannot be granted with an expiry"
		}
		return authz.Tuple{}, invalid(fmt.Sprintf("%s on a %s %s to %s", b.Role, typ, what, b.Principal))
	}
	t := authz.Tuple{User: user, Relation: b.Role, Object: obj}
	if b.ValidUntil != nil {
		v := b.ValidUntil.UTC().Truncate(time.Second)
		t.ValidUntil = &v
	}
	return t, nil
}

// iamParents are the containment tuples of resources IAM owns, written with their first grant.
func iamParent(object string) (authz.Tuple, bool) {
	typ, _ := authz.SplitObject(object)
	if typ == "app" || typ == "group" {
		return authz.Tuple{User: authz.Platform, Relation: "parent", Object: object}, true
	}
	return authz.Tuple{}, false
}

// ReconcileApps places every first-party app in the platform, so the platform's owners own each app before anyone
// is granted it. It is idempotent.
func (s *Service) ReconcileApps(ctx context.Context) error {
	have, err := s.authz.Backend().Read(ctx, authz.Filter{User: authz.Platform, Relation: "parent", Object: "app:"})
	if err != nil {
		return err
	}
	held := map[string]bool{}
	for _, t := range have {
		held[t.Object] = true
	}
	var writes []authz.Tuple
	for _, id := range s.authz.FirstPartyApps() {
		if o := appObject(id); !held[o] {
			writes = append(writes, authz.Tuple{User: authz.Platform, Relation: "parent", Object: o})
		}
	}
	for len(writes) > 0 {
		n := min(len(writes), 100)
		if err := s.authz.Write(ctx, writes[:n], nil); err != nil {
			return err
		}
		writes = writes[n:]
	}
	return nil
}

// ChangeBindings grants set and withdraws remove, in one request, after checking that actor owns every resource
// involved. Each change is audited with the resource's full name.
func (s *Service) ChangeBindings(ctx context.Context, actor string, set, remove []Binding) error {
	if len(set)+len(remove) == 0 {
		return nil
	}
	if len(set)+len(remove) > maxBindings {
		return invalid(fmt.Sprintf("at most %d bindings in one request", maxBindings))
	}
	var writes, deletes, parents []authz.Tuple
	seen := map[string]bool{}
	for _, b := range set {
		t, err := s.tupleOf(b)
		if err != nil {
			return err
		}
		if err := s.checkPrincipalExists(ctx, b.Principal); err != nil {
			return err
		}
		writes = append(writes, t)
		if p, ok := iamParent(t.Object); ok && !seen[t.Object] {
			seen[t.Object] = true
			parents = append(parents, p)
		}
	}
	for _, b := range remove {
		b.ValidUntil = nil
		t, err := s.tupleOf(b)
		if err != nil {
			return err
		}
		deletes = append(deletes, t)
	}
	// An app or a group is in the platform from its first grant, so the platform's owners own it.
	if err := s.authz.Write(ctx, parents, nil); err != nil {
		return err
	}
	for _, b := range append(append([]Binding{}, set...), remove...) {
		ok, err := s.authz.Check(ctx, actor, "iam.bindings.set", b.Resource)
		if err != nil {
			return err
		}
		if !ok {
			return fmt.Errorf("%w: granting roles on %s needs owner", ErrForbidden, b.Resource)
		}
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	for _, b := range set {
		detail := b.Role + " to " + b.Principal
		if b.ValidUntil != nil {
			detail += " until " + b.ValidUntil.UTC().Format(time.RFC3339)
		}
		if err := s.audit(ctx, tx, actor, "binding.set", b.Resource, detail); err != nil {
			return err
		}
	}
	for _, b := range remove {
		if err := s.audit(ctx, tx, actor, "binding.remove", b.Resource, b.Role+" from "+b.Principal); err != nil {
			return err
		}
	}
	if err := s.authz.Write(ctx, writes, deletes); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Service) checkPrincipalExists(ctx context.Context, principal string) error {
	kind, id, _ := strings.Cut(principal, ":")
	switch {
	case kind == "user" && id != "*":
		var n int
		if err := s.db.QueryRow(ctx, `SELECT count(*) FROM users WHERE email = $1`, strings.ToLower(id)).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			return invalid("no such user " + id)
		}
	case kind == "group":
		var n int
		if err := s.db.QueryRow(ctx, `SELECT count(*) FROM groups WHERE id = $1`, id).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			return invalid("no such group " + id)
		}
	}
	return nil
}

// Grant is one way a principal holds roles on a resource.
type Grant struct {
	Principal string `json:"principal"`
	// Roles are the resource's roles this grant gives, such as [owner, operator, viewer].
	Roles      []string    `json:"roles"`
	ValidUntil *time.Time  `json:"valid_until,omitempty"`
	Source     GrantSource `json:"source"`
}

// GrantSource is where a grant comes from: a role on the resource itself or on one that contains it, held
// directly or as a member of a group.
type GrantSource struct {
	Resource string `json:"resource"`
	Object   string `json:"object"`
	Role     string `json:"role"`
	Group    string `json:"group,omitempty"`
	// Inherited is set when the role is held on a resource that contains this one.
	Inherited bool `json:"inherited"`
}

// Access lists who holds which roles on resource, directly, through groups and through the resources that contain
// it. Expired grants are left out.
func (s *Service) Access(ctx context.Context, resource string) ([]Grant, error) {
	n, err := resname.Parse(resource)
	if err != nil {
		return nil, invalid(fmt.Sprintf("resource %q is not a full resource name", resource))
	}
	target, err := n.Object()
	if err != nil {
		return nil, invalid(fmt.Sprintf("%s has no roles of its own", resource))
	}
	be := s.authz.Backend()
	m := s.authz.Model()
	typ, _ := authz.SplitObject(target)
	now := s.now()

	ancestors, names, err := s.ancestry(ctx, n, target)
	if err != nil {
		return nil, err
	}
	gives := map[authz.Source][]string{}
	for _, role := range m.Grantable(typ) {
		for _, src := range m.Sources(typ, role) {
			gives[src] = append(gives[src], role)
		}
	}
	type key struct{ principal, object, role, group string }
	found := map[key]*Grant{}
	var order []key
	add := func(k key, roles []string, until *time.Time) {
		if found[k] == nil {
			found[k] = &Grant{Principal: k.principal, Roles: roles, ValidUntil: until, Source: GrantSource{
				Resource: names[k.object], Object: k.object, Role: k.role, Group: k.group, Inherited: k.object != target}}
			order = append(order, k)
		}
	}
	members := map[string][]authz.Tuple{}
	for _, obj := range ancestors {
		ts, err := be.Read(ctx, authz.Filter{Object: obj})
		if err != nil {
			return nil, err
		}
		ot, _ := authz.SplitObject(obj)
		for _, t := range ts {
			roles := gives[authz.Source{Type: ot, Relation: t.Relation}]
			if len(roles) == 0 || expired(t.ValidUntil, now) {
				continue
			}
			add(key{principalOf(t.User), obj, t.Relation, ""}, roles, t.ValidUntil)
			gid, isGroup := strings.CutSuffix(t.User, "#member")
			if !isGroup {
				continue
			}
			if _, ok := members[gid]; !ok {
				ms, err := be.Read(ctx, authz.Filter{Object: gid, Relation: "member"})
				if err != nil {
					return nil, err
				}
				members[gid] = ms
			}
			for _, mt := range members[gid] {
				if !expired(mt.ValidUntil, now) {
					add(key{mt.User, obj, t.Relation, gid}, roles, earliest(t.ValidUntil, mt.ValidUntil))
				}
			}
		}
	}
	// A source that can give a role does not always give it (an intersection, a task the catalogue has not turned
	// on): keep the roles each principal really holds.
	var qs []authz.Query
	type ref struct {
		k    key
		role string
	}
	var refs []ref
	for _, k := range order {
		if k.principal == "user:*" {
			continue
		}
		user := k.principal
		if strings.HasPrefix(user, "group:") {
			user += "#member"
		}
		for _, role := range found[k].Roles {
			qs = append(qs, authz.Query{User: user, Relation: role, Object: target})
			refs = append(refs, ref{k, role})
		}
	}
	held := map[ref]bool{}
	if len(qs) > 0 {
		res, err := be.BatchCheck(ctx, qs)
		if err != nil {
			return nil, err
		}
		for i, ok := range res {
			held[refs[i]] = ok
		}
	}
	out := []Grant{}
	for _, k := range order {
		g := found[k]
		if k.principal != "user:*" {
			var roles []string
			for _, r := range g.Roles {
				if held[ref{k, r}] {
					roles = append(roles, r)
				}
			}
			g.Roles = roles
		}
		if len(g.Roles) > 0 {
			sort.Strings(g.Roles)
			out = append(out, *g)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Principal != out[j].Principal {
			return out[i].Principal < out[j].Principal
		}
		return out[i].Source.Inherited != out[j].Source.Inherited && !out[i].Source.Inherited
	})
	return out, nil
}

// ancestry returns target and every object that contains it, nearest first, with their full names where they can
// be built.
func (s *Service) ancestry(ctx context.Context, n resname.Name, target string) ([]string, map[string]string, error) {
	names := map[string]string{target: n.String()}
	ids := map[string]string{} // authz type -> id, for building the names of containers
	order := []string{target}
	seen := map[string]bool{target: true}
	for i := 0; i < len(order) && i < 20; i++ {
		ts, err := s.authz.Backend().Read(ctx, authz.Filter{Object: order[i], Relation: "parent"})
		if err != nil {
			return nil, nil, err
		}
		for _, t := range ts {
			if !seen[t.User] {
				seen[t.User] = true
				order = append(order, t.User)
				typ, id := authz.SplitObject(t.User)
				ids[typ] = id
			}
		}
	}
	for _, o := range order[1:] {
		names[o] = objectName(o, ids)
	}
	return order, names, nil
}

// objectName builds an object's full name from its id and the ids of its containers, or returns "" when its
// resource type cannot be told.
func objectName(object string, containers map[string]string) string {
	typ, id := authz.SplitObject(object)
	for _, t := range resname.Types {
		if t.Authz != typ {
			continue
		}
		if t.AuthzID != "" {
			if strings.Contains(t.AuthzID, "{") {
				continue
			}
			return resname.MustBuild(t.Name)
		}
		var vals []string
		segs := strings.Split(t.Pattern, "/")
		for i, s := range segs {
			if !strings.HasPrefix(s, "{") {
				continue
			}
			v := s[1 : len(s)-1]
			if i == len(segs)-1 {
				vals = append(vals, id)
			} else if c := containers[v]; c != "" {
				vals = append(vals, c)
			} else {
				return ""
			}
		}
		if name, err := resname.Build(t.Name, vals...); err == nil {
			return name
		}
	}
	return ""
}

func expired(t *time.Time, now time.Time) bool { return t != nil && !now.Before(*t) }

func earliest(a, b *time.Time) *time.Time {
	if a == nil {
		return b
	}
	if b == nil || a.Before(*b) {
		return a
	}
	return b
}

// BindingsOf lists the bindings held by principal directly and, for a user, through their groups.
func (s *Service) BindingsOf(ctx context.Context, principal string) ([]Binding, error) {
	user, err := fgaUser(principal)
	if err != nil {
		return nil, err
	}
	m := s.authz.Model()
	be := s.authz.Backend()
	users := []string{user}
	if strings.HasPrefix(user, "user:") && user != "user:*" {
		ms, err := be.Read(ctx, authz.Filter{User: user, Relation: "member", Object: "group:"})
		if err != nil {
			return nil, err
		}
		for _, t := range ms {
			if !expired(t.ValidUntil, s.now()) {
				users = append(users, t.Object+"#member")
			}
		}
	}
	out := []Binding{}
	for _, u := range users {
		for _, typ := range m.Types() {
			if len(m.Grantable(typ)) == 0 {
				continue
			}
			ts, err := be.Read(ctx, authz.Filter{User: u, Object: typ + ":"})
			if err != nil {
				return nil, err
			}
			for _, t := range ts {
				if authz.Structural(t.Relation) {
					continue
				}
				out = append(out, Binding{Resource: s.nameOf(ctx, t.Object), Role: t.Relation, Principal: principalOf(u), ValidUntil: t.ValidUntil})
			}
		}
	}
	return out, nil
}

func (s *Service) nameOf(ctx context.Context, object string) string {
	if name := objectName(object, nil); name != "" {
		return name
	}
	containers := map[string]string{}
	cur := object
	for range 5 {
		ts, err := s.authz.Backend().Read(ctx, authz.Filter{Object: cur, Relation: "parent"})
		if err != nil || len(ts) == 0 {
			break
		}
		typ, id := authz.SplitObject(ts[0].User)
		containers[typ] = id
		cur = ts[0].User
	}
	if name := objectName(object, containers); name != "" {
		return name
	}
	return object
}

// Preset is a named set of bindings applied together, such as the roles of an analyst or an intern's access.
// A binding with Param applies to each resource the caller lists under that name.
type Preset struct {
	ID          string          `json:"id"`
	DisplayName string          `json:"display_name"`
	Description string          `json:"description"`
	Bindings    []PresetBinding `json:"bindings"`
}

type PresetBinding struct {
	Role     string `json:"role"`
	Resource string `json:"resource,omitempty"`
	// Param names a list of resources of Type that the caller gives when applying the preset.
	Param string `json:"param,omitempty"`
	Type  string `json:"type,omitempty"`
}

var (
	platformName = resname.Platform
	mainName     = resname.MustBuild("catalogue", "main")
)

func appName(id string) string { return resname.MustBuild("app", id) }

func everyApp() PresetBinding { return PresetBinding{Role: "app_user", Resource: platformName} }

func apps(ids ...string) []PresetBinding {
	out := make([]PresetBinding, len(ids))
	for i, id := range ids {
		out[i] = PresetBinding{Role: "app_user", Resource: appName(id)}
	}
	return out
}

func listed(typ, param string) PresetBinding {
	return PresetBinding{Role: "viewer", Param: param, Type: typ}
}

var Presets = []Preset{
	{ID: "admin", DisplayName: "Administrator", Description: "Everything, everywhere.",
		Bindings: []PresetBinding{{Role: "admin", Resource: platformName}}},
	{ID: "operator", DisplayName: "Operator", Description: "Manages stations, sites, equipment, programs, rollouts and feeds; reads everything; every app.",
		Bindings: []PresetBinding{{Role: "operator", Resource: platformName}, {Role: "viewer", Resource: mainName}, everyApp()}},
	{ID: "viewer", DisplayName: "Viewer", Description: "Reads every station and the official catalogue; every app.",
		Bindings: []PresetBinding{{Role: "viewer", Resource: platformName}, {Role: "viewer", Resource: mainName}, everyApp()}},
	{ID: "analyst", DisplayName: "Analyst", Description: "Reads every station; picks in the official catalogue and creates catalogues; every app.",
		Bindings: []PresetBinding{{Role: "analyst", Resource: platformName}, {Role: "analyst", Resource: mainName}, everyApp()}},
	{ID: "volcano-analyst", DisplayName: "Volcano analyst", Description: "Analyst on the listed volcanoes only: reads their stations and saves forward-model runs there; reads the official catalogue; every app.",
		Bindings: []PresetBinding{{Role: "analyst", Param: "volcanoes", Type: "volcano"}, {Role: "viewer", Resource: mainName}, everyApp()}},
	{ID: "seismologist", DisplayName: "Seismologist", Description: "An analyst who also reviews, finalises and rejects official events.",
		Bindings: []PresetBinding{{Role: "analyst", Resource: platformName}, {Role: "reviewer", Resource: mainName}, everyApp()}},
	{ID: "staff", DisplayName: "Staff", Description: "Reads every station and the official catalogue; every app.",
		Bindings: []PresetBinding{{Role: "viewer", Resource: platformName}, {Role: "viewer", Resource: mainName}, everyApp()}},
	{ID: "guest", DisplayName: "Guest", Description: "A few public-facing apps; data of listed stations, or none.",
		Bindings: append(apps("cameras", "help", "overview"), listed("station", "stations"))},
	{ID: "external-researcher", DisplayName: "External researcher", Description: "Reads listed stations and the official catalogue; the picker and notebooks. Give them a catalogue of their own to pick in.",
		Bindings: append(apps("help", "notebooks", "picker"), PresetBinding{Role: "viewer", Resource: mainName}, listed("station", "stations"))},
	{ID: "intern", DisplayName: "Intern", Description: "Reads every station and the official catalogue; picker and network. Set the grant to end with the term.",
		Bindings: append(apps("help", "network", "picker"), PresetBinding{Role: "viewer", Resource: platformName}, PresetBinding{Role: "viewer", Resource: mainName})},
}

func presetByID(id string) (Preset, bool) {
	for _, p := range Presets {
		if p.ID == id {
			return p, true
		}
	}
	return Preset{}, false
}

// ExpandPreset returns the bindings preset gives principal, with resources[param] filling the listed ones.
func ExpandPreset(id, principal string, resources map[string][]string, until *time.Time) ([]Binding, error) {
	p, ok := presetByID(id)
	if !ok {
		return nil, ErrNotFound
	}
	var out []Binding
	for _, pb := range p.Bindings {
		if pb.Param == "" {
			out = append(out, Binding{Resource: pb.Resource, Role: pb.Role, Principal: principal, ValidUntil: until})
			continue
		}
		for _, r := range resources[pb.Param] {
			n, err := resname.Parse(r)
			if err != nil || n.Type.Authz != pb.Type {
				return nil, invalid(fmt.Sprintf("%s: %q is not the full name of a %s", pb.Param, r, pb.Type))
			}
			out = append(out, Binding{Resource: r, Role: pb.Role, Principal: principal, ValidUntil: until})
		}
	}
	for k := range resources {
		used := false
		for _, pb := range p.Bindings {
			used = used || pb.Param == k
		}
		if !used {
			return nil, invalid(fmt.Sprintf("preset %s takes no %q", id, k))
		}
	}
	return out, nil
}

// invalidOrDown keeps an unavailable authorization service as it is and turns any other check error into a 400.
func invalidOrDown(err error) error {
	if errors.Is(err, authz.ErrUnavailable) {
		return err
	}
	return invalid(err.Error())
}

func invalidOrForbidden(err error) error {
	if errors.Is(err, authz.ErrUnavailable) || errors.Is(err, ErrForbidden) {
		return err
	}
	return invalid(err.Error())
}
