package registry

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/fdsnws"
	"github.com/openkaldera/kaldera/platform/internal/federate"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

// The stream inventory: networks, stations and stream epochs by FDSN Source Identifier, which ingest, the data API,
// FDSN web services, QC and health follow. Each FDSN network is one versioned document (scope: its code). A
// national region also keeps every other region's stations, one document per region (scope: region:<id>), written
// by federate and merged under its own.

const (
	permInventoryRead   = "registry.inventory.read"
	permInventoryUpdate = "registry.inventory.update"
	regionScope         = "region:"
	inventoryKind       = "registry.inventory"
	maxImportBytes      = 64 << 20
)

// Inventory serves the stream inventory from its own versioned store.
type Inventory struct {
	Store *settingsdoc.Store
	docs  *settingsdoc.Handlers
}

func NewInventory(store *settingsdoc.Store) *Inventory {
	inv := &Inventory{Store: store}
	inv.docs = &settingsdoc.Handlers{Store: store, Kind: inventoryKind, Validate: validateInventoryScope, MaxBody: maxImportBytes,
		Audit: func(r *http.Request, actor, action, scope string, version int) {
			slog.Info("registry: "+action, append(append([]any{"audit", true, "name", "inventory/" + scope}, auth.AuditWho(actor, auth.RequestVia(r))...), "version", version)...)
		}}
	return inv
}

// Seed writes the seed file's networks when the store holds none.
func (inv *Inventory) Seed(r io.Reader) (bool, error) {
	var seed inventory.Inventory
	if err := json.NewDecoder(r).Decode(&seed); err != nil {
		return false, fmt.Errorf("inventory seed: %w", err)
	}
	if err := seed.Check(); err != nil {
		return false, fmt.Errorf("inventory seed: %w", err)
	}
	docs := map[string]json.RawMessage{}
	for _, n := range seed.Networks {
		if _, dup := docs[n.Code]; dup {
			return false, fmt.Errorf("inventory seed: network %s appears twice", n.Code)
		}
		b, err := json.Marshal(n)
		if err != nil {
			return false, err
		}
		docs[n.Code] = b
	}
	ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
	defer cancel()
	return inv.Store.Seed(ctx, docs, "seed")
}

func validateInventoryScope(scope string, doc json.RawMessage) (json.RawMessage, error) {
	if region, ok := strings.CutPrefix(scope, regionScope); ok {
		if !validRegion(region) {
			return nil, settingsdoc.Invalid("%q is not a region id", region)
		}
		var ri inventory.Inventory
		if err := settingsdoc.Decode(doc, &ri); err != nil {
			return nil, settingsdoc.Invalid("%s: %v", scope, err)
		}
		for i := range ri.Networks {
			for j := range ri.Networks[i].Stations {
				ri.Networks[i].Stations[j].HomeRegion = region
			}
		}
		if err := ri.Check(); err != nil {
			return nil, settingsdoc.Invalid("%s: %v", scope, err)
		}
		ri.Source = ""
		return json.Marshal(ri)
	}
	var n inventory.Network
	if err := settingsdoc.Decode(doc, &n); err != nil {
		return nil, settingsdoc.Invalid("network %s: %v", scope, err)
	}
	if n.Code != scope {
		return nil, settingsdoc.Invalid("network code %q does not match %q", n.Code, scope)
	}
	for _, s := range n.Stations {
		if s.HomeRegion != "" {
			return nil, settingsdoc.Invalid("station %s.%s belongs to region %s; federated stations are kept per region", n.Code, s.Code, s.HomeRegion)
		}
	}
	if err := (&inventory.Inventory{Networks: []inventory.Network{n}}).Check(); err != nil {
		return nil, settingsdoc.Invalid("%v", err)
	}
	return json.Marshal(n)
}

func validRegion(s string) bool {
	if s == "" || len(s) > 32 {
		return false
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-') {
			return false
		}
	}
	return true
}

// Assemble returns the whole inventory: this region's networks, with every other region's stations merged under
// them (a station this region owns is never replaced).
func Assemble(cur map[string]settingsdoc.Entry) (*inventory.Inventory, []string) {
	base := &inventory.Inventory{Source: "kaldera registry", Networks: []inventory.Network{}}
	fetched := map[string]*inventory.Inventory{}
	var regions []string
	scopes := make([]string, 0, len(cur))
	for s := range cur {
		scopes = append(scopes, s)
	}
	sort.Strings(scopes)
	for _, s := range scopes {
		e := cur[s]
		if region, ok := strings.CutPrefix(s, regionScope); ok {
			var ri inventory.Inventory
			if json.Unmarshal(e.Doc, &ri) == nil {
				fetched[region] = &ri
				regions = append(regions, region)
			}
			continue
		}
		var n inventory.Network
		if json.Unmarshal(e.Doc, &n) == nil {
			base.Networks = append(base.Networks, n)
		}
	}
	if len(regions) == 0 {
		return base, nil
	}
	merged, warnings := federate.Merge(base, fetched, nil, regions)
	merged.Source = base.Source
	return merged, warnings
}

func (a *API) inventoryRoutes() []Route {
	return []Route{
		{Method: "GET", Path: "/v1/inventory", Permission: permInventoryRead, Handler: a.inventoryAuth(permInventoryRead, a.getInventory)},
		{Method: "GET", Path: "/v1/inventory/export", Permission: permInventoryRead, Handler: a.inventoryAuth(permInventoryRead, a.exportInventory)},
		{Method: "GET", Path: "/v1/inventory/networks/{code}/history", Permission: permInventoryRead, Handler: a.inventoryAuth(permInventoryRead, a.inventoryHistory)},
		{Method: "PUT", Path: "/v1/inventory/networks/{code}", Permission: permInventoryUpdate, Handler: a.inventoryAuth(permInventoryUpdate, a.putInventoryNetwork)},
		{Method: "POST", Path: "/v1/inventory/networks/{code}/rollback", Permission: permInventoryUpdate, Handler: a.inventoryAuth(permInventoryUpdate, a.rollbackInventory)},
		{Method: "PUT", Path: "/v1/inventory/regions/{region}", Permission: permInventoryUpdate, Handler: a.inventoryAuth(permInventoryUpdate, a.putInventoryRegion)},
		{Method: "POST", Path: "/v1/inventory/import", Permission: permInventoryUpdate, Handler: a.inventoryAuth(permInventoryUpdate, a.importInventory)},
	}
}

func (a *API) inventoryAuth(perm string, h writeHandler) http.HandlerFunc {
	return a.write(func(w http.ResponseWriter, r *http.Request, who auth.Token) {
		if a.allow(w, r, who, perm, resname.Platform) {
			h(w, r, who)
		}
	})
}

func (a *API) getInventory(w http.ResponseWriter, r *http.Request, _ auth.Token) {
	if _, err := a.Inventory.Store.Refresh(r.Context()); err != nil {
		settingsdoc.WriteError(w, err)
		return
	}
	etag := `"` + strconv.FormatInt(a.Inventory.Store.Stamp(), 10) + `"`
	w.Header().Set("ETag", etag)
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	cur := a.Inventory.Store.Current()
	inv, _ := Assemble(cur)
	type networkVersion struct {
		Code      string    `json:"code"`
		Version   int       `json:"version"`
		UpdatedBy string    `json:"updated_by"`
		UpdatedAt time.Time `json:"updated_at"`
		Note      string    `json:"note,omitempty"`
	}
	versions := []networkVersion{}
	for _, s := range a.Inventory.Store.Scopes() {
		e := cur[s]
		versions = append(versions, networkVersion{Code: s, Version: e.Version, UpdatedBy: e.UpdatedBy, UpdatedAt: e.UpdatedAt, Note: e.Note})
	}
	writeJSON(w, http.StatusOK, struct {
		*inventory.Inventory
		Versions []networkVersion `json:"versions"`
	}{inv, versions})
}

func (a *API) exportInventory(w http.ResponseWriter, r *http.Request, _ auth.Token) {
	a.Inventory.docs.Export(w, r)
}

func (a *API) inventoryHistory(w http.ResponseWriter, r *http.Request, _ auth.Token) {
	a.Inventory.docs.History(w, r, r.PathValue("code"))
}

func (a *API) putInventoryNetwork(w http.ResponseWriter, r *http.Request, who auth.Token) {
	a.Inventory.docs.Put(w, r, who.Subject, r.PathValue("code"))
}

func (a *API) rollbackInventory(w http.ResponseWriter, r *http.Request, who auth.Token) {
	a.Inventory.docs.Rollback(w, r, who.Subject, r.PathValue("code"))
}

// putInventoryRegion replaces a region's federated stations: {"networks": [...]}. Written only when they changed.
func (a *API) putInventoryRegion(w http.ResponseWriter, r *http.Request, who auth.Token) {
	scope := regionScope + r.PathValue("region")
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxImportBytes))
	if err != nil {
		settingsdoc.WriteError(w, settingsdoc.Invalid("body too large or unreadable"))
		return
	}
	doc, err := validateInventoryScope(scope, body)
	if err != nil {
		settingsdoc.WriteError(w, err)
		return
	}
	if _, err := a.Inventory.Store.Refresh(r.Context()); err != nil {
		settingsdoc.WriteError(w, err)
		return
	}
	cur, had := a.Inventory.Store.Get(scope)
	if had && len(settingsdoc.Diff(cur.Doc, doc)) == 0 {
		writeJSON(w, http.StatusOK, cur)
		return
	}
	es, err := a.Inventory.Store.Apply(r.Context(), []settingsdoc.Change{{Scope: scope, Prev: cur.Version, Doc: doc}}, who.Subject, "federate")
	if err != nil {
		settingsdoc.WriteError(w, err)
		return
	}
	slog.Info("registry: federated inventory", "audit", true, "name", "inventory/"+scope, "by", who.Subject, "version", es[0].Version)
	writeJSON(w, http.StatusOK, es[0])
}

// EpochDiff is one stream epoch an import adds, removes or changes.
type EpochDiff struct {
	SID     string            `json:"sid"`
	Station string            `json:"station"`
	Start   *time.Time        `json:"start,omitempty"`
	Status  string            `json:"status"` // added, removed, changed
	Fields  []string          `json:"fields,omitempty"`
	Old     *inventory.Stream `json:"old,omitempty"`
	New     *inventory.Stream `json:"new,omitempty"`
}

// StationDiff is a station epoch whose own fields (name, coordinates, epoch) an import adds, removes or changes.
type StationDiff struct {
	Code   string     `json:"code"`
	Start  *time.Time `json:"start,omitempty"`
	Status string     `json:"status"`
	Fields []string   `json:"fields,omitempty"`
}

// NetworkDiff is what an import does to one network.
type NetworkDiff struct {
	Code     string        `json:"code"`
	Status   string        `json:"status"` // added, changed, unchanged
	Version  int           `json:"version"`
	Stations []StationDiff `json:"stations"`
	Epochs   []EpochDiff   `json:"epochs"`
}

// importInventory reads a SeisComP inventory (?format=seiscomp), FDSN StationXML (stationxml) or the inventory's
// own JSON (json) and replaces the networks it holds; other networks are kept. ?dry_run=true only reports the
// differences, epoch by epoch.
func (a *API) importInventory(w http.ResponseWriter, r *http.Request, who auth.Token) {
	q := r.URL.Query()
	format, name := q.Get("format"), q.Get("name")
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxImportBytes))
	if err != nil {
		settingsdoc.WriteError(w, settingsdoc.Invalid("the file is larger than 64 MiB or could not be read"))
		return
	}
	var parsed *inventory.Inventory
	var warnings []string
	switch format {
	case "seiscomp":
		parsed, err = inventory.ImportSeisComP(bytes.NewReader(data), name)
		if parsed != nil {
			warnings = parsed.Warnings
		}
	case "stationxml":
		parsed, warnings, err = fdsnws.ImportStationXML(bytes.NewReader(data), name)
	case "json":
		parsed = &inventory.Inventory{}
		err = json.Unmarshal(data, parsed)
		if err == nil {
			err = parsed.Check()
		}
	case "export":
		parsed, warnings, err = fromExport(data)
	default:
		settingsdoc.WriteError(w, settingsdoc.Invalid("format must be seiscomp, stationxml, json or export"))
		return
	}
	if err != nil {
		settingsdoc.WriteError(w, settingsdoc.Invalid("%v", err))
		return
	}
	if len(parsed.Networks) == 0 {
		settingsdoc.WriteError(w, settingsdoc.Invalid("the file holds no network"))
		return
	}
	if _, err := a.Inventory.Store.Refresh(r.Context()); err != nil {
		settingsdoc.WriteError(w, err)
		return
	}
	cur := a.Inventory.Store.Current()
	seen := map[string]bool{}
	diffs := []NetworkDiff{}
	var changes []settingsdoc.Change
	for _, n := range parsed.Networks {
		if seen[n.Code] {
			settingsdoc.WriteError(w, settingsdoc.Invalid("network %s appears twice in the file; import its epochs as one network", n.Code))
			return
		}
		seen[n.Code] = true
		raw, _ := json.Marshal(n)
		doc, err := validateInventoryScope(n.Code, raw)
		if err != nil {
			settingsdoc.WriteError(w, err)
			return
		}
		old, had := cur[n.Code]
		var prev inventory.Network
		if had {
			_ = json.Unmarshal(old.Doc, &prev)
		}
		d := diffNetwork(prev, n)
		d.Code, d.Version = n.Code, old.Version
		switch {
		case !had:
			d.Status = "added"
		case len(settingsdoc.Diff(old.Doc, doc)) == 0:
			d.Status = "unchanged"
		default:
			d.Status = "changed"
		}
		diffs = append(diffs, d)
		if d.Status != "unchanged" {
			changes = append(changes, settingsdoc.Change{Scope: n.Code, Prev: old.Version, Doc: doc})
		}
	}
	if warnings == nil {
		warnings = []string{}
	}
	out := map[string]any{"applied": false, "format": format, "networks": diffs, "warnings": warnings}
	if q.Get("dry_run") == "true" || len(changes) == 0 {
		audittrail.Unchanged(r.Context())
		writeJSON(w, http.StatusOK, out)
		return
	}
	note := strings.TrimSpace("import " + format + " " + name)
	es, err := a.Inventory.Store.Apply(r.Context(), changes, who.Subject, note)
	if err != nil {
		settingsdoc.WriteError(w, err)
		return
	}
	for _, e := range es {
		slog.Info("registry: import inventory", "audit", true, "name", "inventory/"+e.Scope, "by", who.Subject,
			"version", e.Version, "format", format, "file", name)
	}
	out["applied"] = true
	writeJSON(w, http.StatusOK, out)
}

// fromExport reads the networks of an inventory export. Federated regions are left out: federate rebuilds them.
func fromExport(data []byte) (*inventory.Inventory, []string, error) {
	var ex settingsdoc.Export
	if err := json.Unmarshal(data, &ex); err != nil {
		return nil, nil, err
	}
	if ex.Kind != inventoryKind {
		return nil, nil, fmt.Errorf("this file holds %q, not an inventory export", ex.Kind)
	}
	inv := &inventory.Inventory{}
	var warnings []string
	scopes := make([]string, 0, len(ex.Scopes))
	for s := range ex.Scopes {
		scopes = append(scopes, s)
	}
	sort.Strings(scopes)
	for _, s := range scopes {
		if strings.HasPrefix(s, regionScope) {
			warnings = append(warnings, s+" left out: federated stations are written by federate")
			continue
		}
		var n inventory.Network
		if err := json.Unmarshal(ex.Scopes[s], &n); err != nil {
			return nil, nil, fmt.Errorf("%s: %w", s, err)
		}
		inv.Networks = append(inv.Networks, n)
	}
	return inv, warnings, inv.Check()
}

func epochKey(code string, start *time.Time) string {
	if start == nil {
		return code + "@"
	}
	return code + "@" + start.UTC().Format(time.RFC3339Nano)
}

func diffNetwork(old, next inventory.Network) NetworkDiff {
	d := NetworkDiff{Stations: []StationDiff{}, Epochs: []EpochDiff{}}
	type stream struct {
		station string
		s       inventory.Stream
	}
	stations := func(n inventory.Network) (map[string]inventory.Station, map[string]stream) {
		st, ep := map[string]inventory.Station{}, map[string]stream{}
		for _, s := range n.Stations {
			st[epochKey(s.Code, s.Start)] = s
			for _, e := range s.Streams {
				ep[epochKey(e.SID, e.Start)] = stream{s.Code, e}
			}
		}
		return st, ep
	}
	oldSt, oe := stations(old)
	ns, ne := stations(next)
	for k, s := range ns {
		o, had := oldSt[k]
		switch {
		case !had:
			d.Stations = append(d.Stations, StationDiff{Code: s.Code, Start: s.Start, Status: "added"})
		default:
			if f := changedFields(stationHead(o), stationHead(s)); len(f) > 0 {
				d.Stations = append(d.Stations, StationDiff{Code: s.Code, Start: s.Start, Status: "changed", Fields: f})
			}
		}
	}
	for k, s := range oldSt {
		if _, kept := ns[k]; !kept {
			d.Stations = append(d.Stations, StationDiff{Code: s.Code, Start: s.Start, Status: "removed"})
		}
	}
	for k, e := range ne {
		o, had := oe[k]
		n := e.s
		switch {
		case !had:
			d.Epochs = append(d.Epochs, EpochDiff{SID: n.SID, Station: e.station, Start: n.Start, Status: "added", New: bare(n)})
		default:
			if f := changedFields(o.s, n); len(f) > 0 {
				d.Epochs = append(d.Epochs, EpochDiff{SID: n.SID, Station: e.station, Start: n.Start, Status: "changed", Fields: f, Old: bare(o.s), New: bare(n)})
			}
		}
	}
	for k, e := range oe {
		if _, kept := ne[k]; !kept {
			d.Epochs = append(d.Epochs, EpochDiff{SID: e.s.SID, Station: e.station, Start: e.s.Start, Status: "removed", Old: bare(e.s)})
		}
	}
	sort.Slice(d.Stations, func(i, j int) bool {
		return epochKey(d.Stations[i].Code, d.Stations[i].Start) < epochKey(d.Stations[j].Code, d.Stations[j].Start)
	})
	sort.Slice(d.Epochs, func(i, j int) bool {
		return epochKey(d.Epochs[i].SID, d.Epochs[i].Start) < epochKey(d.Epochs[j].SID, d.Epochs[j].Start)
	})
	return d
}

func stationHead(s inventory.Station) inventory.Station {
	s.Streams = nil
	return s
}

// bare drops the response stages, which the diff names as a field instead of listing.
func bare(s inventory.Stream) *inventory.Stream {
	s.Response = nil
	return &s
}

// changedFields names the JSON fields that differ between two values of the same struct type.
func changedFields(a, b any) []string {
	av, bv := reflect.ValueOf(a), reflect.ValueOf(b)
	var out []string
	for i := 0; i < av.NumField(); i++ {
		f := av.Type().Field(i)
		x, _ := json.Marshal(av.Field(i).Interface())
		y, _ := json.Marshal(bv.Field(i).Interface())
		if !bytes.Equal(x, y) {
			name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
			if name == "" || name == "-" {
				continue
			}
			out = append(out, name)
		}
	}
	return out
}
