package access

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func testStore(t *testing.T, s Store) {
	ctx := context.Background()
	t0 := time.Date(2026, 11, 20, 8, 0, 0, 0, time.UTC)
	mk := func(id, subject, target string, issued time.Time, minutes int) Grant {
		return Grant{ID: id, Subject: subject, Target: target, Reason: "maintenance window", Fingerprint: "SHA256:x",
			Serial: "00000000000000" + id[len(id)-2:], KeyID: subject + " " + id, Principal: Principal,
			IssuedAt: issued, ExpiresAt: issued.Add(time.Duration(minutes) * time.Minute)}
	}
	gs := []Grant{
		mk("ag-01", "a@x", "platform-servers", t0, 60),
		mk("ag-02", "b@x", "platform-servers", t0.Add(2*time.Hour), 480),
		mk("ag-03", "a@x", "lab", t0.Add(3*time.Hour), 15),
	}
	for _, g := range gs {
		if err := s.Create(ctx, g); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Create(ctx, gs[0]); err == nil {
		t.Fatal("duplicate id accepted")
	}
	got, err := s.Get(ctx, "ag-02")
	if err != nil || got.Subject != "b@x" || !got.ExpiresAt.Equal(gs[1].ExpiresAt) || got.RevokedAt != nil {
		t.Fatalf("get: %+v %v", got, err)
	}
	if _, err := s.Get(ctx, "ag-99"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing: %v", err)
	}
	now := t0.Add(3*time.Hour + 5*time.Minute)
	ids := func(f Filter) string {
		l, err := s.List(ctx, f, now)
		if err != nil {
			t.Fatal(err)
		}
		out := ""
		for _, g := range l {
			out += g.ID[3:] + " "
		}
		return out
	}
	yes, no := true, false
	for name, c := range map[string]struct {
		f    Filter
		want string
	}{
		"all":      {Filter{}, "03 02 01 "},
		"active":   {Filter{Active: &yes}, "03 02 "},
		"inactive": {Filter{Active: &no}, "01 "},
		"subject":  {Filter{Subject: "a@x"}, "03 01 "},
		"target":   {Filter{Target: "lab"}, "03 "},
		"since":    {Filter{Since: t0.Add(90 * time.Minute)}, "03 02 "},
		"limit":    {Filter{Limit: 1}, "03 "},
	} {
		if got := ids(c.f); got != c.want {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
	at := now.Add(time.Minute)
	r, err := s.Revoke(ctx, "ag-02", "boss@x", at)
	if err != nil || r.RevokedAt == nil || !r.RevokedAt.Equal(at) || r.RevokedBy != "boss@x" {
		t.Fatalf("revoke: %+v %v", r, err)
	}
	r, err = s.Revoke(ctx, "ag-02", "other@x", at.Add(time.Hour))
	if err != nil || !r.RevokedAt.Equal(at) || r.RevokedBy != "boss@x" {
		t.Fatalf("second revoke changed the record: %+v %v", r, err)
	}
	if _, err := s.Revoke(ctx, "ag-99", "x", at); !errors.Is(err, ErrNotFound) {
		t.Fatalf("revoke missing: %v", err)
	}
	s.Revoke(ctx, "ag-01", "boss@x", at)
	rv, err := s.Revoked(ctx, now)
	if err != nil || len(rv) != 1 || rv[0].ID != "ag-02" {
		t.Fatalf("revoked: %+v %v", rv, err)
	}
	if got := ids(Filter{Active: &yes}); got != "03 " {
		t.Fatalf("active after revoke: %q", got)
	}
}

func TestFileStore(t *testing.T) {
	p := filepath.Join(t.TempDir(), "grants.json")
	testStore(t, &FileStore{Path: p})
	if fi, err := os.Stat(p); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v %v", fi.Mode(), err)
	}
	testSessionStore(t, &FileSessionStore{Path: filepath.Join(t.TempDir(), "sessions.json")})
}

func testSessionStore(t *testing.T, s SessionStore) {
	ctx := context.Background()
	t0 := time.Date(2026, 11, 20, 8, 0, 0, 0, time.UTC)
	mk := func(id, station string, created time.Time, minutes int) Session {
		return Session{ID: id, Station: station, GrantID: "ag-" + id, Subject: "a@x", Reason: "check the digitiser",
			Hostname: StationHostname(station), CreatedAt: created, Until: created.Add(time.Duration(minutes) * time.Minute)}
	}
	if err := s.CreateSession(ctx, mk("ss-01", "ST01", t0, 30), t0); err != nil {
		t.Fatal(err)
	}
	if err := s.CreateSession(ctx, mk("ss-02", "ST01", t0.Add(time.Minute), 30), t0.Add(time.Minute)); !errors.Is(err, ErrActiveSession) {
		t.Fatalf("second active session: %v", err)
	}
	if err := s.CreateSession(ctx, mk("ss-03", "ST02", t0.Add(2*time.Minute), 5), t0.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	at := t0.Add(10 * time.Minute)
	if err := s.CreateSession(ctx, mk("ss-04", "ST02", at, 60), at); err != nil {
		t.Fatalf("a session after the last one expired: %v", err)
	}
	got, err := s.AddJoinKey(ctx, "ss-01", "11", t0.Add(time.Minute))
	if err == nil {
		got, err = s.AddJoinKey(ctx, "ss-01", "12", t0.Add(2*time.Minute))
	}
	if err != nil || got.Joins != 2 || strings.Join(got.JoinKeyIDs, ",") != "11,12" || !got.LastJoinAt.Equal(t0.Add(2*time.Minute)) {
		t.Fatalf("joins: %+v %v", got, err)
	}
	if _, err := s.AddJoinKey(ctx, "ss-03", "13", at); !errors.Is(err, ErrSessionOver) {
		t.Fatalf("join after until: %v", err)
	}
	if _, err := s.GetSession(ctx, "ss-99"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing: %v", err)
	}
	yes, no := true, false
	ids := func(f SessionFilter) string {
		l, err := s.ListSessions(ctx, f, at)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, x := range l {
			out = append(out, x.ID)
		}
		return strings.Join(out, ",")
	}
	for f, want := range map[*SessionFilter]string{
		{}:                             "ss-04,ss-03,ss-01",
		{Station: "ST02"}:              "ss-04,ss-03",
		{Active: &yes}:                 "ss-04,ss-01",
		{Active: &no}:                  "ss-03",
		{Station: "ST01", Active: &no}: "",
		{Limit: 1}:                     "ss-04",
	} {
		if got := ids(*f); got != want {
			t.Errorf("%+v: %s, want %s", *f, got, want)
		}
	}
	un, err := s.Uncleaned(ctx, at)
	if err != nil || len(un) != 1 || un[0].ID != "ss-03" {
		t.Fatalf("uncleaned: %+v %v", un, err)
	}
	ended, err := s.EndSession(ctx, "ss-01", "b@x", at)
	if err != nil || ended.EndedAt == nil || !ended.EndedAt.Equal(at) || ended.EndedBy != "b@x" {
		t.Fatalf("end: %+v %v", ended, err)
	}
	again, _ := s.EndSession(ctx, "ss-01", "c@x", at.Add(time.Minute))
	if !again.EndedAt.Equal(at) || again.EndedBy != "b@x" {
		t.Fatalf("second end changed the record: %+v", again)
	}
	if _, err := s.AddJoinKey(ctx, "ss-01", "14", at); !errors.Is(err, ErrSessionOver) {
		t.Fatalf("join after the end: %v", err)
	}
	for _, id := range []string{"ss-01", "ss-03"} {
		if err := s.MarkCleaned(ctx, id, at); err != nil {
			t.Fatal(err)
		}
	}
	if un, _ := s.Uncleaned(ctx, at); len(un) != 0 {
		t.Fatalf("uncleaned after cleanup: %+v", un)
	}
	if got, _ := s.GetSession(ctx, "ss-01"); got.CleanedAt == nil || got.withState(at).State != SessionEnded ||
		got.Hostname != "station-st01" || !got.Until.Equal(t0.Add(30*time.Minute)) {
		t.Fatalf("stored: %+v", got)
	}
}

func TestPGStore(t *testing.T) {
	url := os.Getenv("TEST_POSTGRES_URL")
	if url == "" {
		t.Skip("TEST_POSTGRES_URL not set")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("accesstest_%d", rand.Uint32())
	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
	cfg, _ := pgxpool.ParseConfig(url)
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	s, err := OpenPGConfig(ctx, cfg, "auto")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	testStore(t, s)
	testSessionStore(t, s)
}

func TestMigrationsLint(t *testing.T) {
	if ms, err := Migrations(); err != nil || len(ms) == 0 {
		t.Fatal(ms, err)
	}
}
