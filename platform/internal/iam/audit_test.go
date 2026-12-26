package iam

import (
	"context"
	"fmt"
	"slices"
	"strings"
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

func TestOtherServicesAddToTheTrail(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	writer, _, err := e.svc.IssueServiceToken(ctx, "user:admin@x.test", "service", "audit-writer", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	other, _, err := e.svc.IssueServiceToken(ctx, "user:admin@x.test", "service", "detector", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now().Add(-time.Minute).UTC()
	entry := func(id, service string) map[string]any {
		return map[string]any{"id": strings.Repeat(id, 32), "at": at, "service": service, "actor": "user:ana@x.test", "via": "service:assistant",
			"action": "catalogue.archive", "target": strings.Repeat("é", 600), "detail": "a=1"}
	}
	send := func(token string, entries ...map[string]any) int {
		code, _ := e.do("POST", "/v1/audit/entries", token, map[string]any{"entries": entries})
		return code
	}
	for name, token := range map[string]string{"another service": other, "an administrator": e.admin} {
		if code := send(token, entry("a", "events")); code != 403 {
			t.Errorf("%s added an entry: %d", name, code)
		}
	}
	future := entry("c", "events")
	future["at"] = time.Now().Add(time.Hour)
	device := entry("d", "ingest")
	device["actor"] = "device:ST01"
	text := entry("d", "gas")
	text["action"] = "Archived the catalogue"
	for name, bad := range map[string]map[string]any{"iam's own": entry("b", "iam"), "the future": future, "a device": device, "free text": text, "no id": {"service": "events"}} {
		if code := send(writer, entry("e", "events"), bad); code != 400 {
			t.Errorf("%s: %d", name, code)
		}
	}
	for range 2 {
		if code := send(writer, entry("a", "events"), entry("f", "gas")); code != 204 {
			t.Fatalf("%d", code)
		}
	}
	p, err := e.svc.AuditPaged(ctx, AuditQuery{Limit: 10, Service: "events"})
	if err != nil {
		t.Fatal(err)
	}
	if p.Total != 1 || len(p.Events) != 1 {
		t.Fatalf("an entry sent twice is kept once, a refused batch not at all: %+v", p)
	}
	ev := p.Events[0]
	if ev.Service != "events" || ev.Action != "catalogue.archive" || len([]rune(ev.Target)) != 500 || !ev.At.Equal(at.Truncate(time.Microsecond)) || !strings.HasSuffix(ev.Via, "/assistant") {
		t.Errorf("%+v", ev)
	}
	if !slices.Equal(p.Services, []string{"events", "gas", "iam"}) || !slices.Equal(p.Actions, []string{"catalogue.archive"}) {
		t.Errorf("facets %v %v", p.Services, p.Actions)
	}
	all, err := e.svc.AuditPaged(ctx, AuditQuery{Limit: 100})
	if err != nil || !slices.Contains(all.Actions, "token.issue") || !slices.Contains(all.Actions, "catalogue.archive") {
		t.Errorf("%v %v", all.Actions, err)
	}
	for _, sql := range []string{"DELETE FROM audit_events", "UPDATE audit_events SET actor = 'x'"} {
		if _, err := e.svc.db.Exec(ctx, sql); err == nil || !strings.Contains(err.Error(), "append-only") {
			t.Errorf("%s: %v", sql, err)
		}
	}
}
