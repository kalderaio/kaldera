package events

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
	"github.com/openkaldera/kaldera/platform/internal/uploads"
)

func anyToken(auth.Token) bool { return true }

// API serves the catalogue.
type API struct {
	// Store holds the catalogue, and the authorization service that checks every request.
	Store *Store
	Auth  *auth.Store
	// Settings are the volcanoes, as their settings documents say now, and the alert routing.
	Settings *Settings
	// HazardZones are the volcanoes' hazard zone maps.
	HazardZones *settingsdoc.Store
	Hub         *Hub
	// QuakeMLAuthority names the catalogue in QuakeML resource identifiers (smi:<authority>/event/<id>).
	QuakeMLAuthority string
	// FetchPrivate lets an import read a source on a private network (a development stack); FetchClient replaces
	// the client that reads sources, in tests.
	FetchPrivate bool
	FetchClient  *http.Client
}

func (a *API) cfg() Config { return a.Settings.Config() }

func (a *API) Mount(mux *http.ServeMux) {
	a.mountSettings(mux)
	a.mountHazardZones(mux)
	mux.HandleFunc("GET /v1/event-types", a.types)
	mux.HandleFunc("GET /v1/event-types/usage", a.typeUsage)
	mux.HandleFunc("GET /v1/event-types/changes", a.typeChanges)
	mux.HandleFunc("POST /v1/event-types", a.createType)
	mux.HandleFunc("PUT /v1/event-types/order", a.reorderTypes)
	mux.HandleFunc("PUT /v1/event-types/{code}", a.updateType)
	mux.HandleFunc("DELETE /v1/event-types/{code}", a.deleteType)
	mux.HandleFunc("GET /v1/volcanoes", a.volcanoes)
	mux.HandleFunc("GET /v1/catalogues", a.listCatalogues)
	mux.HandleFunc("POST /v1/catalogues", a.createCatalogue)
	mux.HandleFunc("GET /v1/catalogues/{id}", a.getCatalogue)
	mux.HandleFunc("PUT /v1/catalogues/{id}", a.updateCatalogue)
	mux.HandleFunc("POST /v1/catalogues/{id}/archive", a.archiveCatalogue)
	mux.HandleFunc("POST /v1/catalogues/{id}/restore", a.restoreCatalogue)
	mux.HandleFunc("PUT /v1/catalogues/{id}/members", a.setMembers)
	mux.HandleFunc("POST /v1/catalogues/{id}/copy", a.copyEvents)
	mux.HandleFunc("GET /v1/catalogues/{id}/compare", a.compare)
	mux.HandleFunc("GET /v1/catalogues/{id}/match", a.matchCatalogues)
	mux.HandleFunc("POST /v1/catalogues/{id}/import", a.importEvents)
	mux.HandleFunc("POST /v1/events/{id}/propose", a.propose)
	mux.HandleFunc("GET /v1/events", a.list)
	mux.HandleFunc("POST /v1/events", a.create)
	mux.HandleFunc("GET /v1/events/stream", a.stream)
	mux.HandleFunc("GET /v1/events/{id}", a.get)
	mux.HandleFunc("PUT /v1/events/{id}", a.update)
	mux.HandleFunc("DELETE /v1/events/{id}", a.delete)
	mux.HandleFunc("POST /v1/events/{id}/restore", a.restore)
	mux.HandleFunc("PUT /v1/events/{id}/measurements", a.measure)
	mux.HandleFunc("PUT /v1/events/{id}/magnitude", a.reviewMagnitude)
	mux.HandleFunc("PUT /v1/events/{id}/mechanism", a.reviewMechanism)
	mux.HandleFunc("POST /v1/events/{id}/moment-tensors", a.addMomentTensor)
	mux.HandleFunc("PUT /v1/events/{id}/preferred-moment-tensor", func(w http.ResponseWriter, r *http.Request) { a.prefer(w, r, "moment_tensor") })
	mux.HandleFunc("PUT /v1/events/{id}/preferred-origin", func(w http.ResponseWriter, r *http.Request) { a.prefer(w, r, "origin") })
	mux.HandleFunc("POST /v1/picks", a.addPicks)
	mux.HandleFunc("GET /v1/picks", a.listPicks)
	mux.HandleFunc("PUT /v1/events/{id}/classification", a.classify)
	mux.HandleFunc("GET /v1/events/{id}/revisions", a.revisions)
	mux.HandleFunc("GET /v1/seismicity", a.seismicity)
	mux.HandleFunc("GET /v1/seismicity/statistics", a.statistics)
	mux.HandleFunc("GET /v1/alert-rules", a.alertRules)
	mux.HandleFunc("GET /v1/alerts", a.alerts)
	mux.HandleFunc("POST /v1/alerts/{id}/acknowledge", a.acknowledge)
	mux.HandleFunc("GET /v1/alerts/{id}/deliveries", a.deliveries)
	mux.HandleFunc("GET /v1/alert-routing", a.routing)
	mux.HandleFunc("POST /v1/alert-routing/test", a.routingTest)
	mux.HandleFunc("PUT /v1/events/{id}/origin", a.locate)
	mux.HandleFunc("GET /v1/hypocenters", a.hypocenters)
	mux.HandleFunc("GET /v1/events/quakeml", a.quakemlList)
	mux.HandleFunc("GET /v1/events/{id}/quakeml", a.quakemlOne)
	a.mountFDSNEvent(mux)
	mux.HandleFunc("GET /v1/assessments", a.listAssessments)
	mux.HandleFunc("POST /v1/assessments", a.createAssessment)
	mux.HandleFunc("GET /v1/assessments/{id}", a.getAssessment)
	mux.HandleFunc("PUT /v1/assessments/{id}", a.updateAssessment)
	mux.HandleFunc("POST /v1/assessments/{id}/{action}", a.moveAssessment)
	mux.HandleFunc("GET /v1/activity-levels", a.activityLevels)
	a.mountFiles(mux)
	a.mountEruptions(mux)
	a.mountRelocations(mux)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

var errForbidden = errors.New("forbidden")

func fail(w http.ResponseWriter, err error) {
	var conflict *ConflictError
	var aconflict *AssessmentConflictError
	var econflict *EruptionConflictError
	var exists *ExistsError
	switch {
	case errors.As(err, &aconflict):
		w.Header().Set("ETag", etag(aconflict.Current.Version))
		writeJSON(w, http.StatusPreconditionFailed, map[string]any{"error": err.Error(), "current": aconflict.Current})
	case errors.As(err, &econflict):
		w.Header().Set("ETag", etag(econflict.Current.Version))
		writeJSON(w, http.StatusPreconditionFailed, map[string]any{"error": err.Error(), "current": econflict.Current})
	case errors.As(err, &exists):
		writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "existing_id": exists.ID})
	case errors.As(err, &conflict):
		w.Header().Set("ETag", etag(conflict.Current.Version))
		writeJSON(w, http.StatusPreconditionFailed, map[string]any{"error": err.Error(), "current": conflict.Current})
	case errors.Is(err, ErrNotFound), errors.Is(err, ErrCatalogueNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
	case errors.Is(err, errTooLarge):
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": err.Error()})
	case errors.Is(err, uploads.ErrUnsupported):
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": err.Error()})
	case errors.Is(err, ErrStale), errors.Is(err, errFilesFull), errors.Is(err, ErrCatalogueExists), errors.Is(err, ErrPickInUse):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
	case errors.Is(err, ErrInvalid):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
	case errors.Is(err, authz.ErrUnavailable):
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "authorization unavailable"})
	case errors.Is(err, errForbidden):
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
	default:
		slog.Error("events", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal error"})
	}
}

func etag(v int) string { return `"` + strconv.Itoa(v) + `"` }

func ifMatch(r *http.Request) (int, error) {
	v := strings.Trim(strings.TrimPrefix(strings.TrimSpace(r.Header.Get("If-Match")), "W/"), `"`)
	n, err := strconv.Atoi(v)
	if err != nil || n < 1 {
		return 0, invalid("If-Match must carry the version you edited (the ETag of GET /v1/events/{id})")
	}
	return n, nil
}

func decode(r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return invalid("body: %v", err)
	}
	return nil
}
