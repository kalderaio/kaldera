package fleet

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/shared/release"
)

func storeContract(t *testing.T, s Store) {
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Microsecond)
	a := Release{Flavor: release.Standard, Version: "0.1.0", Platform: "linux-arm64", SHA256: "aa", Size: 1, Signature: "s", URL: DownloadPath(release.Standard, "0.1.0", "linux-arm64"), UploadedAt: now, UploadedBy: "op"}
	if _, added, err := s.AddRelease(ctx, a); !added || err != nil {
		t.Fatal(added, err)
	}
	b := a
	b.SHA256 = "bb"
	if got, added, err := s.AddRelease(ctx, b); added || err != nil || got.SHA256 != "aa" {
		t.Fatalf("a second build replaced the first: %+v %v %v", got, added, err)
	}
	c := a
	c.Version, c.UploadedAt, c.URL = "0.2.0", now.Add(time.Second), DownloadPath(release.Standard, "0.2.0", "linux-arm64")
	s.AddRelease(ctx, c)
	rs, err := s.Releases(ctx)
	if err != nil || len(rs) != 2 || rs[0].Version != "0.2.0" || rs[1].URL != a.URL {
		t.Fatalf("%+v %v", rs, err)
	}
	if err := s.DeleteRelease(ctx, release.Standard, "0.1.0", "linux-arm64"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Release(ctx, release.Standard, "0.1.0", "linux-arm64"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	if err := s.DeleteRelease(ctx, release.Standard, "0.1.0", "linux-arm64"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}

	pa := ProgramRelease{Program: "so2", Version: "1.0.0", Platform: "any", SHA256: "aa", Size: 1, Signature: "s",
		URL: ProgramDownloadPath("so2", "1.0.0", "any"), Command: []string{"python3", "-I", "main.py"}, UploadedAt: now, UploadedBy: "op"}
	if _, added, err := s.AddProgramRelease(ctx, pa); !added || err != nil {
		t.Fatal(added, err)
	}
	pb := pa
	pb.SHA256 = "bb"
	if got, added, err := s.AddProgramRelease(ctx, pb); added || err != nil || got.SHA256 != "aa" || len(got.Command) != 3 {
		t.Fatalf("a second bundle replaced the first: %+v %v %v", got, added, err)
	}
	pc := pa
	pc.Program, pc.URL = "co2", ProgramDownloadPath("co2", "1.0.0", "any")
	s.AddProgramRelease(ctx, pc)
	prs, err := s.ProgramReleases(ctx)
	if err != nil || len(prs) != 2 || prs[0].Program != "co2" || prs[1].URL != pa.URL || prs[1].Command[2] != "main.py" {
		t.Fatalf("%+v %v", prs, err)
	}
	if err := s.DeleteProgramRelease(ctx, "so2", "1.0.0", "any"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ProgramRelease(ctx, "so2", "1.0.0", "any"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	if err := s.DeleteProgramRelease(ctx, "so2", "1.0.0", "any"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}

	r1 := &Rollout{ID: "r1", Program: "so2", Version: "0.2.0", State: Running, CreatedAt: now, Track: Track{RingClock: now,
		Stations: map[string]*Progress{"ST01": {Entered: true, Given: true, OKSince: &now, From: pa.Wire()}}}}
	if err := s.PutRollout(ctx, r1); err != nil {
		t.Fatal(err)
	}
	r2 := &Rollout{ID: "r2", Version: "0.2.0", State: Paused, CreatedAt: now.Add(time.Minute)}
	if err := s.PutRollout(ctx, r2); !errors.Is(err, ErrConflict) {
		t.Fatalf("two active rollouts: %v", err)
	}
	r2.State = Halted
	if err := s.PutRollout(ctx, r2); err != nil {
		t.Fatal(err)
	}
	r1.State = Completed
	if err := s.PutRollout(ctx, r1); err != nil {
		t.Fatal(err)
	}
	all, err := s.Rollouts(ctx)
	if err != nil || len(all) != 2 || all[0].ID != "r2" {
		t.Fatalf("%+v %v", all, err)
	}
	got, err := s.Rollout(ctx, "r1")
	if err != nil || got.State != Completed || got.Program != "so2" || !got.Track.RingClock.Equal(now) || !got.Track.Stations["ST01"].OKSince.Equal(now) ||
		got.Track.Stations["ST01"].From.Version != "1.0.0" {
		t.Fatalf("%+v %v", got, err)
	}
	if _, err := s.Rollout(ctx, "nope"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	ran := false
	if err := s.Locked(ctx, func(context.Context) error { ran = true; return nil }); err != nil || !ran {
		t.Fatal(err)
	}
}

func TestFileStore(t *testing.T) {
	storeContract(t, &FileStore{Path: filepath.Join(t.TempDir(), "fleet.json")})
}

func TestPGStore(t *testing.T) {
	url := os.Getenv("TEST_POSTGRES_URL")
	if url == "" {
		t.Skip("TEST_POSTGRES_URL not set")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("fleettest_%d", rand.Uint32())
	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	admin.Exec(ctx, "CREATE SCHEMA "+schema)
	defer admin.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
	p, err := OpenPG(ctx, url+"&search_path="+schema, "auto")
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	storeContract(t, p)
}

func TestMigrationsLint(t *testing.T) {
	if _, err := Migrations(); err != nil {
		t.Fatal(err)
	}
}
