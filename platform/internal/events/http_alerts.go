package events

// The activity alert API.

import (
	"net/http"
	"strconv"
	"time"
)

func (a *API) alertRules(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permAlertsRead, mainName); !ok {
		return
	}
	v, err := a.volcano(r.URL.Query().Get("volcano"))
	if err != nil {
		fail(w, err)
		return
	}
	rs, err := a.Store.RuleStatuses(r.Context(), v, time.Now().UTC())
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rules": rs})
}

func (a *API) alerts(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permAlertsRead, mainName); !ok {
		return
	}
	q := r.URL.Query()
	v, err := a.volcano(q.Get("volcano"))
	if err != nil {
		fail(w, err)
		return
	}
	state := q.Get("state")
	switch state {
	case "", "all":
		state = ""
	case "firing", "resolved":
	default:
		fail(w, invalid("state must be firing, resolved or all"))
		return
	}
	limit := 100
	if s := q.Get("limit"); s != "" {
		if limit, err = strconv.Atoi(s); err != nil || limit < 1 || limit > 1000 {
			fail(w, invalid("limit must be 1 to 1000"))
			return
		}
	}
	as, err := a.Store.Alerts(r.Context(), v.ID, state, limit)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"alerts": as})
}

func (a *API) acknowledge(w http.ResponseWriter, r *http.Request) {
	t, ok := a.require(w, r, permAlertsAcknowledge, mainName)
	if !ok {
		return
	}
	al, err := a.Store.Acknowledge(r.Context(), r.PathValue("id"), t.Subject)
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	writeJSON(w, http.StatusOK, al)
}
