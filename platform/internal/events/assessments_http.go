package events

import (
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
)

// The assessment API.

func (a *API) listAssessments(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permAssessmentsRead, mainName); !ok {
		return
	}
	q := r.URL.Query()
	v, err := a.volcano(q.Get("volcano"))
	if err != nil {
		fail(w, err)
		return
	}
	aq := AssessmentQuery{Volcano: v.ID, Kind: q.Get("kind"), Status: q.Get("status"), Limit: 50}
	for name, dst := range map[string]**time.Time{"start": &aq.Start, "end": &aq.End} {
		if s := q.Get(name); s != "" {
			t, err := time.Parse(time.RFC3339, s)
			if err != nil {
				fail(w, invalid("%s must be RFC 3339", name))
				return
			}
			*dst = &t
		}
	}
	if s := q.Get("limit"); s != "" {
		if aq.Limit, err = strconv.Atoi(s); err != nil || aq.Limit < 1 || aq.Limit > 500 {
			fail(w, invalid("limit must be 1 to 500"))
			return
		}
	}
	if s := q.Get("offset"); s != "" {
		if aq.Offset, err = strconv.Atoi(s); err != nil || aq.Offset < 0 {
			fail(w, invalid("offset must be 0 or more"))
			return
		}
	}
	as, total, err := a.Store.Assessments(r.Context(), aq)
	if err != nil {
		fail(w, err)
		return
	}
	if as == nil {
		as = []Assessment{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"assessments": as, "total": total})
}

func (a *API) createAssessment(w http.ResponseWriter, r *http.Request) {
	t, ok := a.require(w, r, permAssessmentsWrite, mainName)
	if !ok {
		return
	}
	var in struct {
		Volcano     string `json:"volcano"`
		Kind        string `json:"kind"`
		PeriodStart string `json:"period_start"`
		PeriodEnd   string `json:"period_end"`
	}
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	v, err := a.volcano(in.Volcano)
	if err != nil {
		fail(w, err)
		return
	}
	now := time.Now().UTC()
	start, end, err := Period(v, in.Kind, in.PeriodStart, in.PeriodEnd, now)
	if err != nil {
		fail(w, err)
		return
	}
	as, err := a.Store.CreateAssessment(r.Context(), v, in.Kind, start, end, t.Subject, now)
	if err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("ETag", etag(as.Version))
	writeJSON(w, http.StatusCreated, as)
}

func (a *API) getAssessment(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permAssessmentsRead, mainName); !ok {
		return
	}
	as, err := a.Store.Assessment(r.Context(), r.PathValue("id"), true)
	if err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("ETag", etag(as.Version))
	writeJSON(w, http.StatusOK, as)
}

func (a *API) updateAssessment(w http.ResponseWriter, r *http.Request) {
	t, ok := a.require(w, r, permAssessmentsWrite, mainName)
	if !ok {
		return
	}
	ver, err := ifMatch(r)
	if err != nil {
		fail(w, err)
		return
	}
	var in Text
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	as, err := a.Store.UpdateAssessmentText(r.Context(), r.PathValue("id"), ver, in, t.Subject)
	a.writeAssessment(w, as, err)
}

// stepUp are the routes that need a person's recent second factor, and for which of their actions: publishing or
// withdrawing sets the volcano's official alert level.
var stepUp = map[string][]string{"POST /v1/assessments/{id}/{action}": {"publish", "withdraw"}}

// moveAssessment serves POST /v1/assessments/{id}/{action}: refresh, submit, return, publish or withdraw.
func (a *API) moveAssessment(w http.ResponseWriter, r *http.Request) {
	t, ok := a.require(w, r, permAssessmentsWrite, mainName)
	if !ok {
		return
	}
	ver, err := ifMatch(r)
	if err != nil {
		fail(w, err)
		return
	}
	var in struct {
		Comment string `json:"comment"`
	}
	if r.ContentLength != 0 {
		if err := decode(r, &in); err != nil {
			fail(w, err)
			return
		}
	}
	id, action, now := r.PathValue("id"), r.PathValue("action"), time.Now().UTC()
	var as Assessment
	switch action {
	case "refresh":
		cur, err := a.Store.Assessment(r.Context(), id, false)
		if err != nil {
			fail(w, err)
			return
		}
		v, err := a.volcano(cur.Volcano)
		if err != nil {
			fail(w, err)
			return
		}
		as, err = a.Store.RefreshAssessment(r.Context(), v, id, ver, t.Subject, now)
		a.writeAssessment(w, as, err)
		return
	case "submit", "return", "publish", "withdraw":
		rs, err := a.can(r.Context(), t, mainName, permAssessmentsReview)
		if err != nil {
			fail(w, err)
			return
		}
		own, err := a.can(r.Context(), t, resname.Platform, permAssessmentsSelf)
		if err != nil {
			fail(w, err)
			return
		}
		if slices.Contains(stepUp["POST /v1/assessments/{id}/{action}"], action) && !auth.RequireRecentMFA(w, t) {
			return
		}
		as, err = a.Store.MoveAssessment(r.Context(), id, ver, action,
			Actor{Subject: t.Subject, Reviewer: rs[permAssessmentsReview], PublishOwn: own[permAssessmentsSelf]}, in.Comment, now)
		a.writeAssessment(w, as, err)
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "unknown action " + action})
	}
}

func (a *API) writeAssessment(w http.ResponseWriter, as Assessment, err error) {
	if err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("ETag", etag(as.Version))
	writeJSON(w, http.StatusOK, as)
}

func (a *API) activityLevels(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permAssessmentsRead, mainName); !ok {
		return
	}
	v, err := a.volcano(r.URL.Query().Get("volcano"))
	if err != nil {
		fail(w, err)
		return
	}
	cur, err := a.Store.CurrentLevel(r.Context(), v.ID)
	if err != nil {
		fail(w, err)
		return
	}
	hist, err := a.Store.LevelHistory(r.Context(), v.ID, 500)
	if err != nil {
		fail(w, err)
		return
	}
	if hist == nil {
		hist = []LevelChange{}
	}
	var current any
	if cur != nil {
		current = map[string]any{"level": cur.Level, "since": cur.At, "assessment_id": cur.AssessmentID, "by": cur.By}
	}
	writeJSON(w, http.StatusOK, map[string]any{"current": current, "history": hist})
}
