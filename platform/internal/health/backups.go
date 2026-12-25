package health

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/lease"
)

const (
	// MaxAgeAnnotation on a backup CronJob is how old its last success may be.
	MaxAgeAnnotation = "openkaldera.org/max-age"
	defaultMaxAge    = 30 * time.Hour
	// Kubernetes records that a run ended before it records that the run succeeded.
	failedGrace     = 5 * time.Minute
	unreadableGrace = 30 * time.Minute
	backupsEvery    = time.Minute
)

// BackupJob is what a CronJob says about its runs.
type BackupJob struct {
	Name        string
	Suspended   bool
	Running     bool
	Created     time.Time
	LastStarted time.Time
	LastSuccess time.Time
	MaxAge      time.Duration
}

// Backups turns backup jobs that failed, or have not succeeded for too long, into incidents. A nil *Backups finds none.
type Backups struct {
	List func(context.Context) ([]BackupJob, error)

	readAt     time.Time
	triedAt    time.Time
	listErr    error
	jobs       []BackupJob
	failedFrom map[string]time.Time
}

// BackupsFromEnv watches the CronJobs that HEALTH_BACKUP_JOBS (a label selector) names; nil when it is unset.
func BackupsFromEnv() (*Backups, error) {
	selector := os.Getenv("HEALTH_BACKUP_JOBS")
	if selector == "" {
		return nil, nil
	}
	ns := os.Getenv("POD_NAMESPACE")
	if ns == "" {
		return nil, errors.New("HEALTH_BACKUP_JOBS needs POD_NAMESPACE")
	}
	k, err := lease.InCluster(ns, "")
	if err != nil {
		return nil, err
	}
	return &Backups{List: func(ctx context.Context) ([]BackupJob, error) { return listCronJobs(ctx, k, selector) }}, nil
}

func (b *Backups) Incidents(ctx context.Context, now time.Time) []Incident {
	if b == nil {
		return nil
	}
	if b.triedAt.IsZero() {
		b.readAt = now
	}
	if b.triedAt.IsZero() || now.Sub(b.triedAt) >= backupsEvery {
		b.triedAt = now
		jobs, err := b.List(ctx)
		b.listErr = err
		if err == nil {
			b.jobs, b.readAt = jobs, now
		}
	}
	if b.listErr != nil {
		if now.Sub(b.readAt) < unreadableGrace {
			return b.evaluate(b.readAt)
		}
		return []Incident{backupIncident("jobs", "the backup jobs cannot be read, so a failure would go unseen", b.listErr.Error())}
	}
	if len(b.jobs) == 0 {
		return []Incident{backupIncident("jobs", "there are no backup jobs, though backups are turned on")}
	}
	return b.evaluate(now)
}

func (b *Backups) evaluate(now time.Time) []Incident {
	failed := map[string]time.Time{}
	var out []Incident
	for _, j := range b.jobs {
		if !j.Running && j.LastStarted.After(j.LastSuccess) {
			since, ok := b.failedFrom[j.Name]
			if !ok {
				since = now
			}
			failed[j.Name] = since
		}
		since := j.LastSuccess
		last := "last success " + since.UTC().Format(time.RFC3339)
		if since.IsZero() {
			since, last = j.Created, "it has never succeeded"
		}
		max := j.MaxAge
		if max <= 0 {
			max = defaultMaxAge
		}
		from, isFailed := failed[j.Name]
		reason := ""
		switch {
		case now.Sub(since) > max:
			reason = "no successful run for too long"
		case isFailed && now.Sub(from) >= failedGrace:
			reason = "the last run failed"
		default:
			continue
		}
		evidence := []string{last + fmt.Sprintf("; limit %s", max)}
		if isFailed {
			evidence = append(evidence, "the run started "+j.LastStarted.UTC().Format(time.RFC3339)+" failed; its log says why")
		}
		if j.Suspended {
			evidence = append(evidence, "the job is suspended")
		}
		out = append(out, backupIncident(strings.TrimPrefix(j.Name, "backup-"), reason, evidence...))
	}
	b.failedFrom = failed
	sort.Slice(out, func(i, k int) bool { return out[i].Root.ID < out[k].Root.ID })
	return out
}

func backupIncident(id, reason string, evidence ...string) Incident {
	return Incident{Root: Resource{ID: id, Kind: "backup", Layer: LayerDataServices}, Reason: reason,
		Evidence: append([]string{}, evidence...), Impacted: []Resource{}}
}

func listCronJobs(ctx context.Context, k *lease.Kube, selector string) ([]BackupJob, error) {
	u := k.Base + "/apis/batch/v1/namespaces/" + url.PathEscape(k.Namespace) + "/cronjobs?labelSelector=" + url.QueryEscape(selector)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	tok, err := k.Token()
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Accept", "application/json")
	resp, err := k.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("list CronJobs: %s", resp.Status)
	}
	var list struct {
		Items []struct {
			Metadata struct {
				Name              string            `json:"name"`
				CreationTimestamp time.Time         `json:"creationTimestamp"`
				Annotations       map[string]string `json:"annotations"`
			} `json:"metadata"`
			Spec struct {
				Suspend bool `json:"suspend"`
			} `json:"spec"`
			Status struct {
				Active             []json.RawMessage `json:"active"`
				LastScheduleTime   time.Time         `json:"lastScheduleTime"`
				LastSuccessfulTime time.Time         `json:"lastSuccessfulTime"`
			} `json:"status"`
		} `json:"items"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&list); err != nil {
		return nil, fmt.Errorf("list CronJobs: %w", err)
	}
	out := make([]BackupJob, 0, len(list.Items))
	for _, i := range list.Items {
		j := BackupJob{Name: i.Metadata.Name, Created: i.Metadata.CreationTimestamp, Suspended: i.Spec.Suspend,
			Running: len(i.Status.Active) > 0, LastStarted: i.Status.LastScheduleTime, LastSuccess: i.Status.LastSuccessfulTime}
		if s := i.Metadata.Annotations[MaxAgeAnnotation]; s != "" {
			if j.MaxAge, err = time.ParseDuration(s); err != nil || j.MaxAge <= 0 {
				return nil, fmt.Errorf("%s: %s %q is not a positive duration", j.Name, MaxAgeAnnotation, s)
			}
		}
		out = append(out, j)
	}
	return out, nil
}
