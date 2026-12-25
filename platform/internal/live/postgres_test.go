package live

import (
	"context"
	"fmt"
	"math/rand/v2"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestPGStore(t *testing.T) {
	url := os.Getenv("TEST_POSTGRES_URL")
	if url == "" {
		t.Skip("TEST_POSTGRES_URL not set")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("livetest_%d", rand.Uint32())
	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
	sep := "?"
	if strings.Contains(url, "?") {
		sep = "&"
	}
	s, err := OpenPG(ctx, url+sep+"search_path="+schema, "auto")
	if err != nil {
		t.Fatal(err)
	}
	f := Feed{ID: "crater", SiteID: "site-a", Label: "Crater", SourceURL: "rtsp://h/main", SubSourceURL: "rtsp://h/sub", Transport: "tcp",
		Warm: true, JitterMs: 700, HLS: true, StillSID: "FDSN:XX_ST01__I_M_G", UpdatedAt: time.Now().UTC().Truncate(time.Second), UpdatedBy: "u"}
	if err := s.Put(ctx, f); err != nil {
		t.Fatal(err)
	}
	got, err := s.Get(ctx, "crater")
	if err != nil || got.SubSourceURL != f.SubSourceURL || !got.Warm || got.JitterMs != 700 || !got.HLS || got.StillSID != f.StillSID {
		t.Fatalf("%+v %v", got, err)
	}
	if st, err := s.Settings(ctx); err != nil || st.WarmPerSite != DefaultSettings().WarmPerSite {
		t.Fatalf("default settings %+v %v", st, err)
	}
	want := Settings{WarmPerSite: 3, OfflineWarnMinutes: 15, PageSessions: 8, UpdatedBy: "u"}
	if err := s.PutSettings(ctx, want); err != nil {
		t.Fatal(err)
	}
	if st, _ := s.Settings(ctx); st.WarmPerSite != 3 || st.PageSessions != 8 {
		t.Fatalf("settings %+v", st)
	}
	now := time.Now().UTC()
	old := Session{FeedID: "crater", At: now.Add(-SessionKeep - time.Hour), Transport: "webrtc", Stream: "main"}
	if err := s.AddSession(ctx, old); err != nil {
		t.Fatal(err)
	}
	if err := s.AddSession(ctx, Session{FeedID: "crater", At: now, Transport: "hls", Stream: "sub", FirstFrameMs: intp(900), DurationMs: 5000}); err != nil {
		t.Fatal(err)
	}
	list, err := s.Sessions(ctx, now.Add(-30*24*time.Hour))
	if err != nil || len(list) != 1 || *list[0].FirstFrameMs != 900 {
		t.Fatalf("sessions %+v %v", list, err)
	}
}
