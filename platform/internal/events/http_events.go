package events

// The catalogue API: types, volcanoes, events and their changes, revisions and seismicity.

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openkaldera/kaldera/contracts/go/resname"
)

func (a *API) types(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permTypesList, resname.Platform); !ok {
		return
	}
	ts, err := a.Store.Types(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"types": ts})
}

func (a *API) volcanoes(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permTypesList, resname.Platform); !ok {
		return
	}
	type named struct {
		Name string `json:"name"`
		Volcano
	}
	out := make([]named, len(a.cfg().Volcanoes))
	for i, v := range a.cfg().Volcanoes {
		n, _ := resname.Build("volcano", v.ID)
		out[i] = named{Name: n, Volcano: v}
	}
	writeJSON(w, http.StatusOK, map[string]any{"volcanoes": out})
}

func (a *API) volcano(id string) (Volcano, error) {
	if id == "" && len(a.cfg().Volcanoes) == 1 {
		return a.cfg().Volcanoes[0], nil
	}
	v, ok := a.cfg().byID()[id]
	if !ok {
		return v, invalid("unknown volcano %q", id)
	}
	return v, nil
}

func timeParam(q string, def time.Time) (time.Time, error) {
	if q == "" {
		return def, nil
	}
	t, err := time.Parse(time.RFC3339Nano, q)
	if err != nil {
		return t, invalid("times must be RFC 3339")
	}
	return t, nil
}

func list(q string) []string {
	if q == "" {
		return nil
	}
	return strings.Split(q, ",")
}

const maxListIDs = 50

// idsParam is the ids filter: up to maxListIDs event ids, comma separated.
func idsParam(s string) ([]string, error) {
	ids := list(s)
	if len(ids) > maxListIDs {
		return nil, invalid("ids holds at most %d events", maxListIDs)
	}
	for _, id := range ids {
		if _, err := uuid.Parse(id); err != nil {
			return nil, invalid("ids must be event ids")
		}
	}
	return ids, nil
}

func (a *API) list(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	q := r.URL.Query()
	c, _, err := a.permit(r.Context(), t, q.Get("catalogue"), permCatalogueGet)
	if err != nil {
		fail(w, err)
		return
	}
	v, err := a.volcano(q.Get("volcano"))
	if err != nil {
		fail(w, err)
		return
	}
	now := time.Now().UTC()
	end, err := timeParam(q.Get("end"), now.Add(time.Hour))
	if err != nil {
		fail(w, err)
		return
	}
	start, err := timeParam(q.Get("start"), end.AddDate(0, 0, -7))
	if err != nil {
		fail(w, err)
		return
	}
	limit := 200
	if s := q.Get("limit"); s != "" {
		if limit, err = strconv.Atoi(s); err != nil || limit < 1 || limit > 5000 {
			fail(w, invalid("limit must be 1 to 5000"))
			return
		}
	}
	offset := 0
	if s := q.Get("offset"); s != "" {
		if offset, err = strconv.Atoi(s); err != nil || offset < 0 || offset > 1_000_000 {
			fail(w, invalid("offset must be 0 to 1000000"))
			return
		}
	}
	ids, err := idsParam(q.Get("ids"))
	if err != nil {
		fail(w, err)
		return
	}
	query := Query{Catalogue: c.ID, Volcano: v.ID, Start: start, End: end, Types: list(q.Get("type")), Statuses: list(q.Get("status")),
		Mode: q.Get("mode"), IncludeDeleted: q.Get("deleted") == "true", Limit: limit, Before: q.Get("before"), Offset: offset,
		IDs: ids, AnyTime: len(ids) > 0 && q.Get("start") == "" && q.Get("end") == ""}
	evs, next, err := a.Store.List(r.Context(), query)
	if err != nil {
		fail(w, err)
		return
	}
	body := map[string]any{"events": evs, "next": next}
	if q.Get("total") == "true" { // numbered pages: how many match, without the page's limit
		n, err := a.Store.Count(r.Context(), query)
		if err != nil {
			fail(w, err)
			return
		}
		body["total"] = n
	}
	writeJSON(w, http.StatusOK, body)
}

const reviewNeed = "the reviewer role"

// statusAllowed applies the review rules to a change from cur (nil when creating) to status and mode: review
// allows everything; edit (an editor of cur) allows changing what is not reviewed or final.
func statusAllowed(review, edit bool, cur *Event, status, mode string) error {
	if review {
		return nil
	}
	if cur != nil && !edit {
		return fmt.Errorf("%w: changing another's event needs %s", errForbidden, reviewNeed)
	}
	if cur != nil && ReviewStatus(cur.EvaluationStatus) {
		return fmt.Errorf("%w: a %s event can be changed only with %s", errForbidden, cur.EvaluationStatus, reviewNeed)
	}
	if ReviewStatus(status) {
		return fmt.Errorf("%w: setting %s needs %s", errForbidden, status, reviewNeed)
	}
	if status == "rejected" {
		curMode := mode
		if cur != nil {
			curMode = cur.EvaluationMode
		}
		if curMode != "automatic" {
			return fmt.Errorf("%w: rejecting an analyst's event needs %s", errForbidden, reviewNeed)
		}
	}
	return nil
}

func (a *API) parse(r *http.Request, c Catalogue, in Input, author string) (parsed, error) {
	ts, err := a.Store.TypeSet(r.Context())
	if err != nil {
		return parsed{}, err
	}
	p, err := in.check(ts, a.cfg().byID(), author)
	if err == nil && !c.hasVolcano(p.Volcano) {
		err = invalid("catalogue %s does not cover volcano %s", c.ID, p.Volcano)
	}
	p.Catalogue = c.ID
	return p, err
}

func (a *API) create(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	var in Input
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	c, _, err := a.permit(r.Context(), t, in.Catalogue, permEventCreate)
	if err == nil && c.Kind == "external" {
		err = invalid("an external catalogue's events are imported, not created")
	}
	if err != nil {
		fail(w, err)
		return
	}
	rc, err := a.can(r.Context(), t, c.Name, permCatalogueReview)
	if err != nil {
		fail(w, err)
		return
	}
	if in.Volcano == "" && len(a.cfg().Volcanoes) == 1 {
		in.Volcano = a.cfg().Volcanoes[0].ID
	}
	p, err := a.parse(r, c, in, t.Subject)
	if err != nil {
		fail(w, err)
		return
	}
	if err := statusAllowed(rc[permCatalogueReview], true, nil, p.EvaluationStatus, p.EvaluationMode); err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.Create(r.Context(), p, t.Subject, t.Principal)
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	w.Header().Set("ETag", etag(e.Version))
	w.Header().Set("Location", "/v1/events/"+e.ID)
	writeJSON(w, http.StatusCreated, e)
}

func (a *API) get(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	e, _, _, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventGet)
	if err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("ETag", etag(e.Version))
	writeJSON(w, http.StatusOK, e)
}

func (a *API) update(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	v, err := ifMatch(r)
	if err != nil {
		fail(w, err)
		return
	}
	var in Input
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	cur, c, rs, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventUpdate, permEventReview)
	if err != nil {
		fail(w, err)
		return
	}
	if in.Volcano == "" {
		in.Volcano = cur.Volcano
	}
	if in.Catalogue != "" && in.Catalogue != cur.Catalogue {
		fail(w, invalid("an event cannot move to another catalogue"))
		return
	}
	p, err := a.parse(r, c, in, t.Subject)
	if err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.Update(r.Context(), cur.ID, v, p, t.Subject, func(cur Event) error {
		return statusAllowed(rs[permEventReview], rs[permEventUpdate], &cur, p.EvaluationStatus, p.EvaluationMode)
	})
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	w.Header().Set("ETag", etag(e.Version))
	writeJSON(w, http.StatusOK, e)
}

func (a *API) delete(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	v, err := ifMatch(r)
	if err != nil {
		fail(w, err)
		return
	}
	_, _, rs, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventUpdate, permEventReview)
	if err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.Delete(r.Context(), r.PathValue("id"), v, t.Subject, func(cur Event) error {
		if rs[permEventReview] {
			return nil
		}
		if !rs[permEventUpdate] {
			return fmt.Errorf("%w: deleting another's event needs %s", errForbidden, reviewNeed)
		}
		if ReviewStatus(cur.EvaluationStatus) {
			return fmt.Errorf("%w: deleting a %s event needs %s", errForbidden, cur.EvaluationStatus, reviewNeed)
		}
		return nil
	})
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	w.Header().Set("ETag", etag(e.Version))
	writeJSON(w, http.StatusOK, e)
}

func (a *API) restore(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	if _, _, _, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventReview); err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.Restore(r.Context(), r.PathValue("id"), t.Subject)
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	w.Header().Set("ETag", etag(e.Version))
	writeJSON(w, http.StatusOK, e)
}

func (a *API) measure(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	if _, _, _, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventMeasure); err != nil {
		fail(w, err)
		return
	}
	var m Measurements
	if err := decode(r, &m); err != nil {
		fail(w, err)
		return
	}
	if err := m.check(); err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.Measure(r.Context(), r.PathValue("id"), m, t.Subject)
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	writeJSON(w, http.StatusOK, e)
}

func (a *API) classify(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	if _, _, _, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventClassify); err != nil {
		fail(w, err)
		return
	}
	var c ClassificationInput
	if err := decode(r, &c); err != nil {
		fail(w, err)
		return
	}
	ts, err := a.Store.TypeSet(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	if err := c.check(ts); err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.Classify(r.Context(), r.PathValue("id"), c, t.Subject)
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	writeJSON(w, http.StatusOK, e)
}

func (a *API) revisions(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	if _, _, _, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventGet); err != nil {
		fail(w, err)
		return
	}
	revs, err := a.Store.Revisions(r.Context(), r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"revisions": revs})
}

func (a *API) seismicity(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	q := r.URL.Query()
	c, _, err := a.permit(r.Context(), t, q.Get("catalogue"), permCatalogueGet)
	if err != nil {
		fail(w, err)
		return
	}
	v, err := a.volcano(q.Get("volcano"))
	if err != nil {
		fail(w, err)
		return
	}
	bin := q.Get("bin")
	if bin == "" {
		bin = "day"
	}
	if bin != "day" && bin != "hour" {
		fail(w, invalid("bin must be day or hour"))
		return
	}
	end, err := timeParam(q.Get("end"), time.Now().UTC())
	if err != nil {
		fail(w, err)
		return
	}
	start, err := timeParam(q.Get("start"), end.AddDate(0, 0, -30))
	if err != nil {
		fail(w, err)
		return
	}
	if !start.Before(end) {
		fail(w, invalid("start must be before end"))
		return
	}
	out, err := a.Store.Seismicity(r.Context(), v, start, end, bin,
		SeismicityFilter{Catalogue: c.ID, Types: list(q.Get("type")), Statuses: list(q.Get("status")), Mode: q.Get("mode")})
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}
