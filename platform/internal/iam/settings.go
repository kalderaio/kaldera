package iam

// Platform settings: one versioned document for the whole installation, read by every signed-in user
// (a public subset before sign-in), changed only by an administrator, every change recorded in the audit trail.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/mail"
	"net/url"
	"reflect"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

// Settings is the platform settings document. Empty strings mean "the product default".
type Settings struct {
	Observatory Observatory `json:"observatory"`
	Defaults    Defaults    `json:"defaults"`
	Support     Support     `json:"support"`
	Notice      Notice      `json:"notice"`
	Security    Security    `json:"security"`
}

// Security is the sign-in policy. MFA "required" asks every person for a second factor; "optional" (or empty) asks
// only administrators and holders of high-impact permissions, and anyone who enrolled one.
type Security struct {
	MFA string `json:"mfa"`
}

// Observatory names the installation: in the top bar, the window title and the sign-in page.
type Observatory struct {
	Name      string `json:"name"`
	ShortName string `json:"short_name"`
}

// Defaults apply to users who have not chosen their own.
type Defaults struct {
	Language string `json:"language"` // en, id
	TimeZone string `json:"time_zone"`
	Theme    string `json:"theme"` // system, light, dark
}

// Support is whom to ask, shown in the help centre.
type Support struct {
	Name  string `json:"name"`
	Email string `json:"email"`
	Phone string `json:"phone"`
	URL   string `json:"url"`
}

// Notice is a message every signed-in user sees under the top bar (maintenance, a drill), until it is cleared.
type Notice struct {
	Text string `json:"text"`
	Tone string `json:"tone"` // info, warning
}

// PublicSettings is what the sign-in page may read: names and defaults, nothing about people or contacts.
type PublicSettings struct {
	Observatory Observatory `json:"observatory"`
	Defaults    Defaults    `json:"defaults"`
}

type SettingsVersion struct {
	Settings  Settings  `json:"settings"`
	Version   int       `json:"version"`
	UpdatedAt time.Time `json:"updated_at"`
	UpdatedBy string    `json:"updated_by"`
}

// ErrSettingsConflict means the document changed since the version the caller edited.
var ErrSettingsConflict = errors.New("the settings were changed by someone else")

var ErrInvalidSettings = errors.New("invalid settings")

func badSettings(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidSettings, fmt.Sprintf(format, a...))
}

// Normalize trims every field and checks it.
func (s *Settings) Normalize() error {
	trim := func(p *string) { *p = strings.TrimSpace(*p) }
	for _, p := range []*string{&s.Observatory.Name, &s.Observatory.ShortName, &s.Defaults.Language, &s.Defaults.TimeZone,
		&s.Defaults.Theme, &s.Support.Name, &s.Support.Email, &s.Support.Phone, &s.Support.URL, &s.Notice.Text, &s.Notice.Tone,
		&s.Security.MFA} {
		trim(p)
	}
	limit := func(field, v string, n int) error {
		if utf8.RuneCountInString(v) > n {
			return badSettings("%s is longer than %d characters", field, n)
		}
		return nil
	}
	for _, c := range []struct {
		field, v string
		n        int
	}{{"observatory.name", s.Observatory.Name, 80}, {"observatory.short_name", s.Observatory.ShortName, 24},
		{"support.name", s.Support.Name, 80}, {"support.phone", s.Support.Phone, 40}, {"support.url", s.Support.URL, 300},
		{"support.email", s.Support.Email, 200}, {"notice.text", s.Notice.Text, 300}} {
		if err := limit(c.field, c.v, c.n); err != nil {
			return err
		}
	}
	switch s.Defaults.Language {
	case "", "en", "id":
	default:
		return badSettings("defaults.language must be en or id")
	}
	switch s.Defaults.Theme {
	case "", "system", "light", "dark":
	default:
		return badSettings("defaults.theme must be system, light or dark")
	}
	if s.Defaults.TimeZone != "" {
		if _, err := time.LoadLocation(s.Defaults.TimeZone); err != nil || s.Defaults.TimeZone == "Local" {
			return badSettings("defaults.time_zone %q is not an IANA time zone", s.Defaults.TimeZone)
		}
	}
	if s.Support.Email != "" {
		if a, err := mail.ParseAddress(s.Support.Email); err != nil || a.Address != s.Support.Email {
			return badSettings("support.email is not an email address")
		}
	}
	if s.Support.URL != "" {
		u, err := url.Parse(s.Support.URL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
			return badSettings("support.url must be an http or https address")
		}
	}
	switch s.Security.MFA {
	case "", "optional", "required":
	default:
		return badSettings("security.mfa must be optional or required")
	}
	if s.Notice.Text == "" {
		s.Notice.Tone = ""
	} else if s.Notice.Tone == "" {
		s.Notice.Tone = "info"
	} else if s.Notice.Tone != "info" && s.Notice.Tone != "warning" {
		return badSettings("notice.tone must be info or warning")
	}
	return nil
}

// Public returns the subset readable before sign-in.
func (s Settings) Public() PublicSettings {
	return PublicSettings{Observatory: s.Observatory, Defaults: s.Defaults}
}

func (s *Service) GetSettings(ctx context.Context) (SettingsVersion, error) {
	var v SettingsVersion
	var doc []byte
	err := s.db.QueryRow(ctx, `SELECT document, version, updated_at, updated_by FROM platform_settings WHERE id = 1`).
		Scan(&doc, &v.Version, &v.UpdatedAt, &v.UpdatedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		return SettingsVersion{Version: 0}, nil
	}
	if err != nil {
		return v, err
	}
	if err := json.Unmarshal(doc, &v.Settings); err != nil {
		return v, fmt.Errorf("iam: settings document: %w", err)
	}
	return v, nil
}

// PutSettings replaces the document when version is the current one; the audit trail records which fields changed.
func (s *Service) PutSettings(ctx context.Context, actor string, version int, next Settings) (SettingsVersion, error) {
	if err := next.Normalize(); err != nil {
		return SettingsVersion{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return SettingsVersion{}, err
	}
	defer tx.Rollback(ctx)
	var doc []byte
	var cur int
	err = tx.QueryRow(ctx, `SELECT document, version FROM platform_settings WHERE id = 1 FOR UPDATE`).Scan(&doc, &cur)
	if errors.Is(err, pgx.ErrNoRows) {
		if _, err := tx.Exec(ctx, `INSERT INTO platform_settings (id) VALUES (1)`); err != nil {
			return SettingsVersion{}, err
		}
		doc, cur = []byte("{}"), 1
	} else if err != nil {
		return SettingsVersion{}, err
	}
	if version != cur {
		return SettingsVersion{}, ErrSettingsConflict
	}
	var before Settings
	_ = json.Unmarshal(doc, &before)
	changed := changedFields(before, next)
	if len(changed) == 0 {
		if err := tx.Rollback(ctx); err != nil {
			return SettingsVersion{}, err
		}
		return s.GetSettings(ctx)
	}
	b, _ := json.Marshal(next)
	if _, err := tx.Exec(ctx, `UPDATE platform_settings SET document = $1, version = version + 1, updated_at = now(), updated_by = $2
		WHERE id = 1`, b, actor); err != nil {
		return SettingsVersion{}, err
	}
	if err := s.audit(ctx, tx, actor, "settings.update", platformName, strings.Join(changed, ", ")); err != nil {
		return SettingsVersion{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return SettingsVersion{}, err
	}
	return s.GetSettings(ctx)
}

// changedFields lists the JSON paths whose value differs, e.g. "observatory.name".
func changedFields(a, b Settings) []string {
	var out []string
	var walk func(prefix string, x, y reflect.Value)
	walk = func(prefix string, x, y reflect.Value) {
		for i := 0; i < x.NumField(); i++ {
			f := x.Type().Field(i)
			name := strings.Split(f.Tag.Get("json"), ",")[0]
			path := name
			if prefix != "" {
				path = prefix + "." + name
			}
			if f.Type.Kind() == reflect.Struct {
				walk(path, x.Field(i), y.Field(i))
			} else if x.Field(i).Interface() != y.Field(i).Interface() {
				out = append(out, path)
			}
		}
	}
	walk("", reflect.ValueOf(a), reflect.ValueOf(b))
	sort.Strings(out)
	return out
}
