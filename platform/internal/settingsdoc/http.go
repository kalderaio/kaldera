package settingsdoc

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"reflect"
	"sort"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/auth"
)

// ErrInvalid wraps a validation failure; its message is written for the person who made the change.
var ErrInvalid = errors.New("invalid settings")

func Invalid(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, a...))
}

// Handlers serve one Store over HTTP. The service routes to them after checking its own permissions, and passes
// the actor.
type Handlers struct {
	Store *Store
	// Kind names the documents in exports ("health.rules", "qc.tuning").
	Kind string
	// Validate checks a scope's document and returns it normalised. Scope names are checked by it too.
	Validate func(scope string, doc json.RawMessage) (json.RawMessage, error)
	// Audit records each change; version is the one written.
	Audit func(r *http.Request, actor, action, scope string, version int)
	// MaxBody bounds request bodies (default 1 MiB).
	MaxBody int64
}

func (h *Handlers) audit(r *http.Request, actor, action, scope string, version int) {
	if h.Audit != nil {
		h.Audit(r, actor, action, scope, version)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// WriteError maps the package's errors to the platform's codes.
func WriteError(w http.ResponseWriter, err error) {
	code, msg := apierr.Internal, "settings could not be read or saved"
	switch {
	case errors.Is(err, ErrInvalid):
		code, msg = apierr.InvalidRequest, err.Error()
	case errors.Is(err, ErrConflict):
		code, msg = apierr.EditConflict, err.Error()
	case errors.Is(err, ErrNotFound):
		code, msg = apierr.NotFound, err.Error()
	default:
		slog.Error("settings: storage", "request_id", w.Header().Get("X-Request-Id"), "err", err)
	}
	apierr.Write(w, code, msg)
}

func (h *Handlers) decode(w http.ResponseWriter, r *http.Request, v any) bool {
	max := h.MaxBody
	if max <= 0 {
		max = 1 << 20
	}
	r.Body = http.MaxBytesReader(w, r.Body, max)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		WriteError(w, Invalid("the body is not valid JSON: %v", err))
		return false
	}
	return true
}

func (h *Handlers) fresh(w http.ResponseWriter, r *http.Request) bool {
	if _, err := h.Store.Refresh(r.Context()); err != nil {
		WriteError(w, err)
		return false
	}
	return true
}

// List writes every scope's current document.
func (h *Handlers) List(w http.ResponseWriter, r *http.Request) {
	if !h.fresh(w, r) {
		return
	}
	out := []Entry{}
	cur := h.Store.Current()
	for _, s := range h.Store.Scopes() {
		out = append(out, cur[s])
	}
	writeJSON(w, http.StatusOK, map[string]any{"scopes": out})
}

// Get writes one scope's current document.
func (h *Handlers) Get(w http.ResponseWriter, r *http.Request, scope string) {
	if !h.fresh(w, r) {
		return
	}
	e, ok := h.Store.Get(scope)
	if !ok {
		WriteError(w, fmt.Errorf("%w: no settings for %s", ErrNotFound, scope))
		return
	}
	writeJSON(w, http.StatusOK, e)
}

// History writes a scope's versions, newest first.
func (h *Handlers) History(w http.ResponseWriter, r *http.Request, scope string) {
	vs, err := h.Store.History(r.Context(), scope)
	if err != nil {
		WriteError(w, err)
		return
	}
	if vs == nil {
		vs = []Entry{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"versions": vs})
}

type putBody struct {
	Version int             `json:"version"`
	Doc     json.RawMessage `json:"doc"`
	Note    string          `json:"note"`
}

// Put writes a scope's next version: {"version": the version edited, "doc": {...}, "note": "why"}. A null doc
// removes the scope.
func (h *Handlers) Put(w http.ResponseWriter, r *http.Request, actor, scope string) {
	var b putBody
	if !h.decode(w, r, &b) {
		return
	}
	doc, err := h.check(scope, b.Doc)
	if err != nil {
		WriteError(w, err)
		return
	}
	es, err := h.Store.Apply(r.Context(), []Change{{Scope: scope, Prev: b.Version, Doc: doc}}, actor, trim(b.Note))
	if err != nil {
		WriteError(w, err)
		return
	}
	action := "update settings"
	if doc == nil {
		action = "remove settings"
	}
	h.audit(r, actor, action, scope, es[0].Version)
	writeJSON(w, http.StatusOK, es[0])
}

func (h *Handlers) check(scope string, doc json.RawMessage) (json.RawMessage, error) {
	if len(doc) == 0 || string(doc) == "null" {
		if scope == "" {
			return nil, Invalid("scope is required")
		}
		return nil, nil
	}
	if h.Validate == nil {
		return Canonical(doc)
	}
	out, err := h.Validate(scope, doc)
	if err != nil {
		if !errors.Is(err, ErrInvalid) {
			err = fmt.Errorf("%w: %s: %v", ErrInvalid, scope, err)
		}
		return nil, err
	}
	return Canonical(out)
}

type rollbackBody struct {
	To      int    `json:"to"`
	Version int    `json:"version"`
	Note    string `json:"note"`
}

// Rollback writes an earlier version again as the next one: {"to": old version, "version": current version}.
func (h *Handlers) Rollback(w http.ResponseWriter, r *http.Request, actor, scope string) {
	var b rollbackBody
	if !h.decode(w, r, &b) {
		return
	}
	vs, err := h.Store.History(r.Context(), scope)
	if err != nil {
		WriteError(w, err)
		return
	}
	var old *Entry
	for i := range vs {
		if vs[i].Version == b.To {
			old = &vs[i]
		}
	}
	if old == nil {
		WriteError(w, fmt.Errorf("%w: %s has no version %d", ErrNotFound, scope, b.To))
		return
	}
	doc, err := h.check(scope, old.Doc)
	if err != nil {
		WriteError(w, err)
		return
	}
	note := trim(b.Note)
	if note == "" {
		note = "rollback to version " + strconv.Itoa(b.To)
	}
	es, err := h.Store.Apply(r.Context(), []Change{{Scope: scope, Prev: b.Version, Doc: doc}}, actor, note)
	if err != nil {
		WriteError(w, err)
		return
	}
	h.audit(r, actor, "roll back settings to version "+strconv.Itoa(b.To), scope, es[0].Version)
	writeJSON(w, http.StatusOK, es[0])
}

// Export is the portable form of a service's settings: every scope's current document.
type Export struct {
	Kind       string                     `json:"kind"`
	ExportedAt time.Time                  `json:"exported_at"`
	Scopes     map[string]json.RawMessage `json:"scopes"`
}

// Export writes every scope's current document as a JSON download.
func (h *Handlers) Export(w http.ResponseWriter, r *http.Request) {
	if !h.fresh(w, r) {
		return
	}
	ex := Export{Kind: h.Kind, ExportedAt: time.Now().UTC(), Scopes: map[string]json.RawMessage{}}
	for s, e := range h.Store.Current() {
		ex.Scopes[s] = e.Doc
	}
	w.Header().Set("Content-Disposition", `attachment; filename="`+h.Kind+`.json"`)
	b, _ := json.MarshalIndent(ex, "", "  ")
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(append(b, '\n'))
}

// ScopeDiff is what an import does to one scope.
type ScopeDiff struct {
	Scope   string       `json:"scope"`
	Status  string       `json:"status"` // added, changed, unchanged
	Version int          `json:"version"`
	Changes []PathChange `json:"changes,omitempty"`
}

// Import reads an export and writes the scopes it holds that differ, all in one transaction; scopes the file does
// not name are kept. ?dry_run=true only reports the differences.
func (h *Handlers) Import(w http.ResponseWriter, r *http.Request, actor string) {
	var ex Export
	if !h.decode(w, r, &ex) {
		return
	}
	if ex.Kind != h.Kind {
		WriteError(w, Invalid("this file holds %q, not %q", ex.Kind, h.Kind))
		return
	}
	if !h.fresh(w, r) {
		return
	}
	cur := h.Store.Current()
	scopes := make([]string, 0, len(ex.Scopes))
	for s := range ex.Scopes {
		scopes = append(scopes, s)
	}
	sort.Strings(scopes)
	diffs := []ScopeDiff{}
	var changes []Change
	for _, s := range scopes {
		doc, err := h.check(s, ex.Scopes[s])
		if err != nil {
			WriteError(w, err)
			return
		}
		if doc == nil {
			WriteError(w, Invalid("%s: an import cannot remove a scope", s))
			return
		}
		old, had := cur[s]
		d := ScopeDiff{Scope: s, Version: old.Version}
		switch {
		case !had:
			d.Status = "added"
		default:
			d.Changes = Diff(old.Doc, doc)
			d.Status = "changed"
			if len(d.Changes) == 0 {
				d.Status = "unchanged"
			}
		}
		diffs = append(diffs, d)
		if d.Status != "unchanged" {
			changes = append(changes, Change{Scope: s, Prev: old.Version, Doc: doc})
		}
	}
	if r.URL.Query().Get("dry_run") == "true" || len(changes) == 0 {
		audittrail.Unchanged(r.Context())
		writeJSON(w, http.StatusOK, map[string]any{"applied": false, "scopes": diffs})
		return
	}
	es, err := h.Store.Apply(r.Context(), changes, actor, "import")
	if err != nil {
		WriteError(w, err)
		return
	}
	for _, e := range es {
		h.audit(r, actor, "import settings", e.Scope, e.Version)
	}
	writeJSON(w, http.StatusOK, map[string]any{"applied": true, "scopes": diffs})
}

// PathChange is one difference between two documents, at a JSON path such as "thresholds.lag_seconds" or
// "canaries[2].sid".
type PathChange struct {
	Path string `json:"path"`
	Old  any    `json:"old"`
	New  any    `json:"new"`
}

// Diff lists where two JSON documents differ, at most 500 places.
func Diff(a, b json.RawMessage) []PathChange {
	var x, y any
	_ = json.Unmarshal(a, &x)
	_ = json.Unmarshal(b, &y)
	var out []PathChange
	diff("", x, y, &out)
	return out
}

func diff(path string, a, b any, out *[]PathChange) {
	if len(*out) >= 500 {
		return
	}
	am, aok := a.(map[string]any)
	bm, bok := b.(map[string]any)
	if aok && bok {
		keys := map[string]bool{}
		for k := range am {
			keys[k] = true
		}
		for k := range bm {
			keys[k] = true
		}
		sorted := make([]string, 0, len(keys))
		for k := range keys {
			sorted = append(sorted, k)
		}
		sort.Strings(sorted)
		for _, k := range sorted {
			p := k
			if path != "" {
				p = path + "." + k
			}
			diff(p, am[k], bm[k], out)
		}
		return
	}
	al, aok := a.([]any)
	bl, bok := b.([]any)
	if aok && bok {
		n := max(len(al), len(bl))
		for i := 0; i < n; i++ {
			var x, y any
			if i < len(al) {
				x = al[i]
			}
			if i < len(bl) {
				y = bl[i]
			}
			diff(fmt.Sprintf("%s[%d]", path, i), x, y, out)
		}
		return
	}
	if !reflect.DeepEqual(a, b) {
		*out = append(*out, PathChange{Path: path, Old: a, New: b})
	}
}

func trim(s string) string {
	r := []rune(s)
	if len(r) > 500 {
		r = r[:500]
	}
	return string(r)
}

// Mount routes the handlers under prefix (e.g. /v1/settings). allow checks the caller holds perm and returns who
// they are; it writes the refusal itself.
func (h *Handlers) Mount(mux *http.ServeMux, prefix, readPerm, updatePerm string, allow func(w http.ResponseWriter, r *http.Request, perm string) (string, bool)) {
	read := func(fn func(w http.ResponseWriter, r *http.Request, actor string)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if actor, ok := allow(w, r, readPerm); ok {
				fn(w, r, actor)
			}
		}
	}
	update := func(fn func(w http.ResponseWriter, r *http.Request, actor string)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if actor, ok := allow(w, r, updatePerm); ok {
				fn(w, r, actor)
			}
		}
	}
	mux.HandleFunc("GET "+prefix, read(func(w http.ResponseWriter, r *http.Request, _ string) { h.List(w, r) }))
	mux.HandleFunc("GET "+prefix+"/export", read(func(w http.ResponseWriter, r *http.Request, _ string) { h.Export(w, r) }))
	mux.HandleFunc("GET "+prefix+"/{scope}", read(func(w http.ResponseWriter, r *http.Request, _ string) { h.Get(w, r, r.PathValue("scope")) }))
	mux.HandleFunc("GET "+prefix+"/{scope}/history", read(func(w http.ResponseWriter, r *http.Request, _ string) { h.History(w, r, r.PathValue("scope")) }))
	mux.HandleFunc("POST "+prefix+"/import", update(func(w http.ResponseWriter, r *http.Request, a string) { h.Import(w, r, a) }))
	mux.HandleFunc("PUT "+prefix+"/{scope}", update(func(w http.ResponseWriter, r *http.Request, a string) { h.Put(w, r, a, r.PathValue("scope")) }))
	mux.HandleFunc("POST "+prefix+"/{scope}/rollback", update(func(w http.ResponseWriter, r *http.Request, a string) { h.Rollback(w, r, a, r.PathValue("scope")) }))
}

// AuditLog is the usual Audit: one structured log line per change, marked audit=true.
func AuditLog(service, name string) func(r *http.Request, actor, action, scope string, version int) {
	return func(r *http.Request, actor, action, scope string, version int) {
		audittrail.Describe(r.Context(), name+"/"+scope, "version", version)
		slog.Info(service+": "+action, append(append([]any{"audit", true, "name", name + "/" + scope}, auth.AuditWho(actor, auth.RequestVia(r))...), "version", version)...)
	}
}
