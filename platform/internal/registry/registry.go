// Package registry owns the core object model: the organization and its units, volcanoes,
// networks, sites (offices, observation posts, stations, repeaters, rooms, depots) with their roles, instruments,
// channels, links, assets and acquisitions. It validates the model on load and removes geography the caller may not see before
// any response leaves the service.
package registry

import (
	"encoding/json"
	"fmt"
	"math"
	"net"
	"os"
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Redacted is the placement kind returned in place of a location the caller may not read.
const Redacted wire.PlacementKind = "redacted"

func Load(path string) (*wire.NetworkDocument, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var d wire.NetworkDocument
	if err := json.Unmarshal(b, &d); err != nil {
		return nil, fmt.Errorf("registry: parse %s: %w", path, err)
	}
	if err := Validate(&d); err != nil {
		return nil, fmt.Errorf("registry: %s: %w", path, err)
	}
	return &d, nil
}

// Validate checks identifiers, references and placements. It returns the first problem it finds.
func Validate(d *wire.NetworkDocument) error {
	ids := map[string]string{} // id -> kind, so every ID is unique across the document
	add := func(kind, id string) error {
		if id == "" {
			return fmt.Errorf("%s has an empty id", kind)
		}
		if prev, dup := ids[id]; dup {
			return fmt.Errorf("id %q used by both %s and %s", id, prev, kind)
		}
		ids[id] = kind
		return nil
	}
	has := func(kind, id string, want string) error {
		if id == "" {
			return nil // optional reference
		}
		if ids[id] != want {
			return fmt.Errorf("%s references %q, which is not a %s", kind, id, want)
		}
		return nil
	}

	if d.Organization.ID == "" {
		return fmt.Errorf("organization has no id")
	}
	if err := add("organization", d.Organization.ID); err != nil {
		return err
	}
	for _, v := range d.Volcanoes {
		if err := add("volcano", v.ID); err != nil {
			return err
		}
		if err := checkPlacement("volcano "+v.ID, v.Placement, wire.PlaceGeo); err != nil {
			return err
		}
		if err := checkClass("volcano "+v.ID, v.Classification); err != nil {
			return err
		}
	}
	for _, u := range d.Units {
		if err := add("unit", u.ID); err != nil {
			return err
		}
		if u.Kind != "observatory" {
			return fmt.Errorf("unit %s: kind must be observatory", u.ID)
		}
		if u.OrganizationID != d.Organization.ID {
			return fmt.Errorf("unit %s belongs to organization %q, not %q", u.ID, u.OrganizationID, d.Organization.ID)
		}
		for _, v := range u.VolcanoIDs {
			if err := has("unit "+u.ID, v, "volcano"); err != nil {
				return err
			}
		}
	}
	for _, n := range d.Networks {
		if err := add("network", n.ID); err != nil {
			return err
		}
		if n.Code == "" || len(n.Code) > 2 {
			return fmt.Errorf("network %s: FDSN network codes are 1 to 2 characters", n.ID)
		}
		if err := checkClass("network "+n.ID, n.Classification); err != nil {
			return err
		}
		for _, v := range n.VolcanoIDs {
			if err := has("network "+n.ID, v, "volcano"); err != nil {
				return err
			}
		}
	}
	// Sites in two passes: identities first, so a room may name a parent listed after it.
	for _, s := range d.Sites {
		if err := add("site", s.ID); err != nil {
			return err
		}
	}
	netCodes := map[string]bool{}
	for _, n := range d.Networks {
		netCodes[n.Code] = true
	}
	siteCodes := map[string]bool{}
	for _, s := range d.Sites {
		if err := checkSite(d, s, ids, netCodes, siteCodes); err != nil {
			return err
		}
	}
	if err := checkParentCycles(d); err != nil {
		return err
	}
	for _, in := range d.Instruments {
		if err := add("instrument", in.ID); err != nil {
			return err
		}
		if err := has("instrument "+in.ID, in.SiteID, "site"); err != nil {
			return err
		}
		if err := checkPlacement("instrument "+in.ID, in.Placement, wire.PlaceLocal); err != nil {
			return err
		}
	}
	for _, c := range d.SensorChannels {
		if err := add("channel", c.ID); err != nil {
			return err
		}
		if err := has("channel "+c.ID, c.InstrumentID, "instrument"); err != nil {
			return err
		}
		if c.Code == "" || c.Unit == "" {
			return fmt.Errorf("channel %s needs a code and a UCUM unit", c.ID)
		}
		if c.SampleRateHz <= 0 {
			return fmt.Errorf("channel %s has a non-positive sample rate", c.ID)
		}
	}
	for _, l := range d.Links {
		if err := add("link", l.ID); err != nil {
			return err
		}
		if !contains(wire.LinkKinds, l.Kind) {
			return fmt.Errorf("link %s: kind %q is not one of %s", l.ID, l.Kind, strings.Join(wire.LinkKinds, ", "))
		}
		if l.FromSiteID == "" || l.ToSiteID == "" || l.FromSiteID == l.ToSiteID {
			return fmt.Errorf("link %s needs two different site endpoints", l.ID)
		}
		if l.Probe != nil {
			for _, a := range []string{l.Probe.Target, l.Probe.SNMP} {
				if a == "" && a == l.Probe.SNMP {
					continue
				}
				if _, port, err := net.SplitHostPort(a); err != nil || port == "" {
					return fmt.Errorf("link %s: probe address %q must be host:port", l.ID, a)
				}
			}
		}
		for _, end := range []string{l.FromSiteID, l.ToSiteID} {
			if ids[end] != "site" {
				return fmt.Errorf("link %s references %q, which is not a site", l.ID, end)
			}
			if s := findSite(d, end); s.Kind == wire.SiteRoom {
				return fmt.Errorf("link %s ends at room %s; links join places, not rooms", l.ID, end)
			} else if s.Retired() {
				return fmt.Errorf("link %s ends at %s, which is retired", l.ID, end)
			}
		}
	}
	for _, a := range d.Assets {
		if err := add("asset", a.ID); err != nil {
			return err
		}
		if err := has("asset "+a.ID, a.SiteID, "site"); err != nil {
			return err
		}
		if err := checkAssetOS(a); err != nil {
			return err
		}
		if s := findSite(d, a.SiteID); s != nil && s.Retired() && (a.Lifecycle == "installed" || a.Lifecycle == "in_repair") {
			return fmt.Errorf("asset %s is %s at %s, which is retired", a.ID, a.Lifecycle, s.ID)
		}
		switch a.Placement.Kind {
		case wire.PlaceRoom, wire.PlaceLocal:
			site := findSite(d, a.SiteID)
			if site == nil {
				return fmt.Errorf("asset %s is placed at a site but names no site", a.ID)
			}
			// Room placement is for rooms; every other site uses local metres.
			want := wire.PlaceLocal
			if site.Kind == wire.SiteRoom {
				want = wire.PlaceRoom
			}
			if a.Placement.Kind != want {
				return fmt.Errorf("asset %s at %s %s must use %q placement", a.ID, site.Kind, site.ID, want)
			}
		case wire.PlaceStorage:
			if a.SiteID != "" {
				return fmt.Errorf("asset %s is in storage and at a site at once", a.ID)
			}
		}
		if err := checkPlacement("asset "+a.ID, a.Placement, a.Placement.Kind); err != nil {
			return err
		}
	}
	for _, a := range d.Acquisitions {
		if err := add("acquisition", a.ID); err != nil {
			return err
		}
		if err := checkAcquisition(d, a); err != nil {
			return fmt.Errorf("acquisition %s: %w", a.ID, err)
		}
	}
	for _, g := range d.Gateways {
		if err := add("gateway", g.ID); err != nil {
			return err
		}
		if err := checkGateway(d, g); err != nil {
			return fmt.Errorf("gateway %s: %w", g.ID, err)
		}
	}
	for _, e := range d.Events {
		if err := add("event", e.ID); err != nil {
			return err
		}
	}
	for _, a := range d.Attachments {
		if err := add("attachment", a.ID); err != nil {
			return err
		}
		if !objectExists(d, a.ObjectType, a.ObjectID) {
			return fmt.Errorf("attachment %s is linked to a missing %s %s", a.ID, a.ObjectType, a.ObjectID)
		}
	}
	for _, ds := range d.Datasets {
		if err := add("dataset", ds.ID); err != nil {
			return err
		}
		if ds.SiteID != "" && findSite(d, ds.SiteID) == nil {
			return fmt.Errorf("dataset %s references missing site %s", ds.ID, ds.SiteID)
		}
		if ds.CapturedTo.Before(ds.CapturedFrom) {
			return fmt.Errorf("dataset %s has its capture window reversed", ds.ID)
		}
	}
	for _, m := range d.ManualObservations {
		if err := add("manual observation", m.ID); err != nil {
			return err
		}
		if findSite(d, m.SiteID) == nil {
			return fmt.Errorf("manual observation %s references missing site %s", m.ID, m.SiteID)
		}
		if m.ObservedFromSiteID != "" {
			from := findSite(d, m.ObservedFromSiteID)
			if from == nil {
				return fmt.Errorf("manual observation %s was observed from missing site %s", m.ID, m.ObservedFromSiteID)
			}
			if !from.HasRole(wire.RoleVisualObservation) && !from.HasRole(wire.RoleStaffedPost) {
				return fmt.Errorf("manual observation %s: %s has no visual-observation or staffed-post role", m.ID, from.ID)
			}
		}
	}
	return nil
}

// checkSite validates one site: kind, roles, parent, codes, placement and classification.
func checkSite(d *wire.NetworkDocument, s wire.Site, ids map[string]string, netCodes, siteCodes map[string]bool) error {
	who := "site " + s.ID
	if strings.TrimSpace(s.DisplayName) == "" {
		return fmt.Errorf("%s has no name", who)
	}
	if !contains(wire.SiteKinds, s.Kind) {
		return fmt.Errorf("%s: kind %q is not one of %s", who, s.Kind, strings.Join(wire.SiteKinds, ", "))
	}
	seen := map[string]bool{}
	for _, r := range s.Roles {
		if !contains(wire.SiteRoles, r) {
			return fmt.Errorf("%s: unknown role %q", who, r)
		}
		if seen[r] {
			return fmt.Errorf("%s: role %q listed twice", who, r)
		}
		seen[r] = true
	}
	if err := checkClass(who, s.Classification); err != nil {
		return err
	}
	for _, v := range s.Monitors {
		if ids[v] != "volcano" {
			return fmt.Errorf("%s monitors %q, which is not a volcano", who, v)
		}
	}
	if s.OwnerUnitID != "" && ids[s.OwnerUnitID] != "unit" {
		return fmt.Errorf("%s is owned by %q, which is not an organizational unit", who, s.OwnerUnitID)
	}
	if s.ParentID != "" {
		if ids[s.ParentID] != "site" {
			return fmt.Errorf("%s has parent %q, which is not a site", who, s.ParentID)
		}
		if s.ParentID == s.ID {
			return fmt.Errorf("%s is its own parent", who)
		}
	}

	if s.Kind == wire.SiteRoom {
		// A room lives inside an office, post or depot, drawn on the parent's plan.
		parent := findSite(d, s.ParentID)
		if parent == nil {
			return fmt.Errorf("%s is a room without a parent site", who)
		}
		if parent.Kind != wire.SiteOffice && parent.Kind != wire.SitePost && parent.Kind != wire.SiteDepot {
			return fmt.Errorf("%s: a room's parent must be an office, post or depot, not a %s", who, parent.Kind)
		}
		if parent.Retired() && !s.Retired() {
			return fmt.Errorf("%s is in use but its building %s is retired", who, parent.ID)
		}
		if s.Plan == nil || s.Plan.WidthM <= 0 || s.Plan.DepthM <= 0 {
			return fmt.Errorf("%s: a room needs a plan with a positive size", who)
		}
		return checkPlacement(who, s.Placement, wire.PlaceRoom)
	}
	if s.Plan != nil {
		return fmt.Errorf("%s: only rooms have a plan", who)
	}
	if s.ParentID != "" {
		return fmt.Errorf("%s: only rooms have a parent site", who)
	}

	if s.Kind == wire.SiteStation {
		if s.Code == "" || len(s.Code) > 5 {
			return fmt.Errorf("%s: a station needs a station code of 1 to 5 characters", who)
		}
		if !netCodes[s.NetworkCode] {
			return fmt.Errorf("%s: network %q is not in the document", who, s.NetworkCode)
		}
		key := s.NetworkCode + "." + s.Code
		if siteCodes[key] {
			return fmt.Errorf("station code %s is used twice in network %s", s.Code, s.NetworkCode)
		}
		siteCodes[key] = true
		if !s.HasRole(wire.RoleInstrumentHost) {
			return fmt.Errorf("%s: a station must have the instrument-host role", who)
		}
	} else if s.Code != "" || s.NetworkCode != "" {
		return fmt.Errorf("%s: only stations carry FDSN codes", who)
	}
	return checkPlacement(who, s.Placement, wire.PlaceGeo)
}

// checkParentCycles refuses room parent chains that loop.
func checkParentCycles(d *wire.NetworkDocument) error {
	for _, s := range d.Sites {
		seen := map[string]bool{s.ID: true}
		for p := s.ParentID; p != ""; {
			if seen[p] {
				return fmt.Errorf("site %s: parent chain loops at %s", s.ID, p)
			}
			seen[p] = true
			next := findSite(d, p)
			if next == nil {
				break
			}
			p = next.ParentID
		}
	}
	return nil
}

func checkPlacement(who string, p wire.Placement, want wire.PlacementKind) error {
	if p.Kind != want {
		return fmt.Errorf("%s placement is %q, expected %q", who, p.Kind, want)
	}
	switch p.Kind {
	case wire.PlaceGeo:
		if math.Abs(p.Lat) > 90 || math.Abs(p.Lon) > 180 || (p.Lat == 0 && p.Lon == 0) {
			return fmt.Errorf("%s has an invalid WGS 84 position", who)
		}
	case wire.PlaceLocal, wire.PlaceRoom:
		if math.IsNaN(p.X) || math.IsNaN(p.Y) {
			return fmt.Errorf("%s has a non-numeric position", who)
		}
	case wire.PlaceStorage:
		if p.Store == "" {
			return fmt.Errorf("%s is in storage but names no store", who)
		}
	}
	return nil
}

func checkClass(who string, c wire.Classification) error {
	switch c {
	case wire.ClassPublic, wire.ClassInternal, wire.ClassRestricted:
		return nil
	}
	return fmt.Errorf("%s has an unknown classification %q", who, c)
}

// Visible returns the document as the caller may see it, with every object's full name.
//
//   - A place is visible to its viewers; the model makes a viewer of a station or of a volcano a place monitors a
//     viewer of the place. A room is visible with its parent.
//   - Instruments, assets and datasets are visible to their viewers and with their place; an asset in storage or a
//     dataset of no place only to their own viewers. A link is visible with both its ends, an acquisition with its
//     computer's place and its instruments' places. A gateway is visible with its computer's place, and one with no
//     computer to viewers of the platform only.
//   - A volcano is visible to its viewers and wherever a visible place monitors it; a network wherever one of its
//     stations is visible or its volcanoes are viewed.
//   - Restricted placements are replaced with Redacted unless the caller is a precise_location_reader of the place
//     (or its station or volcano). Link probes and acquisitions' device addresses reveal the network as much as
//     coordinates do, so they need the same of the places at both ends, or of the computer's place.
func Visible(d *wire.NetworkDocument, c Caller) *wire.NetworkDocument {
	byID := make(map[string]wire.Site, len(d.Sites))
	for _, s := range d.Sites {
		byID[s.ID] = s
	}
	seenSite := map[string]bool{}
	siteVisible := map[string]bool{}
	var visibleSite func(s wire.Site, depth int) bool
	visibleSite = func(s wire.Site, depth int) bool {
		if seenSite[s.ID] {
			return siteVisible[s.ID]
		}
		ok := c.views("site", s.ID) || s.Kind == wire.SiteStation && s.Code != "" && c.views("station", s.Code)
		if !ok && s.Kind == wire.SiteRoom && depth < 10 {
			if p, found := byID[s.ParentID]; found {
				ok = visibleSite(p, depth+1)
			}
		}
		seenSite[s.ID], siteVisible[s.ID] = true, ok
		return ok
	}
	for _, s := range d.Sites {
		visibleSite(s, 0)
	}
	var preciseSite func(id string, depth int) bool
	preciseSite = func(id string, depth int) bool {
		s, ok := byID[id]
		if !ok {
			return c.Precise
		}
		if c.precise("site", s.ID) || s.Kind == wire.SiteStation && s.Code != "" && c.precise("station", s.Code) {
			return true
		}
		for _, v := range s.Monitors {
			if c.precise("volcano", v) {
				return true
			}
		}
		return s.Kind == wire.SiteRoom && depth < 10 && s.ParentID != "" && preciseSite(s.ParentID, depth+1)
	}
	redact := func(cls wire.Classification, p wire.Placement, precise func() bool) wire.Placement {
		if cls == wire.ClassRestricted && !precise() {
			return wire.Placement{Kind: Redacted}
		}
		return p
	}

	out := *d
	out.Events, out.Attachments, out.Datasets, out.ManualObservations = nil, nil, nil, nil

	monitored := map[string]bool{}
	stationNets := map[string]bool{}
	out.Sites = nil
	for _, s := range d.Sites {
		if !siteVisible[s.ID] {
			continue
		}
		for _, v := range s.Monitors {
			monitored[v] = true
		}
		if s.Kind == wire.SiteStation {
			stationNets[s.NetworkCode] = true
		}
		id := s.ID
		s.Placement = redact(s.Classification, s.Placement, func() bool { return preciseSite(id, 0) })
		out.Sites = append(out.Sites, s)
	}
	volcanoVisible := map[string]bool{}
	out.Volcanoes = make([]wire.Volcano, 0, len(d.Volcanoes))
	for _, v := range d.Volcanoes {
		if !c.views("volcano", v.ID) && !monitored[v.ID] {
			continue
		}
		volcanoVisible[v.ID] = true
		id := v.ID
		v.Placement = redact(v.Classification, v.Placement, func() bool { return c.precise("volcano", id) })
		out.Volcanoes = append(out.Volcanoes, v)
	}
	networkVisible := map[string]bool{}
	out.Networks = nil
	for _, n := range d.Networks {
		ok := c.All || stationNets[n.Code]
		for _, v := range n.VolcanoIDs {
			ok = ok || c.views("volcano", v)
		}
		if ok {
			networkVisible[n.ID] = true
			out.Networks = append(out.Networks, n)
		}
	}
	instVisible := map[string]bool{}
	out.Instruments = nil
	for _, in := range d.Instruments {
		if siteVisible[in.SiteID] || c.views("instrument", in.ID) {
			instVisible[in.ID] = true
			out.Instruments = append(out.Instruments, in)
		}
	}
	out.SensorChannels = nil
	for _, ch := range d.SensorChannels {
		if instVisible[ch.InstrumentID] {
			out.SensorChannels = append(out.SensorChannels, ch)
		}
	}
	linkVisible := map[string]bool{}
	out.Links = nil
	for _, l := range d.Links {
		if !c.views("link", l.ID) && !(siteVisible[l.FromSiteID] && siteVisible[l.ToSiteID]) {
			continue
		}
		linkVisible[l.ID] = true
		if !c.Precise && !(preciseSite(l.FromSiteID, 0) && preciseSite(l.ToSiteID, 0)) {
			l.Probe = nil
		}
		out.Links = append(out.Links, l)
	}
	assetHidden := map[string]bool{}
	assetSite := map[string]string{}
	for _, a := range d.Assets {
		assetSite[a.ID] = a.SiteID
		if !c.views("asset", a.ID) && (a.SiteID == "" || !siteVisible[a.SiteID]) {
			assetHidden[a.ID] = true
		}
	}
	out.Acquisitions = nil
	acqVisible := map[string]bool{}
	for _, a := range d.Acquisitions {
		if !c.views("acquisition", a.ID) && !acquisitionVisible(d, a, siteVisible, assetHidden) {
			continue
		}
		acqVisible[a.ID] = true
		hostSite := assetSite[a.HostAssetID]
		if !c.Precise && !(hostSite != "" && preciseSite(hostSite, 0)) && !(a.StationCode != "" && c.precise("station", a.StationCode)) {
			a.Endpoint = ""
		}
		out.Acquisitions = append(out.Acquisitions, a)
	}
	out.Gateways = nil
	gwVisible := map[string]bool{}
	for _, g := range d.Gateways {
		if c.All || g.HostAssetID != "" && !assetHidden[g.HostAssetID] && siteVisible[assetSite[g.HostAssetID]] {
			gwVisible[g.ID] = true
			out.Gateways = append(out.Gateways, g)
		}
	}
	dsVisible := map[string]bool{}
	for _, ds := range d.Datasets {
		if c.views("dataset", ds.ID) || ds.SiteID != "" && siteVisible[ds.SiteID] {
			dsVisible[ds.ID] = true
			out.Datasets = append(out.Datasets, ds)
		}
	}
	// Entries and files follow their object. A removed link's or acquisition's entries are shown only to viewers
	// of the platform, since what it connected can no longer be checked.
	visible := func(typ, id string) bool {
		switch typ {
		case "site":
			return siteVisible[id]
		case "asset":
			return !assetHidden[id]
		case "instrument":
			return instVisible[id]
		case "dataset":
			return dsVisible[id]
		case "volcano":
			return volcanoVisible[id]
		case "network":
			return networkVisible[id] || c.All
		case "link":
			return linkVisible[id] || c.All
		case "acquisition":
			return acqVisible[id] || c.All
		case "gateway":
			return gwVisible[id] || c.All
		}
		return true
	}
	for _, e := range d.Events {
		if !visible(e.ObjectType, e.ObjectID) {
			continue
		}
		if e.SiteID != "" && !siteVisible[e.SiteID] {
			e.SiteID = "" // an asset's past place the caller may not see
		}
		out.Events = append(out.Events, e)
	}
	for _, at := range d.Attachments {
		if !visible(at.ObjectType, at.ObjectID) {
			continue
		}
		if at.Classification == wire.ClassRestricted && !attachmentPrecise(at, c, assetSite, preciseSite) {
			// Restricted attachments stay visible as records, without their content link.
			at.SHA256 = ""
		}
		out.Attachments = append(out.Attachments, at)
	}
	for _, m := range d.ManualObservations {
		if !siteVisible[m.SiteID] || (m.ObservedFromSiteID != "" && !siteVisible[m.ObservedFromSiteID]) {
			continue
		}
		out.ManualObservations = append(out.ManualObservations, m)
	}
	out.Assets = nil
	for _, a := range d.Assets {
		if !assetHidden[a.ID] {
			out.Assets = append(out.Assets, a)
		}
	}
	return withNames(&out)
}

// attachmentPrecise reports whether the caller may download a restricted file: it needs the precise location of the
// place the file is about, or of the asset's place.
func attachmentPrecise(at wire.Attachment, c Caller, assetSite map[string]string, preciseSite func(string, int) bool) bool {
	switch at.ObjectType {
	case "site":
		return preciseSite(at.ObjectID, 0)
	case "asset":
		if s := assetSite[at.ObjectID]; s != "" {
			return preciseSite(s, 0)
		}
	case "volcano":
		return c.precise("volcano", at.ObjectID)
	}
	return c.Precise
}
