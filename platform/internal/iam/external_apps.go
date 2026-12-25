package iam

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// Manifest is an external app's manifest.json.
type Manifest struct {
	ManifestVersion int      `json:"manifestVersion"`
	ID              string   `json:"id"`
	Name            string   `json:"name"`
	Description     string   `json:"description,omitempty"`
	Version         string   `json:"version"`
	Publisher       string   `json:"publisher"`
	Category        string   `json:"category,omitempty"`
	Entry           string   `json:"entry"`
	Integrity       string   `json:"integrity"`
	Permissions     []string `json:"permissions"`
	Keywords        []string `json:"keywords,omitempty"`
}

// ExternalApp is a registration: the manifest as submitted and the permissions approved for its version.
type ExternalApp struct {
	ID           string
	Manifest     json.RawMessage
	Version      string
	Permissions  []string
	Enabled      bool
	RegisteredBy string
	RegisteredAt time.Time
	ApprovedBy   string
	ApprovedAt   time.Time
	UpdatedAt    time.Time
}

var (
	ErrAppExists   = errors.New("an app with this id is already registered")
	ErrAppDisabled = errors.New("the app is disabled")
	errSameVersion = errors.New("a changed manifest needs a new version")
)

const maxManifest = 64 << 10

var (
	appIDRe       = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,40}$`)
	integrityRe   = regexp.MustCompile(`^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$`)
	relativeRe    = regexp.MustCompile(`^[A-Za-z0-9_-][A-Za-z0-9._/-]*$`)
	integrityLens = map[string]int{"sha256": 32, "sha384": 48, "sha512": 64}
)

func firstParty(id string) bool {
	_, app := authz.Apps.Apps[id]
	_, svc := authz.Apps.Services[id]
	return app || svc
}

// ParseManifest reads and checks an external app's manifest: its shape, an id no first-party app has, an https
// entry (or a relative path, for an app bundled with the console), a subresource integrity hash, and permissions
// that exist and may be delegated.
func ParseManifest(raw []byte) (Manifest, error) {
	var m Manifest
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&m); err != nil {
		return m, invalid("manifest: " + err.Error())
	}
	bad := func(format string, a ...any) (Manifest, error) {
		return m, invalid("manifest: " + fmt.Sprintf(format, a...))
	}
	switch {
	case m.ManifestVersion != 1:
		return bad("manifestVersion must be 1")
	case !appIDRe.MatchString(m.ID):
		return bad("id must match %s", appIDRe)
	case firstParty(m.ID):
		return bad("id %q is a first-party app's", m.ID)
	case strings.TrimSpace(m.Name) == "" || len(m.Name) > 100:
		return bad("name is 1 to 100 characters")
	case len(m.Description) > 1000:
		return bad("description is at most 1000 characters")
	case strings.TrimSpace(m.Version) == "" || len(m.Version) > 40:
		return bad("version is 1 to 40 characters")
	case strings.TrimSpace(m.Publisher) == "" || len(m.Publisher) > 100:
		return bad("publisher is 1 to 100 characters")
	case len(m.Category) > 40 || len(m.Keywords) > 20:
		return bad("category is at most 40 characters, keywords at most 20")
	}
	if err := checkEntry(m.Entry); err != nil {
		return bad("%s", err)
	}
	if err := checkIntegrity(m.Integrity); err != nil {
		return bad("%s", err)
	}
	if m.Permissions == nil {
		return bad("permissions must be listed, even when empty")
	}
	if len(m.Permissions) > 200 {
		return bad("at most 200 permissions")
	}
	seen := map[string]bool{}
	for _, p := range m.Permissions {
		_, known := authz.Permissions[p]
		switch {
		case seen[p]:
			return bad("%s is declared twice", p)
		case !known:
			return bad("%s is not a permission", p)
		case !authz.Delegable(p):
			return bad("%s is reserved for first-party apps", p)
		}
		seen[p] = true
	}
	return m, nil
}

func checkEntry(entry string) error {
	if strings.Contains(entry, "://") {
		u, err := url.Parse(entry)
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || len(entry) > 2000 {
			return errors.New("entry must be an https URL or a relative path")
		}
		return nil
	}
	if !relativeRe.MatchString(entry) || len(entry) > 200 || slices.Contains(strings.Split(entry, "/"), "..") || strings.Contains(entry, "//") {
		return errors.New("entry must be an https URL or a relative path")
	}
	return nil
}

func checkIntegrity(v string) error {
	m := integrityRe.FindStringSubmatch(v)
	if m == nil {
		return errors.New("integrity must be sha256-, sha384- or sha512-<base64 digest>")
	}
	b, err := base64.StdEncoding.DecodeString(m[2])
	if err != nil || len(b) != integrityLens[m[1]] {
		return fmt.Errorf("integrity is not a %s digest", m[1])
	}
	return nil
}

func sameSet(a, b []string) bool {
	x, y := slices.Clone(a), slices.Clone(b)
	sort.Strings(x)
	sort.Strings(y)
	return slices.Equal(x, y)
}

// review checks the manifest and that approved is exactly what it declares.
func review(raw []byte, approved []string) (Manifest, error) {
	m, err := ParseManifest(raw)
	if err != nil {
		return m, err
	}
	if approved == nil || !sameSet(approved, m.Permissions) {
		return m, invalid("approved_permissions must be exactly the permissions the manifest declares")
	}
	return m, nil
}

func appObject(id string) string { return "app:" + id }

func compact(raw []byte) json.RawMessage {
	var b bytes.Buffer
	if json.Compact(&b, raw) != nil {
		return raw
	}
	return b.Bytes()
}

func permsDetail(m Manifest) string {
	ps := slices.Clone(m.Permissions)
	sort.Strings(ps)
	if len(ps) == 0 {
		return "version " + m.Version + ", no permissions"
	}
	return "version " + m.Version + ", permissions: " + strings.Join(ps, ", ")
}

// RegisterApp records an external app the actor reviewed, enabled, in the platform.
func (s *Service) RegisterApp(ctx context.Context, actor string, raw []byte, approved []string) (ExternalApp, error) {
	m, err := review(raw, approved)
	if err != nil {
		return ExternalApp{}, err
	}
	sort.Strings(m.Permissions)
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return ExternalApp{}, err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `INSERT INTO external_apps (id, manifest, version, permissions, registered_by, approved_by)
		VALUES ($1, $2, $3, $4, $5, $5) ON CONFLICT (id) DO NOTHING`, m.ID, string(compact(raw)), m.Version, m.Permissions, principalName(actor))
	if err != nil {
		return ExternalApp{}, err
	}
	if tag.RowsAffected() == 0 {
		return ExternalApp{}, ErrAppExists
	}
	if err := s.audit(ctx, tx, actor, "app.register", appName(m.ID), permsDetail(m)); err != nil {
		return ExternalApp{}, err
	}
	if err := s.authz.Write(ctx, []authz.Tuple{{User: authz.Platform, Relation: "parent", Object: appObject(m.ID)}}, nil); err != nil {
		return ExternalApp{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return ExternalApp{}, err
	}
	s.authz.ForgetExternalApps()
	return s.ExternalApp(ctx, m.ID)
}

// UpdateApp replaces a registration with a new version of its manifest, approved again.
func (s *Service) UpdateApp(ctx context.Context, actor, id string, raw []byte, approved []string) (ExternalApp, error) {
	m, err := review(raw, approved)
	if err != nil {
		return ExternalApp{}, err
	}
	if m.ID != id {
		return ExternalApp{}, invalid("the manifest's id is not " + id)
	}
	sort.Strings(m.Permissions)
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return ExternalApp{}, err
	}
	defer tx.Rollback(ctx)
	var version string
	var perms []string
	if err := tx.QueryRow(ctx, `SELECT version, permissions FROM external_apps WHERE id = $1 FOR UPDATE`, id).Scan(&version, &perms); isNoRows(err) {
		return ExternalApp{}, ErrNotFound
	} else if err != nil {
		return ExternalApp{}, err
	}
	if version == m.Version {
		return ExternalApp{}, errSameVersion
	}
	if _, err := tx.Exec(ctx, `UPDATE external_apps SET manifest = $2, version = $3, permissions = $4, approved_by = $5,
		approved_at = now(), updated_at = now() WHERE id = $1`, id, string(compact(raw)), m.Version, m.Permissions, principalName(actor)); err != nil {
		return ExternalApp{}, err
	}
	detail := "from version " + version + " to " + permsDetail(m)
	if !slices.Equal(perms, m.Permissions) {
		was := strings.Join(perms, ", ")
		if was == "" {
			was = "none"
		}
		detail += "; permissions were " + was
	}
	if err := s.audit(ctx, tx, actor, "app.update", appName(id), detail); err != nil {
		return ExternalApp{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return ExternalApp{}, err
	}
	s.authz.ForgetExternalApps()
	return s.ExternalApp(ctx, id)
}

// SetAppEnabled enables or disables an external app. A disabled app's tokens are no longer issued, and checks with
// those already issued fail in every service within authz.ExternalAppsTTL.
func (s *Service) SetAppEnabled(ctx context.Context, actor, id string, enabled bool) (ExternalApp, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return ExternalApp{}, err
	}
	defer tx.Rollback(ctx)
	var was bool
	if err := tx.QueryRow(ctx, `SELECT enabled FROM external_apps WHERE id = $1 FOR UPDATE`, id).Scan(&was); isNoRows(err) {
		return ExternalApp{}, ErrNotFound
	} else if err != nil {
		return ExternalApp{}, err
	}
	if was != enabled {
		if _, err := tx.Exec(ctx, `UPDATE external_apps SET enabled = $2, updated_at = now() WHERE id = $1`, id, enabled); err != nil {
			return ExternalApp{}, err
		}
		action := map[bool]string{true: "app.enable", false: "app.disable"}[enabled]
		if err := s.audit(ctx, tx, actor, action, appName(id), ""); err != nil {
			return ExternalApp{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return ExternalApp{}, err
		}
		s.authz.ForgetExternalApps()
	}
	return s.ExternalApp(ctx, id)
}

// RemoveApp deletes a registration and every relationship on the app, its app_user grants included.
func (s *Service) RemoveApp(ctx context.Context, actor, id string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var version string
	if err := tx.QueryRow(ctx, `DELETE FROM external_apps WHERE id = $1 RETURNING version`, id).Scan(&version); isNoRows(err) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	ts, err := s.authz.Backend().Read(ctx, authz.Filter{Object: appObject(id)})
	if err != nil {
		return err
	}
	if err := s.audit(ctx, tx, actor, "app.remove", appName(id), fmt.Sprintf("version %s, grants=%d", version, countRel(ts, "app_user")+countRel(ts, "owner"))); err != nil {
		return err
	}
	if err := s.deleteTuples(ctx, ts); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.authz.ForgetExternalApps()
	return nil
}

const externalAppColumns = `id, manifest, version, permissions, enabled, registered_by, registered_at, approved_by, approved_at, updated_at`

func (s *Service) queryExternalApps(ctx context.Context, where string, args ...any) ([]ExternalApp, error) {
	rows, err := s.db.Query(ctx, `SELECT `+externalAppColumns+` FROM external_apps `+where+` ORDER BY id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ExternalApp
	for rows.Next() {
		var a ExternalApp
		var manifest []byte
		if err := rows.Scan(&a.ID, &manifest, &a.Version, &a.Permissions, &a.Enabled, &a.RegisteredBy, &a.RegisteredAt,
			&a.ApprovedBy, &a.ApprovedAt, &a.UpdatedAt); err != nil {
			return nil, err
		}
		a.Manifest = manifest
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Service) ListExternalApps(ctx context.Context) ([]ExternalApp, error) {
	return s.queryExternalApps(ctx, "")
}

func (s *Service) ExternalApp(ctx context.Context, id string) (ExternalApp, error) {
	as, err := s.queryExternalApps(ctx, "WHERE id = $1", id)
	if err != nil {
		return ExternalApp{}, err
	}
	if len(as) == 0 {
		return ExternalApp{}, ErrNotFound
	}
	return as[0], nil
}

// ExternalApps lists the enabled external apps and their approved permissions: the authorizer's source in IAM
// itself.
func (s *Service) ExternalApps(ctx context.Context) (map[string][]string, error) {
	as, err := s.queryExternalApps(ctx, "WHERE enabled")
	if err != nil {
		return nil, err
	}
	out := make(map[string][]string, len(as))
	for _, a := range as {
		out[a.ID] = a.Permissions
	}
	return out, nil
}

// exchangeable returns what a token for the app may use: a compiled app's declarations, or an enabled external
// app's approved permissions, read from the database so that disabling takes effect at once.
func (s *Service) exchangeable(ctx context.Context, audience string) ([]string, error) {
	id := authz.AppID(audience)
	if perms, ok := s.authz.FirstPartyApp(id); ok {
		return perms, nil
	}
	a, err := s.ExternalApp(ctx, id)
	if errors.Is(err, ErrNotFound) {
		return nil, invalid("audience names no registered app")
	}
	if err != nil {
		return nil, err
	}
	if !a.Enabled {
		return nil, ErrAppDisabled
	}
	return a.Permissions, nil
}
