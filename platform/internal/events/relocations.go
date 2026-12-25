package events

// Relocation runs: a reviewer selects events of a volcano and starts a relative (double-difference) relocation with
// its options; the locator claims the run, reports its progress and posts the relocated origins; the reviewer
// accepts the run, writing those origins (an event changed since the run is skipped), or discards it. A claim not
// heard from for staleClaim may be taken over.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/openkaldera/kaldera/contracts/go/resname"
)

const (
	permRelocationsRun  = "events.relocations.run"
	permRelocationsWork = "events.relocations.work"

	maxRunEvents  = 2000
	maxOpenRuns   = 3 // queued or running, per catalogue and volcano
	staleClaim    = 10 * time.Minute
	maxResultBody = 16 << 20
)

var (
	runStatuses    = map[string]bool{"queued": true, "running": true, "done": true, "failed": true, "accepted": true, "discarded": true}
	runStages      = map[string]bool{"events": true, "waveforms": true, "correlating": true, "relocating": true}
	selectionKinds = map[string]bool{"lasso": true, "range": true, "family": true, "list": true}
	modelNameRe    = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)
	relocatorRe    = regexp.MustCompile(`^(growclust|hypodd|tomodd)-`)
)

// RelocationOptions are what a run relocates with: cross-correlated differential times or the picks' alone, the
// largest pair separation (0: the volcano's relocation.max_pair_km) and a velocity model by name ("": the
// volcano's own).
type RelocationOptions struct {
	CC        bool    `json:"cc"`
	MaxPairKm float64 `json:"max_pair_km"`
	Model     string  `json:"model"`
}

// RelocationSelection records how the reviewer chose the events, so the run can be told apart later.
type RelocationSelection struct {
	Kind    string       `json:"kind"`
	Label   string       `json:"label"`
	Family  string       `json:"family,omitempty"`
	Start   *time.Time   `json:"start,omitempty"`
	End     *time.Time   `json:"end,omitempty"`
	Polygon [][2]float64 `json:"polygon,omitempty"` // km east and north of the summit
}

// RelocationPoint is an event's position before the run: the absolute origin it started from.
type RelocationPoint struct {
	Time      time.Time `json:"time"`
	Latitude  float64   `json:"latitude"`
	Longitude float64   `json:"longitude"`
	DepthKm   float64   `json:"depth_km"`
	Method    string    `json:"method"`
}

// RelocatedEvent is one selected event's outcome: its relocated origin, or why it has none.
type RelocatedEvent struct {
	EventID        string           `json:"event_id"`
	BasedOnVersion int              `json:"based_on_version"`
	Before         *RelocationPoint `json:"before,omitempty"`
	Origin         *Origin          `json:"origin,omitempty"`
	Cluster        int              `json:"cluster,omitempty"`
	DiffTimes      int              `json:"diff_times,omitempty"`
	RMSPS          *float64         `json:"rms_p_s,omitempty"`
	RMSSS          *float64         `json:"rms_s_s,omitempty"`
	Skipped        string           `json:"skipped,omitempty"` // no_origin, not_clustered, missing
}

// RelocationSummary counts what the run used and produced.
type RelocationSummary struct {
	Events      int    `json:"events"`
	Pairs       int    `json:"pairs"`
	CatalogueDT int    `json:"catalogue_dt"`
	CCDT        int    `json:"cc_dt"`
	Clusters    int    `json:"clusters"`
	Relocated   int    `json:"relocated"`
	Method      string `json:"method"`
}

// AcceptReport is what accepting wrote.
type AcceptReport struct {
	Written int               `json:"written"`
	Skipped []AcceptedSkipped `json:"skipped"`
}

// AcceptedSkipped names an event whose relocated origin was not written, and why.
type AcceptedSkipped struct {
	EventID string `json:"event_id"`
	Reason  string `json:"reason"` // changed, deleted
}

// RelocationRun is a run with its progress and, once done, its results.
type RelocationRun struct {
	Name          string              `json:"name"`
	ID            string              `json:"id"`
	Catalogue     string              `json:"catalogue"`
	Volcano       string              `json:"volcano"`
	Status        string              `json:"status"`
	Options       RelocationOptions   `json:"options"`
	Selection     RelocationSelection `json:"selection"`
	EventCount    int                 `json:"event_count"`
	EventIDs      []string            `json:"event_ids,omitempty"`
	Stage         string              `json:"stage"`
	ProgressDone  int                 `json:"progress_done"`
	ProgressTotal int                 `json:"progress_total"`
	Summary       *RelocationSummary  `json:"summary"`
	Results       []RelocatedEvent    `json:"results,omitempty"`
	Error         string              `json:"error"`
	CreatedBy     string              `json:"created_by"`
	CreatedAt     time.Time           `json:"created_at"`
	UpdatedAt     time.Time           `json:"updated_at"`
	DecidedBy     string              `json:"decided_by"`
	DecidedAt     *time.Time          `json:"decided_at"`
	Accepted      *AcceptReport       `json:"accepted"`
}

// RunRequest starts a run.
type RunRequest struct {
	Catalogue string              `json:"catalogue"`
	Volcano   string              `json:"volcano"`
	Events    []string            `json:"events"`
	Options   RelocationOptions   `json:"options"`
	Selection RelocationSelection `json:"selection"`
}

// RunProgress is the worker's report of where a run is.
type RunProgress struct {
	Stage string `json:"stage"`
	Done  int    `json:"done"`
	Total int    `json:"total"`
}

// RunResult is the worker's outcome of a run.
type RunResult struct {
	Status  string             `json:"status"` // done or failed
	Error   string             `json:"error"`
	Summary *RelocationSummary `json:"summary"`
	Results []RelocatedEvent   `json:"results"`
}

var (
	errRunState = errors.New("the relocation run is not in a state that allows this")
	errRunsOpen = errors.New("too many relocation runs are queued or running for this volcano")
)

func relocationName(catalogue, id string) string {
	return resname.MustBuild("relocation", catalogue, id)
}

// modelNames are the volcano's velocity models by name: its own, then location.models.
func modelNames(l *LocationSettings) []string {
	if l == nil {
		return nil
	}
	var out []string
	var one struct {
		Name string `json:"name"`
	}
	if len(l.Model) > 0 && json.Unmarshal(l.Model, &one) == nil && one.Name != "" {
		out = append(out, one.Name)
	}
	var more []struct {
		Name string `json:"name"`
	}
	if len(l.Models) > 0 && json.Unmarshal(l.Models, &more) == nil {
		for _, m := range more {
			if m.Name != "" && !slices.Contains(out, m.Name) {
				out = append(out, m.Name)
			}
		}
	}
	return out
}

func (q *RunRequest) check(v Volcano) error {
	if len(q.Events) < 2 || len(q.Events) > maxRunEvents {
		return invalid("a relocation needs 2 to %d events", maxRunEvents)
	}
	seen := map[string]bool{}
	for _, id := range q.Events {
		u, err := uuid.Parse(id)
		if err != nil || seen[u.String()] {
			return invalid("events are distinct event ids")
		}
		seen[u.String()] = true
	}
	o := &q.Options
	if o.MaxPairKm != 0 && !(o.MaxPairKm >= 0.1 && o.MaxPairKm <= 20) {
		return invalid("options: max_pair_km is 0.1 to 20 km, or 0 for the volcano's")
	}
	if o.Model != "" && (!modelNameRe.MatchString(o.Model) || !slices.Contains(modelNames(v.Location), o.Model)) {
		return invalid("options: model %q is not one of the volcano's velocity models", o.Model)
	}
	if len(modelNames(v.Location)) == 0 {
		return invalid("volcano %s has no layered velocity model to relocate in", v.ID)
	}
	s := &q.Selection
	if !selectionKinds[s.Kind] || len(s.Label) > 200 || len(s.Family) > 128 || len(s.Polygon) > 500 {
		return invalid("selection: kind lasso, range, family or list, a label up to 200 characters, at most 500 polygon points")
	}
	if s.Kind == "lasso" && len(s.Polygon) < 3 {
		return invalid("selection: a lasso needs at least 3 points")
	}
	return nil
}

const runCols = `id, catalogue, volcano, status, options, selection, event_ids::text[], stage, progress_done, progress_total, summary,
	error, created_by, created_at, updated_at, decided_by, decided_at, accepted`

func scanRun(r pgx.Row, withResults bool) (RelocationRun, error) {
	var run RelocationRun
	var id uuid.UUID
	var ids []string
	var opts, sel, summary, accepted, results []byte
	dest := []any{&id, &run.Catalogue, &run.Volcano, &run.Status, &opts, &sel, &ids, &run.Stage, &run.ProgressDone,
		&run.ProgressTotal, &summary, &run.Error, &run.CreatedBy, &run.CreatedAt, &run.UpdatedAt, &run.DecidedBy,
		&run.DecidedAt, &accepted}
	if withResults {
		dest = append(dest, &results)
	}
	if err := r.Scan(dest...); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return run, ErrNotFound
		}
		return run, err
	}
	run.ID = id.String()
	run.Name = relocationName(run.Catalogue, run.ID)
	run.EventCount = len(ids)
	run.CreatedAt, run.UpdatedAt = run.CreatedAt.UTC(), run.UpdatedAt.UTC()
	for _, j := range []struct {
		raw []byte
		v   any
	}{{opts, &run.Options}, {sel, &run.Selection}, {summary, &run.Summary}, {accepted, &run.Accepted}, {results, &run.Results}} {
		if len(j.raw) > 0 {
			if err := json.Unmarshal(j.raw, j.v); err != nil {
				return run, err
			}
		}
	}
	if withResults {
		run.EventIDs = ids
	}
	return run, nil
}

// CreateRun queues a run over events of the catalogue and volcano (deleted ones, and those of another catalogue or
// volcano, are refused).
func (s *Store) CreateRun(ctx context.Context, q RunRequest, actor string) (RelocationRun, error) {
	opts, _ := json.Marshal(q.Options)
	sel, _ := json.Marshal(q.Selection)
	id := uuid.New().String()
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM events WHERE id = ANY($1::uuid[]) AND catalogue = $2 AND volcano = $3
			AND deleted_at IS NULL`, q.Events, q.Catalogue, q.Volcano).Scan(&n); err != nil {
			return err
		}
		if n != len(q.Events) {
			return invalid("%d of the events are not in catalogue %s for volcano %s, or are deleted", len(q.Events)-n, q.Catalogue, q.Volcano)
		}
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('relocation_runs:' || $1::text || ':' || $2::text))`, q.Catalogue, q.Volcano); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM relocation_runs WHERE catalogue = $1 AND volcano = $2
			AND status IN ('queued', 'running')`, q.Catalogue, q.Volcano).Scan(&n); err != nil {
			return err
		}
		if n >= maxOpenRuns {
			return errRunsOpen
		}
		_, err := tx.Exec(ctx, `INSERT INTO relocation_runs (id, catalogue, volcano, status, options, selection, event_ids,
			progress_total, created_by) VALUES ($1, $2, $3, 'queued', $4, $5, $6::uuid[], $7, $8)`,
			id, q.Catalogue, q.Volcano, opts, sel, q.Events, len(q.Events), actor)
		return err
	})
	if err != nil {
		return RelocationRun{}, err
	}
	return s.Run(ctx, id)
}

// Runs lists a catalogue's runs, newest first, without their results: of one volcano when given, of some statuses
// when given.
func (s *Store) Runs(ctx context.Context, catalogue, volcano string, statuses []string, limit int) ([]RelocationRun, error) {
	where, args := `catalogue = $1`, []any{catalogue}
	if volcano != "" {
		args = append(args, volcano)
		where += fmt.Sprintf(` AND volcano = $%d`, len(args))
	}
	if len(statuses) > 0 {
		args = append(args, statuses)
		where += fmt.Sprintf(` AND status = ANY($%d)`, len(args))
	}
	args = append(args, limit)
	rows, err := s.db.Query(ctx, `SELECT `+runCols+` FROM relocation_runs WHERE `+where+
		fmt.Sprintf(` ORDER BY created_at DESC LIMIT $%d`, len(args)), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RelocationRun{}
	for rows.Next() {
		run, err := scanRun(rows, false)
		if err != nil {
			return nil, err
		}
		out = append(out, run)
	}
	return out, rows.Err()
}

// Run is one run with its events and results.
func (s *Store) Run(ctx context.Context, id string) (RelocationRun, error) {
	if _, err := uuid.Parse(id); err != nil {
		return RelocationRun{}, ErrNotFound
	}
	return scanRun(s.db.QueryRow(ctx, `SELECT `+runCols+`, results FROM relocation_runs WHERE id = $1`, id), true)
}

// ClaimRun gives a queued run, or a running one whose worker has gone quiet, to worker.
func (s *Store) ClaimRun(ctx context.Context, id, worker string) (RelocationRun, error) {
	tag, err := s.db.Exec(ctx, `UPDATE relocation_runs SET status = 'running', claimed_by = $2, stage = 'events', progress_done = 0,
		updated_at = now() WHERE id = $1 AND (status = 'queued' OR (status = 'running' AND updated_at < now() - $3::interval))`,
		id, worker, fmt.Sprintf("%d seconds", int(staleClaim.Seconds())))
	if err != nil {
		return RelocationRun{}, err
	}
	if tag.RowsAffected() == 0 {
		if _, err := s.Run(ctx, id); err != nil {
			return RelocationRun{}, err
		}
		return RelocationRun{}, errRunState
	}
	return s.Run(ctx, id)
}

// ProgressRun records the worker's progress on a run it holds.
func (s *Store) ProgressRun(ctx context.Context, id, worker string, p RunProgress) error {
	tag, err := s.db.Exec(ctx, `UPDATE relocation_runs SET stage = $3, progress_done = $4, progress_total = $5, updated_at = now()
		WHERE id = $1 AND status = 'running' AND claimed_by = $2`, id, worker, p.Stage, p.Done, p.Total)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errRunState
	}
	return nil
}

// FinishRun stores a run's outcome from the worker holding it.
func (s *Store) FinishRun(ctx context.Context, id, worker string, res RunResult) error {
	summary, _ := json.Marshal(res.Summary)
	results, _ := json.Marshal(res.Results)
	tag, err := s.db.Exec(ctx, `UPDATE relocation_runs SET status = $3, error = $4, summary = $5, results = $6, stage = '',
		progress_done = progress_total, updated_at = now() WHERE id = $1 AND status = 'running' AND claimed_by = $2`,
		id, worker, res.Status, res.Error, summary, results)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errRunState
	}
	return nil
}

// DiscardRun ends a run that has not been accepted; a worker still on it is refused when it reports back.
func (s *Store) DiscardRun(ctx context.Context, id, actor string) (RelocationRun, error) {
	tag, err := s.db.Exec(ctx, `UPDATE relocation_runs SET status = 'discarded', decided_by = $2, decided_at = now(), updated_at = now()
		WHERE id = $1 AND status IN ('queued', 'running', 'done', 'failed')`, id, actor)
	if err != nil {
		return RelocationRun{}, err
	}
	if tag.RowsAffected() == 0 {
		if _, err := s.Run(ctx, id); err != nil {
			return RelocationRun{}, err
		}
		return RelocationRun{}, errRunState
	}
	return s.Run(ctx, id)
}

// AcceptRun writes a done run's relocated origins, each for the event version the run read, as reviewed; an event
// changed or deleted since is skipped and reported.
func (s *Store) AcceptRun(ctx context.Context, id, actor string) (RelocationRun, error) {
	run, err := s.Run(ctx, id)
	if err != nil {
		return run, err
	}
	tag, err := s.db.Exec(ctx, `UPDATE relocation_runs SET status = 'accepted', decided_by = $2, decided_at = now(), updated_at = now()
		WHERE id = $1 AND status = 'done'`, id, actor)
	if err != nil {
		return run, err
	}
	if tag.RowsAffected() == 0 {
		return run, errRunState
	}
	report := AcceptReport{Skipped: []AcceptedSkipped{}}
	for _, r := range run.Results {
		if r.Origin == nil {
			continue
		}
		o := *r.Origin
		o.EvaluationStatus = "reviewed"
		_, err := s.Locate(ctx, r.EventID, Location{BasedOnVersion: r.BasedOnVersion, Origin: o, Arrivals: o.Arrivals}, actor, true)
		switch {
		case err == nil:
			report.Written++
		case errors.Is(err, ErrStale):
			report.Skipped = append(report.Skipped, AcceptedSkipped{r.EventID, "changed"})
		case errors.Is(err, ErrNotFound):
			report.Skipped = append(report.Skipped, AcceptedSkipped{r.EventID, "deleted"})
		default:
			return run, err
		}
	}
	doc, _ := json.Marshal(report)
	if _, err := s.db.Exec(ctx, `UPDATE relocation_runs SET accepted = $2 WHERE id = $1`, id, doc); err != nil {
		return run, err
	}
	return s.Run(ctx, id)
}

func (r *RunResult) check(run RelocationRun) error {
	if r.Status != "done" && r.Status != "failed" {
		return invalid("status is done or failed")
	}
	if len(r.Error) > 2000 {
		r.Error = r.Error[:2000]
	}
	if r.Status == "failed" {
		r.Results = nil
		return nil
	}
	if r.Summary == nil {
		return invalid("a finished run needs its summary")
	}
	selected := map[string]bool{}
	for _, id := range run.EventIDs {
		selected[id] = true
	}
	for i := range r.Results {
		e := &r.Results[i]
		if !selected[e.EventID] {
			return invalid("result %d: event %s is not in the run", i, e.EventID)
		}
		if e.Origin == nil {
			continue
		}
		l := Location{BasedOnVersion: e.BasedOnVersion, Origin: *e.Origin, Arrivals: e.Origin.Arrivals}
		if err := l.check(); err != nil {
			return invalid("result %d: %v", i, err)
		}
		if !relocatorRe.MatchString(l.Origin.Method) || l.Origin.EvaluationMode != "automatic" {
			return invalid("result %d: a relocated origin's method starts growclust-, hypodd- or tomodd-, and it is automatic", i)
		}
		l.Origin.Arrivals = l.Arrivals
		*e.Origin = l.Origin
	}
	return nil
}

func failRun(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errRunState), errors.Is(err, errRunsOpen):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
	default:
		fail(w, err)
	}
}

// runFor reads a run and checks that the caller holds any of perms on its catalogue, writing the error otherwise.
func (a *API) runFor(w http.ResponseWriter, r *http.Request, perms ...string) (RelocationRun, string, bool) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return RelocationRun{}, "", false
	}
	run, err := a.Store.Run(r.Context(), r.PathValue("id"))
	if err == nil {
		_, _, err = a.permit(r.Context(), t, run.Catalogue, perms...)
		if errors.Is(err, ErrCatalogueNotFound) {
			err = ErrNotFound
		}
	}
	if err != nil {
		fail(w, err)
		return run, "", false
	}
	return run, t.Subject, true
}

func (a *API) createRun(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	var q RunRequest
	if err := decode(r, &q); err != nil {
		fail(w, err)
		return
	}
	c, _, err := a.permit(r.Context(), t, q.Catalogue, permRelocationsRun)
	if err != nil {
		fail(w, err)
		return
	}
	q.Catalogue = c.ID
	v, err := a.volcano(q.Volcano)
	if err != nil {
		fail(w, err)
		return
	}
	if len(c.Volcanoes) > 0 && !slices.Contains(c.Volcanoes, v.ID) {
		fail(w, invalid("catalogue %s does not cover volcano %s", c.ID, v.ID))
		return
	}
	q.Volcano = v.ID
	for i, id := range q.Events {
		q.Events[i] = strings.ToLower(id)
	}
	if err := q.check(v); err != nil {
		fail(w, err)
		return
	}
	run, err := a.Store.CreateRun(r.Context(), q, t.Subject)
	if err != nil {
		failRun(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, run)
}

func (a *API) listRuns(w http.ResponseWriter, r *http.Request) {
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
	statuses := list(q.Get("status"))
	for _, s := range statuses {
		if !runStatuses[s] {
			fail(w, invalid("unknown status %q", s))
			return
		}
	}
	runs, err := a.Store.Runs(r.Context(), c.ID, q.Get("volcano"), statuses, 50)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": runs})
}

func (a *API) getRun(w http.ResponseWriter, r *http.Request) {
	if run, _, ok := a.runFor(w, r, permCatalogueGet); ok {
		writeJSON(w, http.StatusOK, run)
	}
}

func (a *API) decideRun(w http.ResponseWriter, r *http.Request) {
	run, actor, ok := a.runFor(w, r, permRelocationsRun)
	if !ok {
		return
	}
	var err error
	switch r.PathValue("action") {
	case "accept":
		run, err = a.Store.AcceptRun(r.Context(), run.ID, actor)
		if err == nil {
			a.Hub.Wake()
		}
	case "discard":
		run, err = a.Store.DiscardRun(r.Context(), run.ID, actor)
	default:
		err = ErrNotFound
	}
	if err != nil {
		failRun(w, err)
		return
	}
	writeJSON(w, http.StatusOK, run)
}

func (a *API) claimRun(w http.ResponseWriter, r *http.Request) {
	run, worker, ok := a.runFor(w, r, permRelocationsWork)
	if !ok {
		return
	}
	run, err := a.Store.ClaimRun(r.Context(), run.ID, worker)
	if err != nil {
		failRun(w, err)
		return
	}
	writeJSON(w, http.StatusOK, run)
}

func (a *API) progressRun(w http.ResponseWriter, r *http.Request) {
	run, worker, ok := a.runFor(w, r, permRelocationsWork)
	if !ok {
		return
	}
	var p RunProgress
	if err := decode(r, &p); err != nil {
		fail(w, err)
		return
	}
	if !runStages[p.Stage] || p.Done < 0 || p.Total < p.Done || p.Total > 10*maxRunEvents*maxRunEvents {
		fail(w, invalid("stage is events, waveforms, correlating or relocating, and 0 <= done <= total"))
		return
	}
	if err := a.Store.ProgressRun(r.Context(), run.ID, worker, p); err != nil {
		failRun(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "running", "stage": p.Stage, "done": p.Done, "total": p.Total})
}

func (a *API) finishRun(w http.ResponseWriter, r *http.Request) {
	run, worker, ok := a.runFor(w, r, permRelocationsWork)
	if !ok {
		return
	}
	var res RunResult
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxResultBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&res); err != nil {
		fail(w, invalid("body: %v", err))
		return
	}
	if err := res.check(run); err != nil {
		fail(w, err)
		return
	}
	if err := a.Store.FinishRun(r.Context(), run.ID, worker, res); err != nil {
		failRun(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": res.Status})
}

func (a *API) mountRelocations(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/relocations", a.createRun)
	mux.HandleFunc("GET /v1/relocations", a.listRuns)
	mux.HandleFunc("GET /v1/relocations/{id}", a.getRun)
	mux.HandleFunc("POST /v1/relocations/{id}/claim", a.claimRun)
	mux.HandleFunc("PUT /v1/relocations/{id}/progress", a.progressRun)
	mux.HandleFunc("PUT /v1/relocations/{id}/result", a.finishRun)
	mux.HandleFunc("POST /v1/relocations/{id}/{action}", a.decideRun)
}
