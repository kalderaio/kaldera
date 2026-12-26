package recordings

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

type API struct {
	Store    Store
	Device   Device
	Defaults Defaults
	Auth     *auth.Store
	Authz    *authz.Authorizer
	Now      func() time.Time
}

const (
	permRead    = "live.recordings.read"
	permRequest = "live.recordings.request"
	permManage  = "live.recordings.manage"
)

func (a *API) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/recordings/retention", a.guard(permRead, a.getRetention))
	mux.HandleFunc("PUT /v1/recordings/retention/{sid}", a.guard(permManage, a.putOverride))
	mux.HandleFunc("DELETE /v1/recordings/retention/{sid}", a.guard(permManage, a.deleteOverride))
	mux.HandleFunc("GET /v1/recordings/buffers", a.guard(permRead, a.buffers))
	mux.HandleFunc("GET /v1/recordings/clips", a.guard(permRead, a.listClips))
	mux.HandleFunc("POST /v1/recordings/clips", a.guard(permRequest, a.requestClip))
	mux.HandleFunc("PUT /v1/recordings/clips/{id}/keep", a.guard(permManage, a.keepClip))
	mux.HandleFunc("DELETE /v1/recordings/clips/{id}", a.guard(permRequest, a.cancelClip))
	mux.HandleFunc("GET /v1/recordings/rules", a.guard(permRead, a.getRules))
	mux.HandleFunc("PUT /v1/recordings/rules", a.guard(permManage, a.putRules))
	mux.HandleFunc("GET /v1/recordings/deletions", a.guard(permRead, a.listDeletions))
	mux.HandleFunc("POST /v1/recordings/deletions/{id}/cancel", a.guard(permManage, a.cancelDeletion))
}

func (a *API) now() time.Time {
	if a.Now != nil {
		return a.Now().UTC()
	}
	return time.Now().UTC()
}

func (a *API) guard(perm string, fn func(http.ResponseWriter, *http.Request, caller)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		t, ok := a.Authz.Require(w, r, a.Auth, perm, resname.Platform)
		if !ok {
			return
		}
		fn(w, r, caller{t, actor(t)})
	}
}

type caller struct {
	tok auth.Token
	by  string
}

func actor(t auth.Token) string {
	if e, ok := strings.CutPrefix(t.Principal, "user:"); ok {
		return e
	}
	return t.Principal
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, err error) {
	if errors.Is(err, ErrNotFound) {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	slog.Error("recordings: storage", "err", err)
	http.Error(w, "recordings storage unavailable", http.StatusServiceUnavailable)
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(v); err != nil {
		http.Error(w, "bad request body: "+err.Error(), http.StatusBadRequest)
		return false
	}
	return true
}

func (a *API) getRetention(w http.ResponseWriter, r *http.Request, _ caller) {
	os, err := a.Store.Overrides(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	if os == nil {
		os = []Override{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"defaults": a.Defaults, "overrides": os})
}

func (a *API) putOverride(w http.ResponseWriter, r *http.Request, who caller) {
	by := who.by
	sid := r.PathValue("sid")
	if !sidPattern.MatchString(sid) {
		http.Error(w, "not a stream ID", http.StatusBadRequest)
		return
	}
	var in struct {
		ColdAfterDays   *int `json:"cold_after_days"`
		DeleteAfterDays *int `json:"delete_after_days"`
	}
	if !decode(w, r, &in) {
		return
	}
	o := Override{SID: sid, ColdAfterDays: in.ColdAfterDays, DeleteAfterDays: in.DeleteAfterDays, UpdatedBy: by, UpdatedAt: a.now()}
	own := ClassPolicy{}
	if o.ColdAfterDays != nil {
		own.ColdAfterDays = *o.ColdAfterDays
	}
	if o.DeleteAfterDays != nil {
		own.DeleteAfterDays = *o.DeleteAfterDays
	}
	if err := own.check(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if err := a.Store.PutOverride(r.Context(), o); err != nil {
		fail(w, err)
		return
	}
	slog.Info("recordings: retention override set", "sid", sid, "by", by)
	writeJSON(w, http.StatusOK, o)
}

func (a *API) deleteOverride(w http.ResponseWriter, r *http.Request, who caller) {
	by := who.by
	ok, err := a.Store.DeleteOverride(r.Context(), r.PathValue("sid"))
	if err != nil {
		fail(w, err)
		return
	}
	if !ok {
		http.Error(w, "no override for this stream", http.StatusNotFound)
		return
	}
	slog.Info("recordings: retention override removed", "sid", r.PathValue("sid"), "by", by)
	w.WriteHeader(http.StatusNoContent)
}

type bufferRow struct {
	StationID  string                `json:"station_id"`
	Online     bool                  `json:"online"`
	LastSeen   *time.Time            `json:"last_seen"`
	Recordings []wire.RecordingIndex `json:"recordings"`
}

func (a *API) buffers(w http.ResponseWriter, r *http.Request, _ caller) {
	sts, err := a.Device.Stations(r.Context())
	if err != nil {
		slog.Warn("recordings: device service", "err", err)
		http.Error(w, "the device service is unavailable", http.StatusBadGateway)
		return
	}
	out := []bufferRow{}
	for _, st := range sts {
		if len(st.Recordings) == 0 {
			continue
		}
		row := bufferRow{StationID: st.StationID, Online: st.Status == "online", Recordings: st.Recordings}
		if !st.LastSeen.IsZero() {
			ls := st.LastSeen
			row.LastSeen = &ls
		}
		out = append(out, row)
	}
	writeJSON(w, http.StatusOK, map[string]any{"stations": out})
}

func (a *API) listClips(w http.ResponseWriter, r *http.Request, _ caller) {
	q := r.URL.Query()
	limit := 200
	if v, err := strconv.Atoi(q.Get("limit")); err == nil && v > 0 && v <= 2000 {
		limit = v
	}
	var states []string
	if s := q.Get("state"); s != "" {
		states = strings.Split(s, ",")
	}
	cq := ClipQuery{SIDs: q["sid"], States: states, Limit: limit}
	for name, at := range map[string]*time.Time{"from": &cq.From, "to": &cq.To} {
		if v := q.Get(name); v != "" {
			t, err := time.Parse(time.RFC3339, v)
			if err != nil {
				http.Error(w, name+" must be an RFC 3339 time", http.StatusBadRequest)
				return
			}
			*at = t
		}
	}
	cs, err := a.Store.Clips(r.Context(), cq)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"clips": cs})
}

func (a *API) requestClip(w http.ResponseWriter, r *http.Request, who caller) {
	by := who.by
	var in struct {
		SID  string    `json:"sid"`
		From time.Time `json:"from"`
		To   time.Time `json:"to"`
		Keep bool      `json:"keep"`
		Note string    `json:"note"`
	}
	if !decode(w, r, &in) {
		return
	}
	now := a.now()
	switch {
	case !sidPattern.MatchString(in.SID):
		http.Error(w, "sid must be a stream ID", http.StatusBadRequest)
		return
	case !in.To.After(in.From) || in.To.Sub(in.From) > MaxClipWindow:
		http.Error(w, "to must be after from, within one hour", http.StatusBadRequest)
		return
	case in.To.After(now.Add(time.Hour)):
		http.Error(w, "the window must end within the next hour", http.StatusBadRequest)
		return
	case len(in.Note) > 500:
		http.Error(w, "note: at most 500 characters", http.StatusBadRequest)
		return
	}
	if in.Keep {
		if allowed, err := a.Authz.CheckToken(r.Context(), who.tok, permManage, resname.Platform); err != nil || !allowed {
			http.Error(w, "keeping a clip permanently needs "+permManage, http.StatusForbidden)
			return
		}
	}
	c := Clip{ID: newID("clip"), SID: in.SID, From: in.From.UTC(), To: in.To.UTC(), Reason: "manual", Title: in.Note, Keep: in.Keep,
		RequestedBy: by, RequestedAt: now, State: ClipQueued, UpdatedAt: now}
	c, _, err := a.Store.AddClip(r.Context(), c)
	if err != nil {
		fail(w, err)
		return
	}
	slog.Info("recordings: clip requested", "sid", c.SID, "from", c.From, "to", c.To, "by", by)
	writeJSON(w, http.StatusCreated, c)
}

func (a *API) keepClip(w http.ResponseWriter, r *http.Request, who caller) {
	by := who.by
	var in struct {
		Keep bool `json:"keep"`
	}
	if !decode(w, r, &in) {
		return
	}
	c, err := a.Store.Clip(r.Context(), r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	c.Keep, c.UpdatedAt = in.Keep, a.now()
	if err := a.Store.PutClip(r.Context(), c); err != nil {
		fail(w, err)
		return
	}
	slog.Info("recordings: clip keep changed", "clip", c.ID, "keep", c.Keep, "by", by)
	writeJSON(w, http.StatusOK, c)
}

func (a *API) cancelClip(w http.ResponseWriter, r *http.Request, who caller) {
	by := who.by
	c, err := a.Store.Clip(r.Context(), r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if !OpenState(c.State) {
		http.Error(w, "only a clip not yet finished can be cancelled", http.StatusConflict)
		return
	}
	c.State, c.StateReason, c.Detail, c.UpdatedAt = ClipCancelled, ReasonCancelled, by, a.now()
	if err := a.Store.PutClip(r.Context(), c); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (a *API) getRules(w http.ResponseWriter, r *http.Request, _ caller) {
	rs, err := a.Store.Rules(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rs)
}

func (a *API) putRules(w http.ResponseWriter, r *http.Request, who caller) {
	by := who.by
	var in struct {
		Rules []Rule `json:"rules"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Rules == nil {
		in.Rules = []Rule{}
	}
	if err := CheckRules(in.Rules); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	rs := RuleSet{Rules: in.Rules, UpdatedBy: by, UpdatedAt: a.now()}
	if err := a.Store.PutRules(r.Context(), rs); err != nil {
		fail(w, err)
		return
	}
	slog.Info("recordings: clip rules saved", "rules", len(rs.Rules), "by", by)
	writeJSON(w, http.StatusOK, rs)
}

var deletionStates = map[string]bool{"pending": true, "done": true, "cancelled": true, "kept": true, "all": true}

func (a *API) listDeletions(w http.ResponseWriter, r *http.Request, _ caller) {
	state := r.URL.Query().Get("state")
	if state == "" {
		state = "pending"
	}
	if !deletionStates[state] {
		http.Error(w, "state must be pending, done, cancelled, kept or all", http.StatusBadRequest)
		return
	}
	limit := 200
	if v, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && v > 0 && v <= 2000 {
		limit = v
	}
	ds, err := a.Store.Deletions(r.Context(), state, limit)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deletions": ds})
}

func (a *API) cancelDeletion(w http.ResponseWriter, r *http.Request, who caller) {
	by := who.by
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	d, err := a.Store.Deletion(r.Context(), id)
	if err != nil {
		fail(w, err)
		return
	}
	if d.State != "pending" {
		http.Error(w, "only a pending deletion can be cancelled", http.StatusConflict)
		return
	}
	now := a.now()
	d.State, d.DoneAt, d.By, d.Reason = "cancelled", &now, by, d.Reason+"; cancelled by "+by
	if err := a.Store.PutDeletion(r.Context(), d); err != nil {
		fail(w, err)
		return
	}
	slog.Info("recordings: deletion cancelled", "id", id, "sid", d.SID, "by", by)
	writeJSON(w, http.StatusOK, d)
}
