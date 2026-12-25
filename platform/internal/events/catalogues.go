package events

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// Main is the default catalogue: the official record, created by the platform.
const Main = "main"

// Catalogue is a container of events.
type Catalogue struct {
	Name        string            `json:"name"`
	ID          string            `json:"id"`
	DisplayName string            `json:"display_name"`
	Kind        string            `json:"kind"`
	Volcanoes   []string          `json:"volcanoes"`
	Description string            `json:"description"`
	Visibility  string            `json:"visibility"`
	Settings    CatalogueSettings `json:"settings"`
	ArchivedAt  *time.Time        `json:"archived_at"`
	CreatedAt   time.Time         `json:"created_at"`
	CreatedBy   string            `json:"created_by"`
	Members     []Member          `json:"members"`
}

// CatalogueSettings turn the automatic applications on for a catalogue other than main. An external catalogue
// names instead the agency it mirrors and how its events are matched with another catalogue's.
type CatalogueSettings struct {
	Automatic []string        `json:"automatic"`
	Source    *ExternalSource `json:"source,omitempty"`
	Match     *MatchTolerance `json:"match,omitempty"`
}

// Member is a role in a catalogue granted to a user (by sign-in id) or to an IAM group's members.
type Member struct {
	Kind      string     `json:"kind"`
	ID        string     `json:"id"`
	Role      string     `json:"role"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
}

// CatalogueInput is what a client sends to create or change a catalogue. Owner, on create only, names the user who
// owns it instead of the creator.
type CatalogueInput struct {
	ID          string             `json:"id"`
	DisplayName string             `json:"display_name"`
	Kind        string             `json:"kind"`
	Volcanoes   []string           `json:"volcanoes"`
	Description string             `json:"description"`
	Owner       string             `json:"owner"`
	Visibility  string             `json:"visibility"`
	Settings    *CatalogueSettings `json:"settings"`
	Members     []Member           `json:"members"`
}

// DerivedFrom names the event, and its version, an event was copied or proposed from.
type DerivedFrom struct {
	Catalogue string `json:"catalogue"`
	Event     string `json:"event"`
	Version   int    `json:"version"`
}

var (
	ErrCatalogueNotFound = errors.New("catalogue not found")
	ErrCatalogueExists   = errors.New("a catalogue with this id exists")
)

var (
	catalogueIDRe  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)
	memberIDRe     = regexp.MustCompile(`^[^\s:#*/?]{1,128}$`)
	catalogueKinds = map[string]bool{"official": true, "research": true, "training": true, "external": true}
	visibilities   = map[string]bool{"members": true, "platform": true}
	automaticTasks = []string{"measure", "locate", "classify"}
	roles          = map[string]bool{"viewer": true, "analyst": true, "reviewer": true, "owner": true}
)

// tasks lists the automatic tasks that run in the catalogue: every one in main.
func (c Catalogue) tasks() []string {
	if c.ID == Main {
		return automaticTasks
	}
	return c.Settings.Automatic
}

// hasVolcano reports whether the catalogue covers the volcano (an empty list covers every one).
func (c Catalogue) hasVolcano(v string) bool {
	return len(c.Volcanoes) == 0 || slices.Contains(c.Volcanoes, v)
}

// structural lists the relationships the catalogue's own fields decide: its place in the platform, platform
// visibility, the automatic tasks it turns on, and, in main, analysts editing each other's events.
func (c Catalogue) structural() []authz.Tuple {
	obj := catalogueObject(c.ID)
	ts := []authz.Tuple{{User: authz.Platform, Relation: "parent", Object: obj}}
	if c.Visibility == "platform" && c.ID != Main {
		ts = append(ts, authz.Tuple{User: "user:*", Relation: "viewer", Object: obj})
	}
	for _, task := range c.tasks() {
		ts = append(ts, authz.Tuple{User: authz.Platform, Relation: task + "_enabled", Object: obj})
	}
	if c.ID == Main {
		ts = append(ts, authz.Tuple{User: "user:*", Relation: "shared_editing", Object: obj},
			authz.Tuple{User: "service:*", Relation: "shared_editing", Object: obj})
	}
	return ts
}

// isStructural reports whether the events service owns the relationship on a catalogue.
func isStructural(t authz.Tuple) bool {
	switch t.Relation {
	case "parent", "shared_editing", "measure_enabled", "locate_enabled", "classify_enabled":
		return true
	case "viewer":
		return t.User == "user:*"
	}
	return false
}

func (m Member) principal() string {
	if m.Kind == "group" {
		return "group:" + m.ID + "#member"
	}
	return "user:" + m.ID
}

func (m Member) tuple(catalogue string) authz.Tuple {
	return authz.Tuple{User: m.principal(), Relation: m.Role, Object: catalogueObject(catalogue), ValidUntil: m.ExpiresAt}
}

func memberOf(t authz.Tuple) (Member, bool) {
	if !roles[t.Relation] {
		return Member{}, false
	}
	m := Member{Role: t.Relation, ExpiresAt: t.ValidUntil}
	if id, ok := strings.CutPrefix(t.User, "user:"); ok && id != "*" {
		m.Kind, m.ID = "user", id
		return m, true
	}
	if g, ok := strings.CutPrefix(t.User, "group:"); ok {
		if id, ok := strings.CutSuffix(g, "#member"); ok {
			m.Kind, m.ID = "group", id
			return m, true
		}
	}
	return Member{}, false
}

func checkMembers(ms []Member, now time.Time) ([]Member, error) {
	if len(ms) > 500 {
		return nil, invalid("at most 500 members")
	}
	seen := map[[2]string]bool{}
	out := make([]Member, 0, len(ms))
	for i, m := range ms {
		if m.Kind != "user" && m.Kind != "group" {
			return nil, invalid("member %d: kind must be user or group", i)
		}
		if !memberIDRe.MatchString(m.ID) {
			return nil, invalid("member %d: id must be 1 to 128 characters, without spaces, :, #, *, / or ?", i)
		}
		if !roles[m.Role] {
			return nil, invalid("member %d: role must be viewer, analyst, reviewer or owner", i)
		}
		if m.ExpiresAt != nil && !m.ExpiresAt.After(now) {
			return nil, invalid("member %d: expires_at must be in the future", i)
		}
		if seen[[2]string{m.Kind, m.ID}] {
			return nil, invalid("member %d: %s %s appears twice", i, m.Kind, m.ID)
		}
		seen[[2]string{m.Kind, m.ID}] = true
		out = append(out, m)
	}
	return out, nil
}

// check validates an input against the configured volcanoes, filling defaults.
func (in *CatalogueInput) check(volcanoes map[string]Volcano) error {
	if in.DisplayName == "" || len(in.DisplayName) > 200 || len(in.Description) > 4000 {
		return invalid("a display_name (up to 200 characters) is required; description up to 4000")
	}
	if in.Owner != "" && !memberIDRe.MatchString(in.Owner) {
		return invalid("owner must be a user's sign-in id")
	}
	if !catalogueKinds[in.Kind] {
		return invalid("kind must be official, research, training or external")
	}
	if in.Visibility == "" {
		in.Visibility = "members"
	}
	if !visibilities[in.Visibility] {
		return invalid("visibility must be members or platform")
	}
	if in.Volcanoes == nil {
		in.Volcanoes = []string{}
	}
	for _, v := range in.Volcanoes {
		if _, ok := volcanoes[v]; !ok {
			return invalid("unknown volcano %q", v)
		}
	}
	if in.Settings == nil {
		in.Settings = &CatalogueSettings{}
	}
	if in.Settings.Automatic == nil {
		in.Settings.Automatic = []string{}
	}
	for _, a := range in.Settings.Automatic {
		if !slices.Contains(automaticTasks, a) {
			return invalid("settings.automatic may hold measure, locate and classify")
		}
	}
	if err := in.Settings.checkExternal(in.Kind == "external"); err != nil {
		return err
	}
	if in.Members != nil {
		ms, err := checkMembers(in.Members, time.Now())
		if err != nil {
			return err
		}
		in.Members = ms
	}
	return nil
}

const catalogueCols = `id, name, kind, volcanoes, description, visibility, settings, archived_at, created_at, created_by`

func scanCatalogue(r pgx.Row) (Catalogue, error) {
	var c Catalogue
	err := r.Scan(&c.ID, &c.DisplayName, &c.Kind, &c.Volcanoes, &c.Description, &c.Visibility, &c.Settings,
		&c.ArchivedAt, &c.CreatedAt, &c.CreatedBy)
	if c.Settings.Automatic == nil {
		c.Settings.Automatic = []string{}
	}
	c.Members = []Member{}
	if err == nil {
		c.Name = catalogueName(c.ID)
	}
	return c, err
}

func getCatalogue(ctx context.Context, q querier, id string, lock bool) (Catalogue, error) {
	sql := `SELECT ` + catalogueCols + ` FROM catalogues WHERE id = $1`
	if lock {
		sql += ` FOR UPDATE`
	}
	c, err := scanCatalogue(q.QueryRow(ctx, sql, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return c, ErrCatalogueNotFound
	}
	return c, err
}

// Catalogue returns one catalogue, without its members.
func (s *Store) Catalogue(ctx context.Context, id string) (Catalogue, error) {
	if !catalogueIDRe.MatchString(id) {
		return Catalogue{}, ErrCatalogueNotFound
	}
	return getCatalogue(ctx, s.db, id, false)
}

// Catalogues returns every catalogue, main first, then by display name.
func (s *Store) Catalogues(ctx context.Context, archived bool) ([]Catalogue, error) {
	sql := `SELECT ` + catalogueCols + ` FROM catalogues`
	if !archived {
		sql += ` WHERE archived_at IS NULL`
	}
	rows, err := s.db.Query(ctx, sql+` ORDER BY id <> 'main', name, id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Catalogue, error) { return scanCatalogue(r) })
}

// Members returns the roles granted on a catalogue to users and groups, from the authorization service.
func (s *Store) Members(ctx context.Context, id string) ([]Member, error) {
	ts, err := s.Authz.Backend().Read(ctx, authz.Filter{Object: catalogueObject(id)})
	if err != nil {
		return nil, err
	}
	out := []Member{}
	for _, t := range ts {
		if m, ok := memberOf(t); ok {
			out = append(out, m)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		if a.ID != b.ID {
			return a.ID < b.ID
		}
		return a.Role < b.Role
	})
	return out, nil
}

// writeMembers makes the users' and groups' roles on the catalogue exactly ms; other grants (to applications)
// stay. A catalogue other than main, which the platform owns, keeps an owner.
func (s *Store) writeMembers(ctx context.Context, id string, ms []Member) error {
	if id != Main && !slices.ContainsFunc(ms, func(m Member) bool { return m.Role == "owner" }) {
		return invalid("a catalogue keeps at least one member with the owner role")
	}
	cur, err := s.Members(ctx, id)
	if err != nil {
		return err
	}
	key := func(m Member) [3]string { return [3]string{m.Kind, m.ID, m.Role} }
	have := map[[3]string]Member{}
	for _, m := range cur {
		have[key(m)] = m
	}
	var writes, deletes []authz.Tuple
	want := map[[3]string]bool{}
	for _, m := range ms {
		want[key(m)] = true
		if h, ok := have[key(m)]; !ok || !sameTime(h.ExpiresAt, m.ExpiresAt) {
			writes = append(writes, m.tuple(id))
		}
	}
	for k, m := range have {
		if !want[k] {
			deletes = append(deletes, m.tuple(id))
		}
	}
	return s.relate(ctx, writes, deletes)
}

func sameTime(a, b *time.Time) bool {
	return a == nil && b == nil || a != nil && b != nil && a.Equal(*b)
}

func newCatalogueID() string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return "c-" + hex.EncodeToString(b)
}

// CreateCatalogue stores a new catalogue owned by owner (a principal), with its relationships.
func (s *Store) CreateCatalogue(ctx context.Context, in CatalogueInput, actor, owner string) (Catalogue, error) {
	if in.ID == "" {
		in.ID = newCatalogueID()
	}
	if !catalogueIDRe.MatchString(in.ID) {
		return Catalogue{}, invalid("id must be lower-case letters, digits and dashes, up to 63")
	}
	var out Catalogue
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO catalogues (id, name, kind, volcanoes, description, visibility, settings, created_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, in.ID, in.DisplayName, in.Kind, in.Volcanoes, in.Description,
			in.Visibility, in.Settings, actor)
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23505" {
			return ErrCatalogueExists
		}
		if err != nil {
			return err
		}
		if out, err = getCatalogue(ctx, tx, in.ID, false); err != nil {
			return err
		}
		creator := authz.Tuple{User: owner, Relation: "owner", Object: catalogueObject(in.ID)}
		ts := append(out.structural(), creator)
		for _, m := range in.Members {
			// The members may name the creator as an owner too; OpenFGA refuses a tuple twice in one write.
			if t := m.tuple(in.ID); t.User != creator.User || t.Relation != creator.Relation {
				ts = append(ts, t)
			}
		}
		return s.relate(ctx, ts, nil)
	})
	return out, err
}

// UpdateCatalogue replaces a catalogue's fields, and its members when the input carries them. Main keeps its name,
// kind, visibility and volcanoes.
func (s *Store) UpdateCatalogue(ctx context.Context, id string, in CatalogueInput) (Catalogue, error) {
	var out Catalogue
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := getCatalogue(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if in.ID != "" && in.ID != cur.ID {
			return invalid("a catalogue's id cannot change")
		}
		if in.Owner != "" {
			return invalid("owners are members with the owner role")
		}
		if cur.ID == Main {
			if in.DisplayName != cur.DisplayName || in.Kind != cur.Kind || in.Visibility != cur.Visibility {
				return invalid("the main catalogue's display name, kind and visibility cannot change")
			}
			in.Volcanoes = cur.Volcanoes
		} else if in.Kind == "official" {
			return invalid("only the main catalogue is official")
		} else if (in.Kind == "external") != (cur.Kind == "external") {
			return invalid("a catalogue cannot become external, or stop being external")
		}
		if _, err := tx.Exec(ctx, `UPDATE catalogues SET name = $2, kind = $3, volcanoes = $4, description = $5,
			visibility = $6, settings = $7 WHERE id = $1`, id, in.DisplayName, in.Kind, in.Volcanoes, in.Description,
			in.Visibility, in.Settings); err != nil {
			return err
		}
		if out, err = getCatalogue(ctx, tx, id, false); err != nil {
			return err
		}
		if err := s.relate(ctx, out.structural(), minus(cur.structural(), out.structural())); err != nil {
			return err
		}
		if in.Members != nil {
			return s.writeMembers(ctx, id, in.Members)
		}
		return nil
	})
	return out, err
}

func minus(a, b []authz.Tuple) []authz.Tuple {
	var out []authz.Tuple
	for _, t := range a {
		if !slices.Contains(b, t) {
			out = append(out, t)
		}
	}
	return out
}

// SetMembers replaces a catalogue's members.
func (s *Store) SetMembers(ctx context.Context, id string, ms []Member) (Catalogue, error) {
	c, err := s.Catalogue(ctx, id)
	if err != nil {
		return c, err
	}
	return c, s.writeMembers(ctx, id, ms)
}

// ArchiveCatalogue archives (or, with archive false, restores) a catalogue other than main.
func (s *Store) ArchiveCatalogue(ctx context.Context, id string, archive bool) (Catalogue, error) {
	var out Catalogue
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := getCatalogue(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if cur.ID == Main {
			return invalid("the main catalogue cannot be archived")
		}
		if archive == (cur.ArchivedAt != nil) {
			return invalid("the catalogue is already %s", map[bool]string{true: "archived", false: "active"}[archive])
		}
		sql := `UPDATE catalogues SET archived_at = now() WHERE id = $1`
		if !archive {
			sql = `UPDATE catalogues SET archived_at = NULL WHERE id = $1`
		}
		if _, err := tx.Exec(ctx, sql, id); err != nil {
			return err
		}
		out, err = getCatalogue(ctx, tx, id, false)
		return err
	})
	return out, err
}
