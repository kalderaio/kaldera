package registry

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// API serves the registry over HTTP. Every request is checked through the authorization model: reads see only
// what the caller is a viewer of, writes need operator on the object or on where it goes, and the change log
// records the caller's identity.
type API struct {
	Store                 *Store
	Auth                  *auth.Store
	Authz                 *authz.Authorizer
	AllowUnsanitisedVideo bool
	// Replicas holds read-only copies of other regions' registries.
	Replicas ReplicaStore
	// Inventory is the stream inventory.
	Inventory *Inventory

	callers callers
}

func (a *API) Handler() *http.ServeMux {
	mux := http.NewServeMux()
	for _, r := range a.Routes() {
		mux.HandleFunc(r.Method+" "+r.Path, r.Handler)
	}
	return mux
}

// Route is one endpoint. The OpenAPI contract (contracts/openapi/registry.yaml) must document every route, with
// the permission it checks.
type Route struct {
	Method     string
	Path       string
	Permission string
	Handler    http.HandlerFunc
}

// Routes lists the endpoints. Handler is built from this list, so the list and the server cannot drift. Reads
// (registry.network.read) are open to anyone signed in and filtered per object.
func (a *API) Routes() []Route {
	const read = "registry.network.read"
	return append([]Route{
		{Method: "GET", Path: "/v1/network", Permission: read, Handler: a.read(a.getNetwork)},
		{Method: "POST", Path: "/v1/volcanoes", Permission: "registry.volcanoes.create", Handler: a.write(a.createVolcano)},
		{Method: "PATCH", Path: "/v1/volcanoes/{id}", Permission: "registry.volcanoes.update", Handler: a.write(a.updateVolcano)},
		{Method: "POST", Path: "/v1/networks", Permission: "registry.networks.create", Handler: a.write(a.createNetwork)},
		{Method: "PATCH", Path: "/v1/networks/{id}", Permission: "registry.networks.update", Handler: a.write(a.updateNetwork)},
		{Method: "POST", Path: "/v1/sites", Permission: "registry.sites.create", Handler: a.write(a.createSite)},
		{Method: "PATCH", Path: "/v1/sites/{id}", Permission: "registry.sites.update", Handler: a.write(a.updateSite)},
		{Method: "DELETE", Path: "/v1/sites/{id}", Permission: "registry.sites.delete", Handler: a.write(a.deleteSite)},
		{Method: "POST", Path: "/v1/sites/{id}/retire", Permission: "registry.sites.update", Handler: a.write(a.retireSite)},
		{Method: "POST", Path: "/v1/sites/{id}/restore", Permission: "registry.sites.update", Handler: a.write(a.restoreSite)},
		{Method: "POST", Path: "/v1/links", Permission: "registry.links.create", Handler: a.write(a.createLink)},
		{Method: "PATCH", Path: "/v1/links/{id}", Permission: "registry.links.update", Handler: a.write(a.updateLink)},
		{Method: "DELETE", Path: "/v1/links/{id}", Permission: "registry.links.delete", Handler: a.write(a.removeLink)},
		{Method: "POST", Path: "/v1/acquisitions", Permission: "registry.acquisitions.create", Handler: a.write(a.createAcquisition)},
		{Method: "PATCH", Path: "/v1/acquisitions/{id}", Permission: "registry.acquisitions.update", Handler: a.write(a.updateAcquisition)},
		{Method: "DELETE", Path: "/v1/acquisitions/{id}", Permission: "registry.acquisitions.delete", Handler: a.write(a.deleteAcquisition)},
		{Method: "POST", Path: "/v1/gateways", Permission: "registry.gateways.create", Handler: a.write(a.createGateway)},
		{Method: "PATCH", Path: "/v1/gateways/{id}", Permission: "registry.gateways.update", Handler: a.write(a.updateGateway)},
		{Method: "DELETE", Path: "/v1/gateways/{id}", Permission: "registry.gateways.delete", Handler: a.write(a.deleteGateway)},
		{Method: "PUT", Path: "/v1/gateways/{id}/sources/{source}", Permission: "registry.gateways.update", Handler: a.write(a.putGatewaySource)},
		{Method: "DELETE", Path: "/v1/gateways/{id}/sources/{source}", Permission: "registry.gateways.update", Handler: a.write(a.deleteGatewaySource)},
		{Method: "POST", Path: "/v1/instruments", Permission: "registry.instruments.create", Handler: a.write(a.createInstrument)},
		{Method: "POST", Path: "/v1/assets", Permission: "registry.assets.create", Handler: a.write(a.createAsset)},
		{Method: "POST", Path: "/v1/assets/{id}/transitions", Permission: "registry.assets.update", Handler: a.write(a.transitionAsset)},
		{Method: "GET", Path: "/v1/objects/{type}/{id}/events", Permission: read, Handler: a.read(a.objectEvents)},
		{Method: "POST", Path: "/v1/objects/{type}/{id}/events", Permission: "registry.records.write", Handler: a.write(a.addEvent)},
		{Method: "POST", Path: "/v1/attachments", Permission: "registry.records.write", Handler: a.write(a.uploadAttachment)},
		{Method: "GET", Path: "/v1/attachments/{id}", Permission: read, Handler: a.read(a.attachmentMeta)},
		{Method: "GET", Path: "/v1/attachments/{id}/content", Permission: read, Handler: a.read(a.attachmentContent)},
		{Method: "DELETE", Path: "/v1/attachments/{id}", Permission: "registry.records.write", Handler: a.write(a.removeAttachment)},
		{Method: "PATCH", Path: "/v1/assets/{id}", Permission: "registry.assets.update", Handler: a.write(a.updateAsset)},
		{Method: "DELETE", Path: "/v1/assets/{id}", Permission: "registry.assets.delete", Handler: a.write(a.deleteAsset)},
		{Method: "POST", Path: "/v1/datasets", Permission: "registry.datasets.create", Handler: a.write(a.createDataset)},
		{Method: "POST", Path: "/v1/manual-observations", Permission: "registry.records.write", Handler: a.write(a.createManual)},
		{Method: "GET", Path: "/v1/regions", Permission: "registry.replicas.read", Handler: a.write(a.regions)},
		{Method: "GET", Path: "/v1/regions/{region}/objects", Permission: "registry.replicas.read", Handler: a.write(a.regionObjects)},
		{Method: "GET", Path: "/v1/changes", Permission: read, Handler: a.read(a.changes)},
		{Method: "GET", Path: "/v1/changes/verify", Permission: "registry.changes.verify", Handler: a.write(a.verify)},
	}, a.inventoryRoutes()...)
}

type handler func(w http.ResponseWriter, r *http.Request, who auth.Token, c Caller)

type writeHandler func(w http.ResponseWriter, r *http.Request, who auth.Token)

// read authenticates the caller and passes on what it may see.
func (a *API) read(h handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		t, ok := a.Auth.Require(w, r, func(auth.Token) bool { return true })
		if !ok {
			return
		}
		c, err := a.callerFor(r.Context(), t)
		if err != nil {
			writeErr(w, http.StatusServiceUnavailable, "authorization unavailable")
			return
		}
		h(w, r, t, c)
	}
}

// write authenticates the caller; the handler checks its permission on the objects the request names.
func (a *API) write(h writeHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		t, ok := a.Auth.Require(w, r, func(auth.Token) bool { return true })
		if !ok {
			return
		}
		h(w, r, t)
	}
}

// doc returns the current document, writing 500 when it cannot be read.
func (a *API) doc(w http.ResponseWriter) (*wire.NetworkDocument, bool) {
	d, err := a.Store.Snapshot()
	if err != nil {
		fail(w, err)
		return nil, false
	}
	return d, true
}

func (a *API) getNetwork(w http.ResponseWriter, r *http.Request, _ auth.Token, c Caller) {
	doc, err := a.Store.Snapshot()
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, Visible(doc, c))
}

type siteBody struct {
	Kind           string         `json:"kind"`
	Name           string         `json:"display_name"`
	Roles          []string       `json:"roles"`
	ParentID       string         `json:"parent_id"`
	OwnerUnitID    string         `json:"owner_unit_id"`
	Monitors       []string       `json:"monitors"`
	NetworkCode    string         `json:"network_code"`
	Code           string         `json:"code"`
	Disciplines    []string       `json:"disciplines"`
	Lon            float64        `json:"lon"`
	Lat            float64        `json:"lat"`
	ElevationM     float64        `json:"elevation_m"`
	X              float64        `json:"x"`
	Y              float64        `json:"y"`
	Plan           *wire.RoomPlan `json:"plan"`
	Classification string         `json:"classification"`
	PlannedOnly    bool           `json:"planned_only"`
}

func (a *API) createSite(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b siteBody
	if !decode(w, r, &b) {
		return
	}
	d, ok := a.doc(w)
	if !ok || !a.allow(w, r, who, "registry.sites.create", siteParents(d, b.Kind, b.ParentID, b.Monitors)...) {
		return
	}
	site, err := a.Store.CreateSite(who.Subject, SiteInput{
		Kind: b.Kind, Name: b.Name, Roles: b.Roles, ParentID: b.ParentID, OwnerUnitID: b.OwnerUnitID,
		Monitors: b.Monitors, NetworkCode: b.NetworkCode, Code: b.Code, Disciplines: b.Disciplines,
		Lon: b.Lon, Lat: b.Lat, ElevationM: b.ElevationM, X: b.X, Y: b.Y, Plan: b.Plan,
		Classification: classOr(b.Classification, wire.ClassRestricted), PlannedOnly: b.PlannedOnly,
	})
	respond(w, http.StatusCreated, site, err)
}

type sitePatchBody struct {
	Name           *string   `json:"display_name"`
	Roles          *[]string `json:"roles"`
	Disciplines    *[]string `json:"disciplines"`
	Monitors       *[]string `json:"monitors"`
	Lon            *float64  `json:"lon"`
	Lat            *float64  `json:"lat"`
	ElevationM     *float64  `json:"elevation_m"`
	Classification *string   `json:"classification"`
	PlannedOnly    *bool     `json:"planned_only"`
}

func (a *API) updateSite(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b sitePatchBody
	if !decode(w, r, &b) {
		return
	}
	d, ok := a.doc(w)
	if !ok || !a.allowOn(w, r, who, "registry.sites.update", "site", r.PathValue("id")) {
		return
	}
	if s := findSite(d, r.PathValue("id")); s != nil && b.Monitors != nil && s.Kind != wire.SiteRoom &&
		!a.allow(w, r, who, "registry.sites.create", siteParents(d, s.Kind, "", *b.Monitors)...) {
		return
	}
	var cls *wire.Classification
	if b.Classification != nil {
		c := wire.Classification(*b.Classification)
		if !validClass(c) {
			writeErr(w, http.StatusBadRequest, "unknown classification")
			return
		}
		cls = &c
	}
	site, err := a.Store.UpdateSite(who.Subject, r.PathValue("id"), SitePatch{
		Name: b.Name, Roles: b.Roles, Disciplines: b.Disciplines, Monitors: b.Monitors,
		Lon: b.Lon, Lat: b.Lat, ElevationM: b.ElevationM, Classification: cls, PlannedOnly: b.PlannedOnly,
	})
	respond(w, http.StatusOK, site, err)
}

type instrumentBody struct {
	SiteID string `json:"site_id"`
	Kind   string `json:"kind"`
	Model  string `json:"model"`
	Serial string `json:"serial"`
}

func (a *API) createInstrument(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b instrumentBody
	if !decode(w, r, &b) {
		return
	}
	if !a.allowOn(w, r, who, "registry.instruments.create", "site", b.SiteID) {
		return
	}
	ins, err := a.Store.CreateInstrument(who.Subject, InstrumentInput{SiteID: b.SiteID, Kind: b.Kind, Model: b.Model, Serial: b.Serial})
	respond(w, http.StatusCreated, ins, err)
}

type assetBody struct {
	AssetTag string  `json:"asset_tag"`
	Kind     string  `json:"kind"`
	Model    string  `json:"model"`
	Serial   string  `json:"serial"`
	SiteID   string  `json:"site_id"`
	X        float64 `json:"x"`
	Y        float64 `json:"y"`
	Store    string  `json:"store"`
	OS       string  `json:"os"`
}

func (a *API) createAsset(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b assetBody
	if !decode(w, r, &b) {
		return
	}
	if !a.allowOn(w, r, who, "registry.assets.create", "site", b.SiteID) {
		return
	}
	asset, err := a.Store.CreateAsset(who.Subject, AssetInput{
		AssetTag: b.AssetTag, Kind: b.Kind, Model: b.Model, Serial: b.Serial,
		SiteID: b.SiteID, X: b.X, Y: b.Y, Store: b.Store, OS: b.OS,
	})
	respond(w, http.StatusCreated, asset, err)
}

type assetPatchBody struct {
	Model  *string `json:"model"`
	Serial *string `json:"serial"`
	OS     *string `json:"os"`
}

func (a *API) updateAsset(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b assetPatchBody
	if !decode(w, r, &b) {
		return
	}
	if !a.allowOn(w, r, who, "registry.assets.update", "asset", r.PathValue("id")) {
		return
	}
	asset, err := a.Store.UpdateAsset(who.Subject, r.PathValue("id"), AssetPatch{Model: b.Model, Serial: b.Serial, OS: b.OS})
	respond(w, http.StatusOK, asset, err)
}

type transitionBody struct {
	To     string  `json:"to"`
	SiteID string  `json:"site_id"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Store  string  `json:"store"`
	Note   string  `json:"note"`
}

func (a *API) transitionAsset(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b transitionBody
	if !decode(w, r, &b) {
		return
	}
	d, ok := a.doc(w)
	if !ok || !a.allowOn(w, r, who, "registry.assets.update", "asset", r.PathValue("id")) {
		return
	}
	if b.SiteID != "" && !a.allow(w, r, who, "registry.assets.create", existing(d, "site", b.SiteID)) {
		return
	}
	asset, err := a.Store.TransitionAsset(who.Subject, r.PathValue("id"), Transition{
		To: b.To, SiteID: b.SiteID, X: b.X, Y: b.Y, Store: b.Store, Note: b.Note,
	})
	respond(w, http.StatusOK, asset, err)
}

type reasonBody struct {
	Reason string `json:"reason"`
}

func (a *API) removeAttachment(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b reasonBody
	if !decode(w, r, &b) {
		return
	}
	d, ok := a.doc(w)
	if !ok {
		return
	}
	target := resname.Platform
	for _, at := range d.Attachments {
		if at.ID == r.PathValue("id") {
			target = existing(d, at.ObjectType, at.ObjectID)
		}
	}
	if !a.allow(w, r, who, "registry.records.write", target) {
		return
	}
	if err := a.Store.RemoveAttachment(who.Subject, r.PathValue("id"), b.Reason); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) deleteAsset(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b reasonBody
	if !decode(w, r, &b) {
		return
	}
	if !a.allowOn(w, r, who, "registry.assets.delete", "asset", r.PathValue("id")) {
		return
	}
	if err := a.Store.DeleteAsset(who.Subject, r.PathValue("id"), b.Reason); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) objectEvents(w http.ResponseWriter, r *http.Request, _ auth.Token, c Caller) {
	typ, id := r.PathValue("type"), r.PathValue("id")
	doc, err := a.Store.Snapshot()
	if err != nil {
		fail(w, err)
		return
	}
	if !objectVisible(doc, c, typ, id) {
		writeErr(w, http.StatusNotFound, "not found")
		return
	}
	out := []wire.ObjectEvent{}
	for i := len(doc.Events) - 1; i >= 0; i-- {
		if doc.Events[i].ObjectType == typ && doc.Events[i].ObjectID == id {
			out = append(out, doc.Events[i])
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": out})
}

type eventBody struct {
	Kind          string     `json:"kind"`
	Summary       string     `json:"summary"`
	Detail        string     `json:"detail"`
	AttachmentIDs []string   `json:"attachment_ids"`
	Corrects      string     `json:"corrects"`
	PerformedAt   *time.Time `json:"performed_at"`
	Concerns      string     `json:"concerns"`
	WorkType      string     `json:"work_type"`
	PerformedBy   string     `json:"performed_by"`
}

func (a *API) addEvent(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b eventBody
	if !decode(w, r, &b) {
		return
	}
	if !a.allowOn(w, r, who, "registry.records.write", r.PathValue("type"), r.PathValue("id")) {
		return
	}
	ev, err := a.Store.AddEvent(who.Subject, r.PathValue("type"), r.PathValue("id"), EventInput{
		Kind: b.Kind, Summary: b.Summary, Detail: b.Detail, AttachmentIDs: b.AttachmentIDs, Corrects: b.Corrects,
		PerformedAt: b.PerformedAt, Concerns: b.Concerns, WorkType: b.WorkType, PerformedBy: b.PerformedBy,
	})
	respond(w, http.StatusCreated, ev, err)
}

func (a *API) uploadAttachment(w http.ResponseWriter, r *http.Request, who auth.Token) {
	q := r.URL.Query()
	var captured *time.Time
	if s := q.Get("captured_at"); s != "" {
		t, err := time.Parse(time.RFC3339, s)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "captured_at must be RFC 3339")
			return
		}
		captured = &t
	}
	in := AttachmentInput{
		ObjectType: q.Get("object_type"), ObjectID: q.Get("object_id"), Kind: q.Get("kind"),
		Filename: q.Get("filename"), ContentType: r.Header.Get("Content-Type"), CapturedAt: captured,
		AllowUnsanitisedVideo: a.AllowUnsanitisedVideo,
	}
	if !a.allowOn(w, r, who, "registry.records.write", in.ObjectType, in.ObjectID) {
		return
	}
	// The body limit is generous; the per-kind limit is enforced by the store.
	r.Body = http.MaxBytesReader(w, r.Body, 2<<30+1)
	att, err := a.Store.AddAttachment(who.Subject, in, r.Body)
	respond(w, http.StatusCreated, att, err)
}

func (a *API) attachmentMeta(w http.ResponseWriter, r *http.Request, _ auth.Token, c Caller) {
	att, ok := a.visibleAttachment(w, r, c)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, att)
}

func (a *API) attachmentContent(w http.ResponseWriter, r *http.Request, _ auth.Token, c Caller) {
	att, ok := a.visibleAttachment(w, r, c)
	if !ok {
		return
	}
	if att.Classification == wire.ClassRestricted && att.SHA256 == "" {
		writeErr(w, http.StatusForbidden, "this file is restricted")
		return
	}
	f, err := a.Store.OpenBlob(r.Context(), att.SHA256)
	if errors.Is(err, ErrNotFound) {
		writeErr(w, http.StatusNotFound, "file content is missing")
		return
	}
	if err != nil {
		writeErr(w, http.StatusServiceUnavailable, "file storage unavailable")
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", att.ContentType)
	w.Header().Set("Content-Length", strconv.FormatInt(att.Size, 10))
	w.Header().Set("Content-Disposition", `attachment; filename="`+sanitiseName(att.Filename)+`"`)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-store")
	_, _ = io.Copy(w, f)
}

func (a *API) visibleAttachment(w http.ResponseWriter, r *http.Request, c Caller) (wire.Attachment, bool) {
	doc, err := a.Store.Snapshot()
	if err != nil {
		fail(w, err)
		return wire.Attachment{}, false
	}
	// Visible() blanks the content hash for callers who may not download a restricted file. The same copy
	// is used for metadata and for download, so the hash cannot leak through the metadata endpoint.
	for _, at := range Visible(doc, c).Attachments {
		if at.ID == r.PathValue("id") {
			return at, true
		}
	}
	writeErr(w, http.StatusNotFound, "not found")
	return wire.Attachment{}, false
}

type datasetBody struct {
	Kind            string    `json:"kind"`
	Title           string    `json:"title"`
	SiteID          string    `json:"site_id"`
	InstrumentID    string    `json:"instrument_id"`
	CapturedFrom    time.Time `json:"captured_from"`
	CapturedTo      time.Time `json:"captured_to"`
	ProcessingLevel string    `json:"processing_level"`
	DerivedFrom     []string  `json:"derived_from"`
	Processor       string    `json:"processor"`
	AttachmentIDs   []string  `json:"attachment_ids"`
	Notes           string    `json:"notes"`
}

func (a *API) createDataset(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b datasetBody
	if !decode(w, r, &b) {
		return
	}
	if !a.allowOn(w, r, who, "registry.datasets.create", "site", b.SiteID) {
		return
	}
	ds, err := a.Store.CreateDataset(who.Subject, DatasetInput{
		Kind: b.Kind, Title: b.Title, SiteID: b.SiteID, InstrumentID: b.InstrumentID,
		CapturedFrom: b.CapturedFrom, CapturedTo: b.CapturedTo, ProcessingLevel: b.ProcessingLevel,
		DerivedFrom: b.DerivedFrom, Processor: b.Processor, AttachmentIDs: b.AttachmentIDs, Notes: b.Notes,
	})
	respond(w, http.StatusCreated, ds, err)
}

type manualBody struct {
	SiteID             string    `json:"site_id"`
	ObservedFromSiteID string    `json:"observed_from_site_id"`
	Parameter          string    `json:"parameter"`
	Value              float64   `json:"value"`
	Unit               string    `json:"unit"`
	Method             string    `json:"method"`
	Observer           string    `json:"observer"`
	ObservedAt         time.Time `json:"observed_at"`
	Notes              string    `json:"notes"`
}

func (a *API) createManual(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b manualBody
	if !decode(w, r, &b) {
		return
	}
	if !a.allowOn(w, r, who, "registry.records.write", "site", b.SiteID) {
		return
	}
	m, err := a.Store.AddManualObservation(who.Subject, ManualInput{
		SiteID: b.SiteID, ObservedFromSiteID: b.ObservedFromSiteID, Parameter: b.Parameter, Value: b.Value, Unit: b.Unit, Method: b.Method,
		Observer: b.Observer, ObservedAt: b.ObservedAt, Notes: b.Notes,
	})
	respond(w, http.StatusCreated, m, err)
}

// changes serves one page of the change log, newest first: ?limit (1–500, default 100), ?offset, ?object_id,
// ?q (text in the summary, actor, object type or id), ?since (RFC 3339). The total counts every match.
func (a *API) changes(w http.ResponseWriter, r *http.Request, _ auth.Token, c Caller) {
	q := r.URL.Query()
	limit := 100
	if s := q.Get("limit"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n < 1 || n > 500 {
			writeErr(w, http.StatusBadRequest, "limit must be between 1 and 500")
			return
		}
		limit = n
	}
	offset := 0
	if s := q.Get("offset"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n < 0 {
			writeErr(w, http.StatusBadRequest, "offset must be zero or more")
			return
		}
		offset = n
	}
	var since time.Time
	if s := q.Get("since"); s != "" {
		t, err := time.Parse(time.RFC3339, s)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "since must be an RFC 3339 time")
			return
		}
		since = t
	}
	oid, text := q.Get("object_id"), strings.ToLower(strings.TrimSpace(q.Get("q")))
	doc, err := a.Store.Snapshot()
	if err != nil {
		fail(w, err)
		return
	}
	events := Visible(doc, c).Events
	out := []wire.ObjectEvent{}
	total := 0
	for i := len(events) - 1; i >= 0; i-- {
		e := events[i]
		if oid != "" && e.ObjectID != oid {
			continue
		}
		if !since.IsZero() && e.At.Before(since) {
			continue
		}
		if text != "" && !strings.Contains(strings.ToLower(e.Summary+" "+e.Actor+" "+e.ObjectType+" "+e.ObjectID+" "+e.Kind), text) {
			continue
		}
		if total >= offset && len(out) < limit {
			out = append(out, e)
		}
		total++
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": out, "total": total})
}

func (a *API) verify(w http.ResponseWriter, r *http.Request, who auth.Token) {
	if !a.allow(w, r, who, "registry.changes.verify", resname.Platform) {
		return
	}
	idx, err := a.Store.VerifyChain()
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"intact": false, "first_broken_index": idx, "detail": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"intact": true})
}

// objectVisible reports whether the caller may see an object of the change log.
func objectVisible(d *wire.NetworkDocument, c Caller, typ, id string) bool {
	v := Visible(d, c)
	has := func(n int, idAt func(int) string) bool {
		for i := 0; i < n; i++ {
			if idAt(i) == id {
				return true
			}
		}
		return false
	}
	switch typ {
	case "site":
		return has(len(v.Sites), func(i int) string { return v.Sites[i].ID })
	case "acquisition":
		return c.All || has(len(v.Acquisitions), func(i int) string { return v.Acquisitions[i].ID })
	case "gateway":
		return c.All || has(len(v.Gateways), func(i int) string { return v.Gateways[i].ID })
	case "asset":
		return has(len(v.Assets), func(i int) string { return v.Assets[i].ID })
	case "instrument":
		return has(len(v.Instruments), func(i int) string { return v.Instruments[i].ID })
	case "dataset":
		return has(len(v.Datasets), func(i int) string { return v.Datasets[i].ID })
	case "volcano":
		return has(len(v.Volcanoes), func(i int) string { return v.Volcanoes[i].ID })
	case "link":
		return c.All || has(len(v.Links), func(i int) string { return v.Links[i].ID })
	case "network":
		return c.All || has(len(v.Networks), func(i int) string { return v.Networks[i].ID })
	}
	return true
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON body")
		return false
	}
	return true
}

func respond(w http.ResponseWriter, status int, v any, err error) {
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, status, v)
}

// fail maps store errors to HTTP status codes. Store messages are written for the caller, so they pass through.
func fail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		writeErr(w, http.StatusNotFound, "not found")
	case errors.Is(err, ErrInvalid):
		writeErr(w, http.StatusBadRequest, strings.TrimPrefix(err.Error(), ErrInvalid.Error()+": "))
	case errors.Is(err, ErrUnsupported):
		writeErr(w, http.StatusUnprocessableEntity, strings.TrimPrefix(err.Error(), ErrUnsupported.Error()+": "))
	default:
		writeErr(w, http.StatusInternalServerError, "the change could not be saved")
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func classOr(s string, def wire.Classification) wire.Classification {
	if s == "" {
		return def
	}
	return wire.Classification(s)
}

func validClass(c wire.Classification) bool {
	return c == wire.ClassPublic || c == wire.ClassInternal || c == wire.ClassRestricted
}

// sanitiseName keeps a download name to safe characters, so it cannot inject headers.
func sanitiseName(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r == '"' || r == '\\' || r < 0x20 || r == 0x7f {
			b.WriteRune('_')
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

// replicaAccess allows region copies to precise_location_readers of the platform: a copy is served as its home
// region holds it, without redaction.
func (a *API) replicaAccess(w http.ResponseWriter, r *http.Request, who auth.Token) bool {
	if a.Replicas == nil {
		writeErr(w, http.StatusNotFound, "this registry follows no other regions")
		return false
	}
	return a.allow(w, r, who, "registry.replicas.read", resname.Platform)
}

func (a *API) regions(w http.ResponseWriter, r *http.Request, who auth.Token) {
	if !a.replicaAccess(w, r, who) {
		return
	}
	rs, err := a.Replicas.Regions(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	if rs == nil {
		rs = []RegionState{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"regions": rs})
}

func (a *API) regionObjects(w http.ResponseWriter, r *http.Request, who auth.Token) {
	if !a.replicaAccess(w, r, who) {
		return
	}
	objs, err := a.Replicas.Objects(r.Context(), r.PathValue("region"), r.URL.Query().Get("type"))
	if err != nil {
		fail(w, err)
		return
	}
	if objs == nil {
		objs = []ReplicaObject{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"objects": objs})
}
