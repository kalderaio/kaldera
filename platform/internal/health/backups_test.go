package health

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/lease"
)

func TestBackupIncidents(t *testing.T) {
	t0 := time.Date(2026, 12, 5, 6, 0, 0, 0, time.UTC)
	ago := func(h float64) time.Time { return t0.Add(-time.Duration(h * float64(time.Hour))) }
	b := &Backups{List: func(context.Context) ([]BackupJob, error) {
		return []BackupJob{
			{Name: "backup-good", Created: ago(900), LastStarted: ago(2), LastSuccess: ago(1)},
			{Name: "backup-failed", Created: ago(900), LastStarted: ago(2), LastSuccess: ago(25)},
			{Name: "backup-running", Created: ago(900), LastStarted: ago(2), LastSuccess: ago(25), Running: true},
			{Name: "backup-suspended", Created: ago(900), LastStarted: ago(50), LastSuccess: ago(49), Suspended: true},
			{Name: "backup-new", Created: ago(1)},
			{Name: "backup-never", Created: ago(40)},
			{Name: "backup-weekly", Created: ago(900), LastStarted: ago(150), LastSuccess: ago(149), MaxAge: 192 * time.Hour},
		}, nil
	}}
	find := func(now time.Time) map[string]Incident {
		got := map[string]Incident{}
		for _, in := range b.Incidents(context.Background(), now) {
			if in.Root.Kind != "backup" || in.Root.Layer != LayerDataServices {
				t.Fatalf("root %+v", in.Root)
			}
			got[in.Root.ID] = in
		}
		return got
	}
	if got := find(t0); len(got) != 2 || got["failed"].Reason != "" {
		t.Fatalf("a run that has just ended counts as failed: %+v", got)
	}
	got := find(t0.Add(failedGrace))
	if len(got) != 3 {
		t.Fatalf("got %+v", got)
	}
	for id, want := range map[string]string{"failed": "the last run failed", "suspended": "the job is suspended", "never": "never succeeded"} {
		if in := got[id]; !strings.Contains(in.Reason+"|"+strings.Join(in.Evidence, "|"), want) {
			t.Errorf("%s: %+v", id, in)
		}
	}
}

func TestBackupsThatCannotBeRead(t *testing.T) {
	var jobs []BackupJob
	var err error
	b := &Backups{List: func(context.Context) ([]BackupJob, error) { return jobs, err }}
	now := time.Date(2026, 12, 5, 6, 0, 0, 0, time.UTC)
	if got := b.Incidents(context.Background(), now); len(got) != 1 || !strings.Contains(got[0].Reason, "no backup jobs") {
		t.Fatalf("no jobs: %+v", got)
	}
	jobs = []BackupJob{{Name: "backup-a", Created: now, LastSuccess: now}}
	now = now.Add(time.Minute)
	if got := b.Incidents(context.Background(), now); len(got) != 0 {
		t.Fatalf("good: %+v", got)
	}
	err = errors.New("403 Forbidden")
	if got := b.Incidents(context.Background(), now.Add(20*time.Minute)); len(got) != 0 {
		t.Fatalf("a short outage: %+v", got)
	}
	if got := b.Incidents(context.Background(), now.Add(31*time.Minute)); len(got) != 1 || !strings.Contains(got[0].Evidence[0], "403") {
		t.Fatalf("a long outage: %+v", got)
	}
	if got := (*Backups)(nil).Incidents(context.Background(), now); got != nil {
		t.Fatalf("nil: %+v", got)
	}
}

func TestListCronJobs(t *testing.T) {
	body := `{"items":[
		{"metadata":{"name":"backup-a","creationTimestamp":"2026-12-01T00:00:00Z","annotations":{"openkaldera.org/max-age":"3h"}},"spec":{"suspend":false},
		 "status":{"active":[{"name":"backup-a-1"}],"lastScheduleTime":"2026-12-05T05:00:00Z","lastSuccessfulTime":"2026-12-05T04:01:00Z"}},
		{"metadata":{"name":"backup-b","creationTimestamp":"2026-12-01T00:00:00Z"},"spec":{"suspend":true},"status":{}}]}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/apis/batch/v1/namespaces/ns/cronjobs" || r.URL.Query().Get("labelSelector") != "app=backup" || r.Header.Get("Authorization") != "Bearer t" {
			http.Error(w, "unexpected "+r.URL.String(), http.StatusForbidden)
			return
		}
		_, _ = w.Write([]byte(body))
	}))
	defer srv.Close()
	k := &lease.Kube{Base: srv.URL, Namespace: "ns", HTTP: srv.Client(), Token: func() (string, error) { return "t", nil }}
	got, err := listCronJobs(context.Background(), k, "app=backup")
	if err != nil || len(got) != 2 {
		t.Fatalf("%+v %v", got, err)
	}
	if a := got[0]; !a.Running || a.MaxAge != 3*time.Hour || a.LastSuccess.Hour() != 4 {
		t.Errorf("a: %+v", a)
	}
	if b := got[1]; !b.Suspended || b.Running || !b.LastSuccess.IsZero() || b.Created.IsZero() {
		t.Errorf("b: %+v", b)
	}
	if _, err := listCronJobs(context.Background(), k, "other"); err == nil || !strings.Contains(err.Error(), "403") {
		t.Errorf("refused: %v", err)
	}
	body = strings.Replace(body, `"3h"`, `"soon"`, 1)
	if _, err := listCronJobs(context.Background(), k, "app=backup"); err == nil {
		t.Error("a bad max-age was accepted")
	}
}
