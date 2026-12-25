package iam

import (
	"context"
	"fmt"
	"testing"
	"time"
)

func TestAuditPagedFiltersAndCounts(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	for i := 0; i < 7; i++ {
		action := "user.create"
		if i%2 == 1 {
			action = "token.issue"
		}
		if _, err := e.svc.db.Exec(ctx, `INSERT INTO audit_events (actor, action, target, detail) VALUES ($1, $2, $3, '')`, "ops@x.test", action, fmt.Sprintf("t%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	all, err := e.svc.AuditPaged(ctx, AuditQuery{Limit: 1000})
	if err != nil {
		t.Fatal(err)
	}
	p, err := e.svc.AuditPaged(ctx, AuditQuery{Limit: 2, Offset: 1, Actor: "ops@x.test", Action: "token.issue"})
	if err != nil {
		t.Fatal(err)
	}
	if p.Total != 3 || len(p.Events) != 2 || p.Events[0].Target != "t3" || p.Events[1].Target != "t1" {
		t.Fatalf("page: total %d, %+v", p.Total, p.Events)
	}
	if len(p.Actors) == 0 || len(p.Actions) < 2 {
		t.Errorf("facets %v %v", p.Actors, p.Actions)
	}
	future := time.Now().Add(time.Hour)
	if p, _ := e.svc.AuditPaged(ctx, AuditQuery{Limit: 10, Since: &future}); p.Total != 0 || len(p.Events) != 0 {
		t.Errorf("since the future: %+v", p)
	}
	if all.Total < 7 {
		t.Errorf("total %d", all.Total)
	}
}
