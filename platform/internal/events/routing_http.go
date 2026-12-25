package events

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
)

// The routing API.

func (a *API) deliveries(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permAlertsRead, mainName); !ok {
		return
	}
	ds, err := a.Store.Deliveries(r.Context(), r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deliveries": ds})
}

func (a *API) routing(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permAlertsRead, mainName); !ok {
		return
	}
	writeJSON(w, http.StatusOK, a.cfg().Routing.View())
}

// routingTest sends a test message over one channel now, and reports the result.
func (a *API) routingTest(w http.ResponseWriter, r *http.Request) {
	t, ok := a.require(w, r, permRoutingTest, resname.Platform)
	if !ok {
		return
	}
	var body struct {
		Channel string `json:"channel"`
	}
	if err := decode(r, &body); err != nil {
		fail(w, err)
		return
	}
	ch, found := a.cfg().Routing.Channels[body.Channel]
	if !found {
		fail(w, invalid("unknown channel %q", body.Channel))
		return
	}
	w2 := words[a.cfg().Routing.Language]
	text := fmt.Sprintf(w2["test"], body.Channel) + " (" + t.Subject + ")"
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if err := ch.Send(ctx, Notification{Subject: "kaldera test", Text: text, Transition: "test", At: time.Now().UTC()}); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
