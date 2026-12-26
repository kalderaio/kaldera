package events

// Live changes: every replica LISTENs and forwards changes to its open Server-Sent Event streams.

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
)

// Hub fans catalogue changes out to the open SSE streams of this replica. Changes from every replica arrive
// through the store's LISTEN, so a client sees all of them wherever it is connected.
type Hub struct {
	store   *Store
	mu      sync.Mutex
	subs    map[chan []byte]*subscriber
	wake    chan struct{}
	changed chan struct{}
}

// subscriber is one open stream: its volcano ("" for all), its catalogue ("*" for every one it may read) and its
// token, whose access to each change's resource is checked and remembered for a minute.
type subscriber struct {
	volcano, catalogue string
	token              auth.Token
	seen               map[[2]string]verdict
}

type verdict struct {
	ok bool
	at time.Time
}

// recheck is how long a subscriber's access to a resource is trusted before it is checked again.
const recheck = time.Minute

func (h *Hub) allowed(ctx context.Context, s *subscriber, perm, resource string) bool {
	k := [2]string{perm, resource}
	if v, ok := s.seen[k]; ok && time.Since(v.at) < recheck {
		return v.ok
	}
	ok, err := h.store.Authz.CheckToken(ctx, s.token, perm, resource)
	if err != nil {
		slog.Warn("events: stream check failed; withholding the change", "principal", s.token.Principal, "err", err)
		return false
	}
	if len(s.seen) > 1000 {
		clear(s.seen)
	}
	s.seen[k] = verdict{ok, time.Now()}
	return ok
}

// change is one change to deliver: to subscribers of its volcano and catalogue holding perm on resource.
type change struct {
	volcano, catalogue string
	perm, resource     string
	msg                []byte
}

func (h *Hub) wants(ctx context.Context, s *subscriber, c change) bool {
	return (s.volcano == "" || s.volcano == c.volcano) && (s.catalogue == "*" || s.catalogue == c.catalogue) &&
		h.allowed(ctx, s, c.perm, c.resource)
}

// NewHub creates a hub; Run must be started.
func NewHub(s *Store) *Hub {
	return &Hub{store: s, subs: map[chan []byte]*subscriber{}, wake: make(chan struct{}, 1), changed: make(chan struct{}, 1)}
}

// Wake nudges the outbox publisher after a local change.
func (h *Hub) Wake() {
	select {
	case h.wake <- struct{}{}:
	default:
	}
}

// WakeChan is the outbox publisher's wake-up signal.
func (h *Hub) WakeChan() <-chan struct{} { return h.wake }

// Changed signals any catalogue change on any replica, for the alert evaluator.
func (h *Hub) Changed() <-chan struct{} { return h.changed }

// Run delivers changes until ctx ends.
func (h *Hub) Run(ctx context.Context) {
	h.store.Listen(ctx, func(id, action string) {
		c, ok := h.change(ctx, id, action)
		if !ok {
			return
		}
		h.mu.Lock()
		subs := make(map[chan []byte]*subscriber, len(h.subs))
		for ch, sub := range h.subs {
			subs[ch] = sub
		}
		h.mu.Unlock()
		for ch, sub := range subs {
			if !h.wants(ctx, sub, c) {
				continue
			}
			h.mu.Lock()
			if _, open := h.subs[ch]; open {
				select {
				case ch <- c.msg:
				default: // a client this far behind is dropped; it reconnects and reloads
					close(ch)
					delete(h.subs, ch)
				}
			}
			h.mu.Unlock()
		}
	})
}

// change reads what changed. Alerts, assessments, levels and eruptions are main's.
func (h *Hub) change(ctx context.Context, id, action string) (change, bool) {
	c := change{catalogue: Main, resource: mainName}
	var data []byte
	if sid, ok := strings.CutPrefix(id, "assessment:"); ok {
		a, err := h.store.Assessment(ctx, sid, false)
		if err != nil {
			slog.Warn("events: reading a changed assessment", "id", sid, "err", err)
			return c, false
		}
		c.volcano, c.perm, action = a.Volcano, permAssessmentsRead, "assessment"
		data, _ = json.Marshal(a)
	} else if lid, ok := strings.CutPrefix(id, "level:"); ok {
		l, err := h.store.levelByID(ctx, lid)
		if err != nil {
			slog.Warn("events: reading a level change", "id", lid, "err", err)
			return c, false
		}
		c.volcano, c.perm, action = l.Volcano, permAssessmentsRead, "level"
		data, _ = json.Marshal(l)
	} else if eid, ok := strings.CutPrefix(id, "eruption:"); ok {
		e, err := getEruption(ctx, h.store.db, eid, false)
		if err != nil {
			slog.Warn("events: reading a changed eruption", "id", eid, "err", err)
			return c, false
		}
		c.volcano, c.perm, action = e.Volcano, permEruptionsRead, "eruption"
		data, _ = json.Marshal(e)
	} else if nid, ok := strings.CutPrefix(id, "eruption-note:"); ok {
		n, err := h.store.noteByID(ctx, nid)
		if err != nil {
			slog.Warn("events: reading an eruption note", "id", nid, "err", err)
			return c, false
		}
		c.volcano, c.perm, action = n.Volcano, permEruptionsRead, "eruption-note"
		data, _ = json.Marshal(n)
	} else if aid, ok := strings.CutPrefix(id, "alert:"); ok {
		a, err := getAlert(ctx, h.store.db, aid)
		if err != nil {
			slog.Warn("events: reading a changed alert", "id", aid, "err", err)
			return c, false
		}
		c.volcano, c.perm, action = a.Volcano, permAlertsRead, "alert"
		data, _ = json.Marshal(a)
	} else {
		e, err := h.store.Get(ctx, id)
		if err != nil {
			slog.Warn("events: reading a changed event", "id", id, "err", err)
			return c, false
		}
		c.volcano, c.catalogue, c.perm, c.resource = e.Volcano, e.Catalogue, permCatalogueGet, catalogueName(e.Catalogue)
		data, _ = json.Marshal(e)
		select { // a catalogue change may move an alert rule's value
		case h.changed <- struct{}{}:
		default:
		}
	}
	c.msg = []byte("event: " + action + "\ndata: " + string(data) + "\n\n")
	return c, true
}

func (h *Hub) subscribe(sub *subscriber) chan []byte {
	ch := make(chan []byte, 256)
	h.mu.Lock()
	h.subs[ch] = sub
	h.mu.Unlock()
	return ch
}

func (h *Hub) unsubscribe(ch chan []byte) {
	h.mu.Lock()
	if _, ok := h.subs[ch]; ok {
		delete(h.subs, ch)
		close(ch)
	}
	h.mu.Unlock()
}

// stream serves GET /v1/events/stream?volcano=&catalogue= as Server-Sent Events, for one catalogue (default main) or,
// with catalogue=*, every catalogue the caller may read:
//
//	event: create|update|delete|restore|measure|locate|classify   data: the event after the change
//	event: alert                                                  data: the alert after a transition
//	event: assessment                                             data: the assessment after a transition, without its snapshot
//	event: level                                                  data: a change of the alert level
//	event: eruption                                               data: the eruption after a change
//	event: eruption-note                                          data: a note added
//	: ping                                                        every 15 s
func (a *API) stream(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	catalogue := r.URL.Query().Get("catalogue")
	if catalogue != "*" {
		c, _, err := a.permit(r.Context(), t, catalogue, permCatalogueGet)
		if err != nil {
			fail(w, err)
			return
		}
		catalogue = c.ID
	}
	volcano := r.URL.Query().Get("volcano")
	if volcano != "" {
		if _, err := a.volcano(volcano); err != nil {
			fail(w, err)
			return
		}
	}
	// The server's middleware wraps the writer; the controller finds the flusher underneath.
	rc := http.NewResponseController(w)
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(": connected\n\n"))
	if err := rc.Flush(); err != nil {
		return
	}
	ch := a.Hub.subscribe(&subscriber{volcano: volcano, catalogue: catalogue, token: t, seen: map[[2]string]verdict{}})
	defer a.Hub.unsubscribe(ch)
	ping := time.NewTicker(15 * time.Second)
	defer ping.Stop()
	again := time.NewTicker(recheck)
	defer again.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-again.C:
			if catalogue != "*" {
				if ok, _ := a.Store.Authz.CheckToken(r.Context(), t, permCatalogueGet, catalogueName(catalogue)); !ok {
					return
				}
			}
		case msg, open := <-ch:
			if !open {
				return
			}
			_ = rc.SetWriteDeadline(time.Now().Add(30 * time.Second))
			if _, err := w.Write(msg); err != nil || rc.Flush() != nil {
				return
			}
		case <-ping.C:
			if a.Auth.Revoked(t) {
				return
			}
			_ = rc.SetWriteDeadline(time.Now().Add(30 * time.Second))
			if _, err := w.Write([]byte(": ping\n\n")); err != nil || rc.Flush() != nil {
				return
			}
		}
	}
}
