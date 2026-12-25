package registry

import (
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Lifecycle rules for assets. A transition is allowed only along an edge listed here.
var lifecycleNext = map[string][]string{
	"in_stock":       {"installed", "decommissioned"},
	"installed":      {"in_repair", "in_stock", "decommissioned"},
	"in_repair":      {"installed", "decommissioned"},
	"decommissioned": {},
}

var objectTypes = map[string]bool{"site": true, "asset": true, "network": true, "unit": true, "volcano": true, "instrument": true, "dataset": true}

// SiteInput creates a site of any kind. Stations need NetworkCode and Code. Rooms need ParentID and a
// plan, and are placed with X and Y in the parent's plan; every other site is placed with Lon, Lat and ElevationM.
type SiteInput struct {
	Kind           string
	Name           string
	Roles          []string
	ParentID       string
	OwnerUnitID    string
	Monitors       []string
	NetworkCode    string
	Code           string
	Disciplines    []string
	Lon, Lat       float64
	ElevationM     float64
	X, Y           float64
	Plan           *wire.RoomPlan
	Classification wire.Classification
	PlannedOnly    bool
}

// SitePatch changes the fields operators maintain. Nil means leave as is.
type SitePatch struct {
	Name           *string
	Roles          *[]string
	Disciplines    *[]string
	Monitors       *[]string
	Lon, Lat       *float64
	ElevationM     *float64
	Classification *wire.Classification
	PlannedOnly    *bool
}

type InstrumentInput struct {
	SiteID string
	Kind   string
	Model  string
	Serial string
}

// AssetInput registers an asset. It is placed at a site (a room is a site) or in a store.
type AssetInput struct {
	AssetTag string
	Kind     string
	Model    string
	Serial   string
	SiteID   string
	X, Y     float64
	Store    string
	OS       string // edge-computer only
}

// AssetPatch changes an asset's descriptive fields. Nil means leave as is; an empty OS clears it.
type AssetPatch struct {
	Model  *string
	Serial *string
	OS     *string
}

// Transition moves an asset to another lifecycle state, placed where the new state needs it.
type Transition struct {
	To     string
	SiteID string
	X, Y   float64
	Store  string
	Note   string
}

type EventInput struct {
	Kind          string // visit, maintenance, note; "withdrawn" with Corrects
	Summary       string
	Detail        string
	AttachmentIDs []string
	Corrects      string // an earlier entry this one corrects or withdraws
	PerformedAt   *time.Time
	Concerns      string // an instrument, asset or room of the object
	WorkType      string // maintenance only: one of wire.WorkTypes
	PerformedBy   string
}

type DatasetInput struct {
	Kind            string
	Title           string
	SiteID          string
	InstrumentID    string
	CapturedFrom    time.Time
	CapturedTo      time.Time
	ProcessingLevel string
	DerivedFrom     []string
	Processor       string
	AttachmentIDs   []string
	Notes           string
}

type ManualInput struct {
	SiteID             string
	ObservedFromSiteID string
	Parameter          string
	Value              float64
	Unit               string
	Method             string
	Observer           string
	ObservedAt         time.Time
	Notes              string
}

func bad(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, a...))
}

// CreateSite adds a site. The full document is validated before anything is saved, so every place rule
// (kinds, roles, room parents, station codes) applies to new sites as it does to the seed.
func (s *Store) CreateSite(actor string, in SiteInput) (wire.Site, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return wire.Site{}, bad("a site needs a name")
	}
	if in.Classification == "" {
		// Secure default: a new site is restricted until someone decides otherwise.
		in.Classification = wire.ClassRestricted
	}
	site := wire.Site{
		Kind: in.Kind, DisplayName: name, Roles: in.Roles, ParentID: in.ParentID, OwnerUnitID: in.OwnerUnitID,
		Monitors: in.Monitors, Disciplines: in.Disciplines, Plan: in.Plan,
		Classification: in.Classification, PlannedOnly: in.PlannedOnly,
	}
	if site.Roles == nil {
		site.Roles = []string{}
	}
	if site.Monitors == nil {
		site.Monitors = []string{}
	}
	switch in.Kind {
	case wire.SiteStation:
		site.Code = strings.ToUpper(strings.TrimSpace(in.Code))
		site.NetworkCode = strings.ToUpper(strings.TrimSpace(in.NetworkCode))
		if site.Code == "" || len(site.Code) > 5 {
			return wire.Site{}, bad("station code must be 1 to 5 characters")
		}
		site.ID = "site-" + strings.ToLower(site.NetworkCode) + "-" + strings.ToLower(site.Code)
		if !site.HasRole(wire.RoleInstrumentHost) {
			site.Roles = append(site.Roles, wire.RoleInstrumentHost)
		}
	default:
		site.ID = "site-" + slug(name)
	}
	if in.Kind == wire.SiteRoom {
		site.Placement = wire.Placement{Kind: wire.PlaceRoom, X: in.X, Y: in.Y}
		if in.Plan != nil {
			site.Placement.Floor = in.Plan.Floor
		}
	} else {
		site.Placement = wire.Placement{Kind: wire.PlaceGeo, Lon: in.Lon, Lat: in.Lat, ElevationM: in.ElevationM}
	}
	_, err := s.mutate(actor, "site", site.ID, "created", "", func(d *wire.NetworkDocument) (string, error) {
		if findSite(d, site.ID) != nil {
			return "", bad("a site with id %s already exists", site.ID)
		}
		d.Sites = append(d.Sites, site)
		if site.Kind == wire.SiteStation {
			return fmt.Sprintf("Station %s created in network %s", site.Code, site.NetworkCode), nil
		}
		return fmt.Sprintf("%s %s created", capitalise(site.Kind), site.DisplayName), nil
	})
	return site, err
}

// UpdateSite applies a patch. The change-log entry names the fields that changed.
func (s *Store) UpdateSite(actor, id string, p SitePatch) (wire.Site, error) {
	var out wire.Site
	_, err := s.mutate(actor, "site", id, "updated", "", func(d *wire.NetworkDocument) (string, error) {
		site := findSite(d, id)
		if site == nil {
			return "", ErrNotFound
		}
		var changed []string
		if p.Name != nil {
			if strings.TrimSpace(*p.Name) == "" {
				return "", bad("a site needs a name")
			}
			site.DisplayName = strings.TrimSpace(*p.Name)
			changed = append(changed, "name")
		}
		if p.Roles != nil {
			site.Roles = append([]string{}, (*p.Roles)...)
			changed = append(changed, "roles")
		}
		if p.Disciplines != nil {
			site.Disciplines = append([]string{}, (*p.Disciplines)...)
			changed = append(changed, "disciplines")
		}
		if p.Monitors != nil {
			site.Monitors = append([]string{}, (*p.Monitors)...)
			changed = append(changed, "monitored volcanoes")
		}
		if p.Lon != nil || p.Lat != nil || p.ElevationM != nil {
			if site.Kind == wire.SiteRoom {
				return "", bad("a room is placed on its parent's plan, not by coordinates")
			}
			if p.Lon != nil {
				site.Placement.Lon = *p.Lon
			}
			if p.Lat != nil {
				site.Placement.Lat = *p.Lat
			}
			if p.ElevationM != nil {
				site.Placement.ElevationM = *p.ElevationM
			}
			changed = append(changed, "position")
		}
		if p.Classification != nil {
			site.Classification = *p.Classification
			changed = append(changed, "classification")
		}
		if p.PlannedOnly != nil {
			site.PlannedOnly = *p.PlannedOnly
			changed = append(changed, "planned flag")
		}
		out = *site
		if len(changed) == 0 {
			return "No fields changed", nil
		}
		return "Updated " + strings.Join(changed, ", "), nil
	})
	return out, err
}

// slug turns a name into an identifier fragment: lower case letters, digits and hyphens.
func slug(name string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(name) {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'):
			b.WriteRune(r)
			dash = false
		case !dash && b.Len() > 0:
			b.WriteByte('-')
			dash = true
		}
	}
	return strings.TrimSuffix(b.String(), "-")
}

func (s *Store) CreateInstrument(actor string, in InstrumentInput) (wire.Instrument, error) {
	ins := wire.Instrument{ID: newID("ins"), SiteID: in.SiteID, Kind: in.Kind, Model: in.Model, Serial: in.Serial,
		Placement: wire.Placement{Kind: wire.PlaceLocal}}
	_, err := s.mutate(actor, "site", in.SiteID, "updated", "", func(d *wire.NetworkDocument) (string, error) {
		site := findSite(d, in.SiteID)
		if site == nil {
			return "", bad("site %s does not exist", in.SiteID)
		}
		if site.Retired() {
			return "", bad("%s is retired", site.DisplayName)
		}
		d.Instruments = append(d.Instruments, ins)
		return fmt.Sprintf("Instrument %s (serial %s) installed", in.Model, in.Serial), nil
	})
	return ins, err
}

// CreateAsset registers an asset. It starts in stock, or installed when it is placed at a room or a site.
func (s *Store) CreateAsset(actor string, in AssetInput) (wire.Asset, error) {
	id := newID("ast")
	_, err := s.mutate(actor, "asset", id, "created", "", func(d *wire.NetworkDocument) (string, error) {
		a := wire.Asset{ID: id, AssetTag: in.AssetTag, Kind: in.Kind, Model: in.Model, Serial: in.Serial, Lifecycle: "in_stock", OS: strings.TrimSpace(in.OS)}
		if a.AssetTag == "" {
			a.AssetTag = nextTag(d.Assets)
		}
		if strings.TrimSpace(a.Model) == "" {
			return "", bad("an asset needs a model")
		}
		if err := placeAsset(d, &a, in.SiteID, in.X, in.Y, in.Store); err != nil {
			return "", err
		}
		if in.SiteID != "" {
			a.Lifecycle = "installed"
		}
		if err := checkAssetOS(a); err != nil {
			return "", bad("%s", err)
		}
		d.Assets = append(d.Assets, a)
		return fmt.Sprintf("Asset %s registered (%s)", a.AssetTag, a.Model), nil
	})
	if err != nil {
		return wire.Asset{}, err
	}
	return s.assetByID(id)
}

func (s *Store) UpdateAsset(actor, id string, p AssetPatch) (wire.Asset, error) {
	_, err := s.mutate(actor, "asset", id, "updated", "", func(d *wire.NetworkDocument) (string, error) {
		a := findAsset(d, id)
		if a == nil {
			return "", ErrNotFound
		}
		var changed []string
		if p.Model != nil && strings.TrimSpace(*p.Model) != a.Model {
			if strings.TrimSpace(*p.Model) == "" {
				return "", bad("an asset needs a model")
			}
			a.Model = strings.TrimSpace(*p.Model)
			changed = append(changed, "model")
		}
		if p.Serial != nil && strings.TrimSpace(*p.Serial) != a.Serial {
			a.Serial = strings.TrimSpace(*p.Serial)
			changed = append(changed, "serial")
		}
		if p.OS != nil && strings.TrimSpace(*p.OS) != a.OS {
			a.OS = strings.TrimSpace(*p.OS)
			changed = append(changed, "os")
		}
		if err := checkAssetOS(*a); err != nil {
			return "", bad("%s", err)
		}
		if len(changed) == 0 {
			return "No fields changed", nil
		}
		return fmt.Sprintf("Asset %s updated: %s", a.AssetTag, strings.Join(changed, ", ")), nil
	})
	if err != nil {
		return wire.Asset{}, err
	}
	return s.assetByID(id)
}

func (s *Store) TransitionAsset(actor, id string, t Transition) (wire.Asset, error) {
	var atSite string
	_, err := s.mutateWith(actor, "asset", id, "transition", t.Note, func(e *wire.ObjectEvent) { e.SiteID = atSite }, func(d *wire.NetworkDocument) (string, error) {
		a := findAsset(d, id)
		if a == nil {
			return "", ErrNotFound
		}
		if !allowed(a.Lifecycle, t.To) {
			return "", bad("an asset cannot move from %s to %s", a.Lifecycle, t.To)
		}
		if t.To == "decommissioned" || t.To == "in_stock" {
			if names := acquisitionsUsing(d, func(q wire.Acquisition) bool { return q.HostAssetID == id }); names != "" {
				return "", bad("%s runs acquisitions still in use (%s); move or retire them first", a.AssetTag, names)
			}
		}
		from := a.Lifecycle
		switch t.To {
		case "installed":
			if t.SiteID == "" {
				return "", bad("an installed asset needs a site (a room is a site)")
			}
			a.SiteID = ""
			if err := placeAsset(d, a, t.SiteID, t.X, t.Y, ""); err != nil {
				return "", err
			}
		case "in_stock":
			if t.Store == "" {
				return "", bad("an asset in stock needs a store")
			}
			a.SiteID = ""
			if err := placeAsset(d, a, "", 0, 0, t.Store); err != nil {
				return "", err
			}
		default:
			// in_repair and decommissioned keep the last placement, so the record shows where the asset was.
		}
		a.Lifecycle = t.To
		atSite = a.SiteID
		return fmt.Sprintf("Lifecycle %s → %s", from, t.To), nil
	})
	if err != nil {
		return wire.Asset{}, err
	}
	return s.assetByID(id)
}

func (s *Store) AddEvent(actor, objectType, objectID string, in EventInput) (wire.ObjectEvent, error) {
	if !objectTypes[objectType] {
		return wire.ObjectEvent{}, bad("unknown object type %q", objectType)
	}
	switch in.Kind {
	case "visit", "maintenance", "note":
	case "withdrawn":
		if in.Corrects == "" {
			return wire.ObjectEvent{}, bad("say which entry is withdrawn")
		}
	default:
		return wire.ObjectEvent{}, bad("event kind must be visit, maintenance or note")
	}
	if strings.TrimSpace(in.Summary) == "" {
		if in.Kind == "withdrawn" {
			return wire.ObjectEvent{}, bad("say why the entry is withdrawn")
		}
		return wire.ObjectEvent{}, bad("a summary is required")
	}
	if in.WorkType != "" && (in.Kind != "maintenance" || !contains(wire.WorkTypes, in.WorkType)) {
		return wire.ObjectEvent{}, bad("work type is for maintenance, one of %s", strings.Join(wire.WorkTypes, ", "))
	}
	if in.PerformedAt != nil && in.PerformedAt.After(s.now().Add(5*time.Minute)) {
		return wire.ObjectEvent{}, bad("work cannot be recorded as done in the future")
	}
	var atSite string // for an asset: where it is now
	decorate := func(e *wire.ObjectEvent) {
		e.SiteID = atSite
		e.Attachments = append([]string(nil), in.AttachmentIDs...)
		e.Corrects = in.Corrects
		if in.PerformedAt != nil {
			t := in.PerformedAt.UTC()
			e.PerformedAt = &t
		}
		e.Concerns = in.Concerns
		e.WorkType = in.WorkType
		e.PerformedBy = strings.TrimSpace(in.PerformedBy)
	}
	return s.mutateWith(actor, objectType, objectID, in.Kind, in.Detail, decorate, func(d *wire.NetworkDocument) (string, error) {
		if !objectExists(d, objectType, objectID) {
			return "", ErrNotFound
		}
		if objectType == "asset" {
			atSite = findAsset(d, objectID).SiteID
		}
		for _, aid := range in.AttachmentIDs {
			if !hasAttachment(d, aid) {
				return "", bad("attachment %s does not exist", aid)
			}
		}
		if in.Corrects != "" {
			if err := checkCorrection(d, objectType, objectID, in.Corrects); err != nil {
				return "", err
			}
		}
		if in.Concerns != "" && !concernsPartOf(d, objectType, objectID, in.Concerns) {
			return "", bad("%s is not an instrument, asset or room of this %s", in.Concerns, objectType)
		}
		return strings.TrimSpace(in.Summary), nil
	})
}

// concernsPartOf reports whether id is something a work record on the object can be about: for a place, one of its
// instruments, its rooms, or equipment at it or in its rooms.
func concernsPartOf(d *wire.NetworkDocument, objectType, objectID, id string) bool {
	if objectType != "site" {
		return false
	}
	within := map[string]bool{objectID: true}
	for _, r := range d.Sites {
		if r.ParentID == objectID {
			within[r.ID] = true
			if r.ID == id {
				return true
			}
		}
	}
	for _, in := range d.Instruments {
		if in.ID == id && in.SiteID == objectID {
			return true
		}
	}
	for _, a := range d.Assets {
		if a.ID == id && within[a.SiteID] {
			return true
		}
	}
	return false
}

// checkCorrection allows correcting or withdrawing a person's entry (visit, maintenance, note) on the same object,
// once: an entry already corrected or withdrawn is replaced by its successor, which is the one to correct.
func checkCorrection(d *wire.NetworkDocument, objectType, objectID, id string) error {
	var target *wire.ObjectEvent
	for i := range d.Events {
		if d.Events[i].ID == id {
			target = &d.Events[i]
		}
	}
	if target == nil || target.ObjectType != objectType || target.ObjectID != objectID {
		return bad("entry %s is not in this log", id)
	}
	switch target.Kind {
	case "visit", "maintenance", "note":
	default:
		return bad("only visits, maintenance and notes can be corrected; %s entries are recorded by the system", target.Kind)
	}
	for _, e := range d.Events {
		if e.Corrects == id {
			return bad("this entry was already corrected or withdrawn; correct the latest version instead")
		}
	}
	return nil
}

func (s *Store) CreateDataset(actor string, in DatasetInput) (wire.Dataset, error) {
	switch in.Kind {
	case "edm", "radar", "gbinsar", "seismic_derived", "manual", "other":
	default:
		return wire.Dataset{}, bad("unknown dataset kind %q", in.Kind)
	}
	switch in.ProcessingLevel {
	case "raw", "processed", "derived":
	default:
		return wire.Dataset{}, bad("processing level must be raw, processed or derived")
	}
	if strings.TrimSpace(in.Title) == "" {
		return wire.Dataset{}, bad("a title is required")
	}
	if !in.CapturedTo.After(in.CapturedFrom) {
		return wire.Dataset{}, bad("the capture window must end after it starts")
	}
	if in.ProcessingLevel != "raw" && len(in.DerivedFrom) == 0 {
		return wire.Dataset{}, bad("a processed or derived dataset must name the datasets it came from")
	}
	ds := wire.Dataset{
		ID: newID("dst"), Kind: in.Kind, Title: strings.TrimSpace(in.Title), SiteID: in.SiteID, InstrumentID: in.InstrumentID,
		CapturedFrom: in.CapturedFrom.UTC(), CapturedTo: in.CapturedTo.UTC(), ProcessingLevel: in.ProcessingLevel,
		DerivedFrom: in.DerivedFrom, Processor: in.Processor, AttachmentIDs: in.AttachmentIDs, Notes: in.Notes,
		Recorder: actor,
	}
	_, err := s.mutate(actor, "dataset", ds.ID, "dataset", string(ds.Kind), func(d *wire.NetworkDocument) (string, error) {
		if in.SiteID != "" && findSite(d, in.SiteID) == nil {
			return "", bad("site %s does not exist", in.SiteID)
		}
		for _, id := range in.DerivedFrom {
			if !hasDataset(d, id) {
				return "", bad("derived-from dataset %s does not exist", id)
			}
		}
		for _, aid := range in.AttachmentIDs {
			if !hasAttachment(d, aid) {
				return "", bad("attachment %s does not exist", aid)
			}
		}
		ds.Recorded = s.now().UTC()
		d.Datasets = append(d.Datasets, ds)
		return "Dataset recorded: " + ds.Title, nil
	})
	return ds, err
}

func (s *Store) AddManualObservation(actor string, in ManualInput) (wire.ManualObservation, error) {
	if strings.TrimSpace(in.Parameter) == "" || strings.TrimSpace(in.Unit) == "" {
		return wire.ManualObservation{}, bad("a parameter and a unit are required")
	}
	if math.IsNaN(in.Value) || math.IsInf(in.Value, 0) {
		return wire.ManualObservation{}, bad("the value must be a finite number")
	}
	if in.ObservedAt.IsZero() || in.ObservedAt.After(s.now().Add(5*time.Minute)) {
		return wire.ManualObservation{}, bad("the observation time must be set and not in the future")
	}
	m := wire.ManualObservation{
		ID: newID("man"), SiteID: in.SiteID, ObservedFromSiteID: in.ObservedFromSiteID, Parameter: in.Parameter, Value: in.Value, Unit: in.Unit,
		Method: in.Method, Observer: in.Observer, ObservedAt: in.ObservedAt.UTC(), Recorder: actor, Notes: in.Notes,
	}
	_, err := s.mutate(actor, "site", in.SiteID, "note", in.Method, func(d *wire.NetworkDocument) (string, error) {
		if findSite(d, in.SiteID) == nil {
			return "", bad("site %s does not exist", in.SiteID)
		}
		m.Recorded = s.now().UTC()
		d.ManualObservations = append(d.ManualObservations, m)
		return fmt.Sprintf("Manual reading: %s %g %s", in.Parameter, in.Value, in.Unit), nil
	})
	return m, err
}

func (s *Store) assetByID(id string) (wire.Asset, error) {
	snap, err := s.Snapshot()
	if err != nil {
		return wire.Asset{}, err
	}
	if a := findAsset(snap, id); a != nil {
		return *a, nil
	}
	return wire.Asset{}, ErrNotFound
}

func allowed(from, to string) bool {
	for _, n := range lifecycleNext[from] {
		if n == to {
			return true
		}
	}
	return false
}

// placeAsset puts an asset at a site or in a store. In a room the position is in room metres; at any other site
// it is local metres from the site origin.
func placeAsset(d *wire.NetworkDocument, a *wire.Asset, siteID string, x, y float64, store string) error {
	switch {
	case siteID != "":
		site := findSite(d, siteID)
		if site == nil {
			return bad("site %s does not exist", siteID)
		}
		if site.Retired() {
			return bad("%s is retired", site.DisplayName)
		}
		a.SiteID = siteID
		kind := wire.PlaceLocal
		if site.Kind == wire.SiteRoom {
			kind = wire.PlaceRoom
		}
		a.Placement = wire.Placement{Kind: kind, X: x, Y: y}
	case store != "":
		a.SiteID = ""
		a.Placement = wire.Placement{Kind: wire.PlaceStorage, Store: store}
	default:
		return bad("an asset needs a site or a store")
	}
	return nil
}

func nextTag(assets []wire.Asset) string {
	n := len(assets) + 1
	for {
		tag := fmt.Sprintf("AST-%04d", n)
		clash := false
		for _, a := range assets {
			if a.AssetTag == tag {
				clash = true
			}
		}
		if !clash {
			return tag
		}
		n++
	}
}

func findSite(d *wire.NetworkDocument, id string) *wire.Site {
	for i := range d.Sites {
		if d.Sites[i].ID == id {
			return &d.Sites[i]
		}
	}
	return nil
}

func findAsset(d *wire.NetworkDocument, id string) *wire.Asset {
	for i := range d.Assets {
		if d.Assets[i].ID == id {
			return &d.Assets[i]
		}
	}
	return nil
}

func objectExists(d *wire.NetworkDocument, typ, id string) bool {
	switch typ {
	case "site":
		return findSite(d, id) != nil
	case "asset":
		return findAsset(d, id) != nil
	case "network":
		for _, n := range d.Networks {
			if n.ID == id {
				return true
			}
		}
	case "unit":
		for _, u := range d.Units {
			if u.ID == id {
				return true
			}
		}
	case "volcano":
		for _, v := range d.Volcanoes {
			if v.ID == id {
				return true
			}
		}
	case "instrument":
		for _, i := range d.Instruments {
			if i.ID == id {
				return true
			}
		}
	case "dataset":
		return hasDataset(d, id)
	case "gateway":
		return gatewayIndex(d, id) >= 0
	}
	return false
}

func hasAttachment(d *wire.NetworkDocument, id string) bool {
	for _, a := range d.Attachments {
		if a.ID == id {
			return true
		}
	}
	return false
}

func hasDataset(d *wire.NetworkDocument, id string) bool {
	for _, ds := range d.Datasets {
		if ds.ID == id {
			return true
		}
	}
	return false
}
