package health

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"sort"
	"sync"
	"time"
)

// Owner is who answers for a layer: the layer names a team.
type Owner struct {
	Team    string `json:"team"`
	Webhook string `json:"webhook,omitempty"` // POSTed a JSON Notification when an incident opens or resolves
}

// Tracked is an incident with its lifecycle.
type Tracked struct {
	Incident
	Key        string     `json:"key"`
	Owner      string     `json:"owner,omitempty"`
	OpenedAt   time.Time  `json:"opened_at"`
	LastSeen   time.Time  `json:"last_seen"`
	ResolvedAt *time.Time `json:"resolved_at,omitempty"`
}

// Notification is the webhook body.
type Notification struct {
	Event    string  `json:"event"` // opened, resolved
	Incident Tracked `json:"incident"`
	Text     string  `json:"text"` // one line, for chat tools that show only text
}

// Tracker turns successive reports into incidents with opening and resolution times, keeps a bounded history,
// and notifies the owning team.
type Tracker struct {
	HistoryMax int
	Post       func(ctx context.Context, url string, body []byte) error // nil uses HTTP POST

	mu      sync.Mutex
	owners  map[string]Owner // by layer
	open    map[string]*Tracked
	history []Tracked
}

// SetOwners replaces the owning teams, by layer.
func (t *Tracker) SetOwners(o map[string]Owner) {
	t.mu.Lock()
	t.owners = o
	t.mu.Unlock()
}

func (t *Tracker) owner(layer string) Owner {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.owners[layer]
}

// Update applies a report and returns the notifications it caused.
func (t *Tracker) Update(r Report) []Notification {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.open == nil {
		t.open = map[string]*Tracked{}
	}
	max := t.HistoryMax
	if max <= 0 {
		max = 500
	}
	var out []Notification
	seen := map[string]bool{}
	for _, in := range r.Incidents {
		key := in.Root.Kind + "/" + in.Root.ID
		seen[key] = true
		if cur, ok := t.open[key]; ok {
			cur.Incident = in
			cur.LastSeen = r.At
			continue
		}
		tr := &Tracked{Incident: in, Key: key, Owner: t.owners[in.Root.Layer].Team, OpenedAt: r.At, LastSeen: r.At}
		t.open[key] = tr
		out = append(out, Notification{Event: "opened", Incident: *tr,
			Text: "OPEN [" + in.Root.Layer + "] " + key + ": " + in.Reason})
	}
	for key, tr := range t.open {
		if seen[key] {
			continue
		}
		at := r.At
		tr.ResolvedAt = &at
		t.history = append(t.history, *tr)
		if len(t.history) > max {
			t.history = t.history[len(t.history)-max:]
		}
		delete(t.open, key)
		out = append(out, Notification{Event: "resolved", Incident: *tr,
			Text: "RESOLVED [" + tr.Root.Layer + "] " + key + " after " + at.Sub(tr.OpenedAt).Round(time.Second).String()})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Incident.Key < out[j].Incident.Key })
	return out
}

// Open returns the open incidents, lowest layer first.
func (t *Tracker) Open() []Tracked {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]Tracked, 0, len(t.open))
	for _, tr := range t.open {
		out = append(out, *tr)
	}
	sort.Slice(out, func(i, j int) bool {
		li, lj := layerOrder[out[i].Root.Layer], layerOrder[out[j].Root.Layer]
		if li != lj {
			return li < lj
		}
		return out[i].OpenedAt.Before(out[j].OpenedAt)
	})
	return out
}

// History returns resolved incidents, newest first.
func (t *Tracker) History() []Tracked {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]Tracked, len(t.history))
	for i, h := range t.history {
		out[len(t.history)-1-i] = h
	}
	return out
}

// Notify sends notifications to the owners' webhooks, with a few retries. It never blocks evaluation for long:
// callers run it in a goroutine.
func (t *Tracker) Notify(ctx context.Context, ns []Notification) {
	post := t.Post
	if post == nil {
		client := &http.Client{Timeout: 10 * time.Second}
		post = func(ctx context.Context, url string, body []byte) error {
			req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
			if err != nil {
				return err
			}
			req.Header.Set("Content-Type", "application/json")
			resp, err := client.Do(req)
			if err != nil {
				return err
			}
			resp.Body.Close()
			if resp.StatusCode/100 != 2 {
				return &httpError{resp.StatusCode}
			}
			return nil
		}
	}
	for _, n := range ns {
		owner := t.owner(n.Incident.Root.Layer)
		slog.Info("health: "+n.Text, "team", owner.Team)
		if owner.Webhook == "" {
			continue
		}
		body, _ := json.Marshal(n)
		for attempt := 0; attempt < 3; attempt++ {
			if err := post(ctx, owner.Webhook, body); err == nil {
				break
			} else if attempt == 2 {
				slog.Error("health: notification failed", "team", owner.Team, "incident", n.Incident.Key, "err", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Duration(attempt+1) * time.Second):
			}
		}
	}
}

type httpError struct{ code int }

func (e *httpError) Error() string { return http.StatusText(e.code) }
