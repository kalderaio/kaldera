package health

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"
)

func TestTrackerLifecycle(t *testing.T) {
	var mu sync.Mutex
	var posted []Notification
	tr := &Tracker{
		Post: func(_ context.Context, url string, body []byte) error {
			var n Notification
			json.Unmarshal(body, &n)
			mu.Lock()
			posted = append(posted, n)
			mu.Unlock()
			return nil
		},
	}
	tr.SetOwners(map[string]Owner{LayerDataServices: {Team: "platform", Webhook: "http://hook"}})
	in := Incident{Root: Resource{ID: "wavearchive", Kind: "service", Layer: LayerDataServices}, Reason: "down"}
	t1 := now
	ns := tr.Update(Report{At: t1, Incidents: []Incident{in}})
	if len(ns) != 1 || ns[0].Event != "opened" || ns[0].Incident.Owner != "platform" {
		t.Fatalf("open: %+v", ns)
	}
	if ns := tr.Update(Report{At: t1.Add(15 * time.Second), Incidents: []Incident{in}}); len(ns) != 0 {
		t.Fatalf("a continuing incident must not notify again: %+v", ns)
	}
	if o := tr.Open(); len(o) != 1 || !o[0].OpenedAt.Equal(t1) || !o[0].LastSeen.Equal(t1.Add(15*time.Second)) {
		t.Fatalf("open %+v", o)
	}
	ns = tr.Update(Report{At: t1.Add(time.Minute)})
	if len(ns) != 1 || ns[0].Event != "resolved" || ns[0].Text != "RESOLVED [data-services] service/wavearchive after 1m0s" {
		t.Fatalf("resolve: %+v", ns)
	}
	if h := tr.History(); len(h) != 1 || h[0].ResolvedAt == nil || len(tr.Open()) != 0 {
		t.Fatalf("history %+v", h)
	}
	tr.Notify(context.Background(), ns)
	if len(posted) != 1 || posted[0].Event != "resolved" {
		t.Fatalf("posted %+v", posted)
	}
}
