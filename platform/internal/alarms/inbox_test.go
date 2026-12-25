package alarms

import (
	"fmt"
	"net/url"
	"testing"
	"time"
)

func (fx *fixture) signal(key, sev, state string) string {
	fx.t.Helper()
	out := fx.must(200, "POST", "/v1/signals", feederTok, map[string]any{"source": "health", "key": key, "state": state, "severity": sev, "title": "station " + key + ": offline"})
	return out["alarm"].(map[string]any)["id"].(string)
}

func titles(out map[string]any) []string {
	var r []string
	for _, it := range objs(out["items"]) {
		r = append(r, it["title"].(string))
	}
	return r
}

func TestInboxKeepsWhatEnded(t *testing.T) {
	fx := newFixture(t)
	id := fx.signal("ST01", "medium", "raise")
	fx.advance(time.Hour)
	fx.signal("ST01", "medium", "clear") // over before anyone looked
	fx.advance(time.Hour)

	out := fx.must(200, "GET", "/v1/inbox", viewerTok, nil)
	items := objs(out["items"])
	if len(items) != 1 || items[0]["id"] != id || items[0]["state"] != "cleared" || items[0]["closed_at"] == nil || items[0]["read"] != false || out["unread"] != 1.0 {
		t.Fatalf("inbox = %v", out)
	}
	if k := fmt.Sprint(items[0]["keys"]); k != "[alarm:"+id+" incident:ST01]" {
		t.Fatalf("keys = %s", k)
	}
	// Read by the bell's key, for this person only.
	if n := fx.must(200, "POST", "/v1/inbox/read", viewerTok, map[string]any{"ids": []string{"incident:ST01", "incident:nothing"}})["unread"]; n != 0.0 {
		t.Fatalf("unread = %v", n)
	}
	if n := fx.must(200, "GET", "/v1/inbox", analystTok, nil)["unread"]; n != 1.0 {
		t.Fatalf("another person's unread = %v", n)
	}
	// Marked unread again, it stays so through "unread only", until everything is marked read.
	fx.must(200, "POST", "/v1/inbox/read", viewerTok, map[string]any{"ids": []string{id}, "read": false})
	if got := titles(fx.must(200, "GET", "/v1/inbox?unread=true", viewerTok, nil)); len(got) != 1 {
		t.Fatalf("unread only = %v", got)
	}
	if n := fx.must(200, "POST", "/v1/inbox/read", viewerTok, map[string]any{"all": true})["unread"]; n != 0.0 {
		t.Fatalf("after all: %v", n)
	}
	fx.must(200, "POST", "/v1/inbox/read", viewerTok, map[string]any{"ids": []string{id}, "read": false})
	if n := fx.must(200, "GET", "/v1/inbox", viewerTok, nil)["unread"]; n != 1.0 {
		t.Fatalf("an old item marked unread: %v", n)
	}
}

func TestInboxMessagesAreOnesOwn(t *testing.T) {
	fx := newFixture(t)
	msg := map[string]any{"id": "m-0000-0001", "type": "error", "title": "Save failed", "app": "picker", "href": "/picker"}
	fx.must(201, "POST", "/v1/inbox/messages", viewerTok, msg)
	fx.must(201, "POST", "/v1/inbox/messages", viewerTok, msg) // sent twice, kept once
	fx.must(409, "POST", "/v1/inbox/messages", analystTok, msg)
	if got := titles(fx.must(200, "GET", "/v1/inbox", viewerTok, nil)); len(got) != 1 {
		t.Fatalf("own = %v", got)
	}
	if got := titles(fx.must(200, "GET", "/v1/inbox", analystTok, nil)); len(got) != 0 {
		t.Fatalf("another person sees %v", got)
	}
	fx.must(200, "POST", "/v1/inbox/read", analystTok, map[string]any{"ids": []string{"m-0000-0001"}})
	if n := fx.must(200, "GET", "/v1/inbox", viewerTok, nil)["unread"]; n != 1.0 {
		t.Fatalf("another person read it: %v", n)
	}
	for _, href := range []string{"//evil.example", `/\evil.example`, "https://evil.example", "javascript:x"} {
		fx.refused(400, "console path", "POST", "/v1/inbox/messages", viewerTok, map[string]any{"id": "m-0000-0002", "type": "info", "title": "x", "href": href})
	}
	fx.refused(403, "only a person", "GET", "/v1/inbox", feederTok, nil)
	fx.must(401, "GET", "/v1/inbox", "", nil)
}

func TestInboxPagesAndFilters(t *testing.T) {
	fx := newFixture(t)
	var want []string
	for i := range 230 { // more than one batch
		id := fmt.Sprintf("ST%03d", i)
		fx.signal(id, "low", "raise")
		want = append([]string{"station " + id + ": offline"}, want...)
		fx.advance(time.Second)
		if i%100 == 0 {
			fx.must(201, "POST", "/v1/inbox/messages", viewerTok, map[string]any{"id": fmt.Sprintf("m-0000-%04d", i), "type": "info", "title": fmt.Sprintf("message %d", i)})
			want = append([]string{fmt.Sprintf("message %d", i)}, want...)
			fx.advance(time.Second)
		}
	}
	var got []string
	before := ""
	for range 10 {
		out := fx.must(200, "GET", "/v1/inbox?limit=100&before="+url.QueryEscape(before), viewerTok, nil)
		got = append(got, titles(out)...)
		if before = out["next"].(string); before == "" {
			break
		}
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("pages gave %d items, want %d in order", len(got), len(want))
	}
	if n := fx.must(200, "GET", "/v1/inbox", viewerTok, nil)["unread"]; n != 100.0 {
		t.Fatalf("the count stops at 100, got %v", n)
	}
	if got := titles(fx.must(200, "GET", "/v1/inbox?q=st007", viewerTok, nil)); len(got) != 1 {
		t.Fatalf("search = %v", got)
	}
	if got := titles(fx.must(200, "GET", "/v1/inbox?kind=message", viewerTok, nil)); len(got) != 3 {
		t.Fatalf("messages = %v", got)
	}
	fx.advance(91 * 24 * time.Hour)
	if got := titles(fx.must(200, "GET", "/v1/inbox", viewerTok, nil)); len(got) != 0 {
		t.Fatalf("past the retention: %v", got)
	}
}
