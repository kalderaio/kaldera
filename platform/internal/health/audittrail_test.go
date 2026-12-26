package health

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestAuditTrailIncident(t *testing.T) {
	answer, failure := `{"status":"pending","problems":[]}`, error(nil)
	a := &AuditTrail{Read: func(context.Context) (out AuditTrailCheck, err error) {
		return out, errors.Join(json.Unmarshal([]byte(answer), &out), failure)
	}}
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	step := func() []Incident { now = now.Add(auditTrailEvery); return a.Incidents(context.Background(), now) }
	if got := step(); len(got) != 0 {
		t.Fatalf("pending: %+v", got)
	}
	answer = `{"status":"broken","found":4,"problems":[{"kind":"changed","seq":12,"at":"2026-11-30T01:00:00Z"},{"kind":"added"}]}`
	got := step()
	if len(got) != 1 || got[0].Root.Kind != "audit-trail" || !strings.Contains(strings.Join(got[0].Evidence, "; "), "entry 12 was changed (2026-11-30T01:00:00Z); an entry was added") {
		t.Fatalf("%+v", got)
	}
	if failure = errors.New("iam is away"); len(step()) != 1 {
		t.Error("the incident closed because IAM did not answer")
	}
	answer, failure = `{"status":"intact","problems":[]}`, nil
	if got := step(); len(got) != 0 {
		t.Errorf("%+v", got)
	}
	if (*AuditTrail)(nil).Incidents(context.Background(), now) != nil {
		t.Error("nil finds something")
	}
}
