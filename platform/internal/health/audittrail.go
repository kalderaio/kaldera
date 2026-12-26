package health

import (
	"context"
	"fmt"
	"os"
	"strings"
	"time"
)

const auditTrailEvery = time.Minute

// AuditTrail turns IAM's finding that the audit trail was changed outside it into an incident. A nil *AuditTrail finds
// none. While IAM does not answer, its last answer stands.
type AuditTrail struct {
	Read func(context.Context) (AuditTrailCheck, error)

	triedAt time.Time
	last    AuditTrailCheck
}

type AuditTrailCheck struct {
	Status   string `json:"status"`
	Found    int    `json:"found"`
	Problems []struct {
		Kind string     `json:"kind"`
		Seq  int64      `json:"seq"`
		At   *time.Time `json:"at"`
	} `json:"problems"`
}

// AuditTrailFromEnv asks the IAM at HEALTH_IAM_URL; nil when it is unset.
func AuditTrailFromEnv(c *Collector) *AuditTrail {
	url := strings.TrimRight(os.Getenv("HEALTH_IAM_URL"), "/")
	if url == "" {
		return nil
	}
	return &AuditTrail{Read: func(ctx context.Context) (out AuditTrailCheck, err error) {
		err = c.get(ctx, url+"/v1/audit/integrity", true, &out)
		return out, err
	}}
}

func (a *AuditTrail) Incidents(ctx context.Context, now time.Time) []Incident {
	if a == nil {
		return nil
	}
	if a.triedAt.IsZero() || now.Sub(a.triedAt) >= auditTrailEvery {
		a.triedAt = now
		if r, err := a.Read(ctx); err == nil && r.Status != "pending" {
			a.last = r
		}
	}
	if a.last.Status != "broken" {
		return nil
	}
	evidence := []string{fmt.Sprintf("%d found by the last check", a.last.Found)}
	for _, p := range a.last.Problems[:min(3, len(a.last.Problems))] {
		what := map[string]string{"changed": "entry %d was changed", "removed": "entries after %d were removed", "added": "an entry was added", "end": "the newest entries, after %d, are gone"}[p.Kind]
		if strings.Contains(what, "%d") {
			what = fmt.Sprintf(what, p.Seq)
		}
		if p.At != nil {
			what += " (" + p.At.UTC().Format(time.RFC3339) + ")"
		}
		evidence = append(evidence, what)
	}
	return []Incident{{Root: Resource{ID: "audit-trail", Kind: "audit-trail", Layer: LayerDataServices}, Impacted: []Resource{},
		Reason: "entries were changed outside the platform, directly in the database", Evidence: evidence}}
}
