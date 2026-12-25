package wire

import "time"

// Object model: the JSON shape of the registry's network document. Geography is WGS 84 only.
// An observatory is an OrgUnit; every place is a Site, and what a place does is its Roles, not its kind.

// Classification controls who may read an object's location ("Security classification").
type Classification string

const (
	ClassPublic     Classification = "public"
	ClassInternal   Classification = "internal"
	ClassRestricted Classification = "restricted"
)

type PlacementKind string

const (
	PlaceGeo     PlacementKind = "geo"     // WGS 84 longitude and latitude, elevation in metres above the ellipsoid
	PlaceLocal   PlacementKind = "local"   // metres east and north of a site origin
	PlaceRoom    PlacementKind = "room"    // metres from a room's south-west corner, with rotation in degrees
	PlaceStorage PlacementKind = "storage" // a named store, no geography
)

// Placement positions an object. Only the fields for its kind are set.
type Placement struct {
	Kind        PlacementKind `json:"kind"`
	Lon         float64       `json:"lon,omitempty"`
	Lat         float64       `json:"lat,omitempty"`
	ElevationM  float64       `json:"elevation_m,omitempty"`
	X           float64       `json:"x,omitempty"`
	Y           float64       `json:"y,omitempty"`
	RotationDeg float64       `json:"rotation_deg,omitempty"`
	Floor       string        `json:"floor,omitempty"`
	Store       string        `json:"store,omitempty"`
}

// Organization is the agency that runs the monitoring (for example a national volcano agency). It is the tenant boundary.
type Organization struct {
	ID          string `json:"id"`
	DisplayName string `json:"display_name"`
}

// OrgUnit is a unit of the organization. An observatory is a unit of kind "observatory".
// It owns sites, networks and assessments, and it has no coordinates of its own.
type OrgUnit struct {
	ID             string   `json:"id"`
	DisplayName    string   `json:"display_name"`
	Kind           string   `json:"kind"` // observatory
	OrganizationID string   `json:"organization_id"`
	VolcanoIDs     []string `json:"volcano_ids"` // volcanoes it is responsible for
}

// Volcano is identified by its Smithsonian Global Volcanism Program number.
type Volcano struct {
	ID             string         `json:"id"`
	Name           string         `json:"name,omitempty"`
	DisplayName    string         `json:"display_name"`
	GVPNumber      string         `json:"gvp_number"`
	Country        string         `json:"country"`
	Type           string         `json:"type"`
	Placement      Placement      `json:"placement"`
	Classification Classification `json:"classification"`
}

// Network is an FDSN network: a set of station sites that monitor one volcano or area, with one operating agency.
type Network struct {
	ID             string         `json:"id"`
	Name           string         `json:"name,omitempty"`
	Code           string         `json:"code"`
	DisplayName    string         `json:"display_name"`
	OrganizationID string         `json:"organization_id"`
	VolcanoIDs     []string       `json:"volcano_ids"`
	Classification Classification `json:"classification"`
}

// Site kinds. A kind describes a place; it does not decide what the place does (see Roles).
const (
	SiteOffice   = "office"
	SitePost     = "post"
	SiteStation  = "station"
	SiteRepeater = "repeater"
	SiteRoom     = "room"
	SiteDepot    = "depot"
)

// Site roles. A site can have several.
const (
	RoleOperationsCentre  = "operations-centre"
	RoleDataCentre        = "data-centre"
	RoleStaffedPost       = "staffed-post"
	RoleVisualObservation = "visual-observation"
	RoleInstrumentHost    = "instrument-host"
	RoleTelemetryHub      = "telemetry-hub"
	RoleEdgeCompute       = "edge-compute"
	RoleDepot             = "depot"
	RoleShelter           = "shelter"
)

// SiteKinds and SiteRoles list the accepted values.
var (
	SiteKinds = []string{SiteOffice, SitePost, SiteStation, SiteRepeater, SiteRoom, SiteDepot}
	SiteRoles = []string{RoleOperationsCentre, RoleDataCentre, RoleStaffedPost, RoleVisualObservation,
		RoleInstrumentHost, RoleTelemetryHub, RoleEdgeCompute, RoleDepot, RoleShelter}
)

// RoomPlan is the floor plan of a room site: a rectangle in metres, drawn at the room's placement in its parent.
type RoomPlan struct {
	Floor  string  `json:"floor"`
	WidthM float64 `json:"width_m"`
	DepthM float64 `json:"depth_m"`
	Use    string  `json:"use,omitempty"` // operations, server, lab, store, office, dormitory
}

// Site is a place. Station sites carry FDSN network and station codes; rooms have a parent site, a plan and a room
// placement inside the parent; every other site has a WGS 84 placement.
type Site struct {
	ID string `json:"id"`
	// Name is the site's full resource name; StationName, on a station site, is the station's, a resource of its
	// own (//registry.openkaldera.org/volcanoes/{volcano}/stations/{code}) that streams and grants hang from.
	Name           string         `json:"name,omitempty"`
	StationName    string         `json:"station_name,omitempty"`
	Kind           string         `json:"kind"`
	Roles          []string       `json:"roles"`
	DisplayName    string         `json:"display_name"`
	ParentID       string         `json:"parent_id,omitempty"`
	OwnerUnitID    string         `json:"owner_unit_id,omitempty"`
	Monitors       []string       `json:"monitors"`               // volcano IDs this place monitors or serves
	NetworkCode    string         `json:"network_code,omitempty"` // stations only
	Code           string         `json:"code,omitempty"`         // FDSN station code, stations only
	Disciplines    []string       `json:"disciplines,omitempty"`  // seismic, deformation, gas, weather, visual
	Plan           *RoomPlan      `json:"plan,omitempty"`         // rooms only
	Placement      Placement      `json:"placement"`
	Classification Classification `json:"classification"`
	// PlannedOnly is true for sites that are designed but not installed yet.
	PlannedOnly bool `json:"planned_only"`
	// RetiredAt is set when the place is no longer in use. It keeps its history but takes no new links,
	// rooms or equipment.
	RetiredAt     *time.Time `json:"retired_at,omitempty"`
	RetiredReason string     `json:"retired_reason,omitempty"`
}

func (s Site) Retired() bool { return s.RetiredAt != nil }

func (s Site) HasRole(role string) bool {
	for _, r := range s.Roles {
		if r == role {
			return true
		}
	}
	return false
}

// Instrument is a sensor or device installed at a site, or held in stock.
type Instrument struct {
	ID        string    `json:"id"`
	Name      string    `json:"name,omitempty"`
	SiteID    string    `json:"site_id"`
	Kind      string    `json:"kind"` // seismometer, tiltmeter, gnss, gas, weather, digitizer, radio, battery, solar, camera
	Model     string    `json:"model"`
	Serial    string    `json:"serial"`
	Placement Placement `json:"placement"` // kind local, inside the site enclosure
}

// SensorChannel is one measured stream. Location and Code follow FDSN channel naming (for example "00" and "HHZ").
// The telemetry channel_id is Code, qualified by the site.
type SensorChannel struct {
	ID string `json:"id"`
	// Name is the full name of the stream the channel records, when its code is an FDSN channel code.
	Name         string `json:"name,omitempty"`
	InstrumentID string `json:"instrument_id"`
	Location     string `json:"location"`
	Code         string `json:"code"`
	Unit         string `json:"unit"` // UCUM
	// TelemetryChannelID is the channel_id used on the telemetry stream (ingest, store, data API).
	TelemetryChannelID string  `json:"telemetry_channel_id"`
	SampleRateHz       float64 `json:"sample_rate_hz"`
}

var LinkKinds = []string{"radio", "cellular", "satellite", "fibre", "lan"}

// Link is a communications path between two sites. Routes are chains of links, for example a station's radio link
// to an observation post, and the post's link to the office.
type Link struct {
	ID         string `json:"id"`
	Name       string `json:"name,omitempty"`
	Kind       string `json:"kind"`
	FromSiteID string `json:"from_site_id"`
	ToSiteID   string `json:"to_site_id"`
	// Probe is how the gateways check the link from the office: a TCP connect to an address beyond it. Shown only
	// to precise_location_readers of both ends, since addresses reveal the network as much as coordinates do.
	Probe *LinkProbe `json:"probe,omitempty"`
}

type LinkProbe struct {
	Target string `json:"target"`         // host:port reached through the link
	SNMP   string `json:"snmp,omitempty"` // optional host:port of an SNMP v2c agent on the radio, for signal levels
	// OIDs names the signal levels to read over SNMP, e.g. "rssi_dbm": "1.3.6.1.4.1.41112.1.4.5.1.5.1".
	OIDs map[string]string `json:"oids,omitempty"`
}

// Asset is any tracked physical item. Its placement says where it is: a site (a room is a site), or a store.
// In a room site the placement is in room metres; at any other site it is local metres.
type Asset struct {
	ID        string    `json:"id"`
	Name      string    `json:"name,omitempty"`
	AssetTag  string    `json:"asset_tag"`
	Kind      string    `json:"kind"`
	Model     string    `json:"model"`
	Serial    string    `json:"serial"`
	Lifecycle string    `json:"lifecycle"` // in_stock, installed, in_repair, decommissioned
	SiteID    string    `json:"site_id,omitempty"`
	Placement Placement `json:"placement"`
	// OS is the operating system of a computer (kind edge-computer): linux, windows or other.
	OS string `json:"os,omitempty"`
}

// Acquisition is how an instrument's data reaches the platform: what reads it, on which computer, over which links,
// and where the data goes. Legacy scripts are recorded too, so every reader is known before it is migrated.
type Acquisition struct {
	ID            string   `json:"id"`
	Name          string   `json:"name,omitempty"`
	DisplayName   string   `json:"display_name"`
	InstrumentIDs []string `json:"instrument_ids"`
	// HostAssetID is the computer that runs it: an edge-computer asset, whose site is where it runs.
	HostAssetID string `json:"host_asset_id"`
	// Method: agent-driver (a built-in driver, configured), agent-program (an edge SDK program beside an agent),
	// gateway (a Scream! gateway), legacy-script (not managed by the platform yet).
	Method string `json:"method"`
	// StationCode is the station identity the agent or gateway reports as; required except for legacy scripts.
	StationCode string `json:"station_code,omitempty"`
	// Protocol: modbus-tcp, modbus-rtu-tcp, sdi12, serial, tcp, http, scream, other.
	Protocol string `json:"protocol"`
	// Endpoint is the device's address (host:port); shown only to precise_location_readers of its place or station.
	Endpoint string   `json:"endpoint,omitempty"`
	LinkIDs  []string `json:"link_ids,omitempty"`
	// Output: platform (through the agent or gateway), database (a legacy direct write) or file.
	Output       string `json:"output"`
	OutputDetail string `json:"output_detail,omitempty"` // for legacy: the database and table, or the path
	Software     string `json:"software,omitempty"`      // the script or program and its version
	// State: planned, legacy, migrating (old and new run side by side), managed, retired.
	State string `json:"state"`
	Notes string `json:"notes,omitempty"`
}

// Gateway is an acquisition gateway: a program in an office that reads data servers on the office network (its
// sources) and delivers their streams to the platform. What it reads and how each stream is named live here and
// reach it through its desired state; its file keeps only its id, its sources' addresses and its local paths.
type Gateway struct {
	// ID is the gateway's device id, the principal device:{id} it authenticates as.
	ID          string `json:"id"`
	DisplayName string `json:"display_name"`
	// HostAssetID is the computer it runs on (an edge-computer asset); its site decides who may see and change it.
	HostAssetID string `json:"host_asset_id,omitempty"`
	// CanarySID is the synthetic stream the gateway writes to prove the path end to end; empty for none.
	CanarySID string `json:"canary_sid,omitempty"`
	// LinkIDs are the links the gateway probes, by their probe addresses.
	LinkIDs []string        `json:"link_ids,omitempty"`
	Sources []GatewaySource `json:"sources"`
}

// GatewaySourceKinds lists the data servers a gateway can read.
var GatewaySourceKinds = []string{"scream", "seedlink"}

// GatewaySource is one data server the gateway reads and the mapping of its streams. ID matches the source of the
// same id in the gateway's file, where its address is.
type GatewaySource struct {
	ID      string          `json:"id"`
	Kind    string          `json:"kind"`
	Streams []GatewayStream `json:"streams"`
	// SeedLink is what a seedlink source asks its server for; edited here, it is applied live.
	SeedLink *GatewaySeedLink `json:"seedlink,omitempty"`
}

// GatewaySeedLink is the request of a SeedLink source: one connection to the server for all its stations.
type GatewaySeedLink struct {
	// Stations are NET_STA codes, without wildcards: each keeps its own sequence number to resume from.
	Stations []string `json:"stations"`
	// Select holds SeedLink selectors applied to every station ([LL]CCC[.T], ? as a wildcard, ! to exclude).
	Select []string `json:"select,omitempty"`
	// Begin (RFC 3339) is where a station starts the first time it is read; empty for the live data only.
	Begin string `json:"begin,omitempty"`
}

// GatewayStream maps one stream of a source to a platform stream. The source side depends on the kind: Scream!
// names a stream by the digitiser's system ID and its stream ID (status streams, ending in 00, map to log streams);
// SeedLink by its SEED network, station, location and channel codes.
type GatewayStream struct {
	SystemID string `json:"system_id,omitempty"`
	StreamID string `json:"stream_id,omitempty"`
	Network  string `json:"network,omitempty"`
	Station  string `json:"station,omitempty"`
	Location string `json:"location,omitempty"`
	Channel  string `json:"channel,omitempty"`
	SID      string `json:"sid"`
}

// GatewayProbe is a link probe as the gateway runs it.
type GatewayProbe struct {
	LinkID string            `json:"link_id"`
	Target string            `json:"target"`
	SNMP   string            `json:"snmp,omitempty"`
	OIDs   map[string]string `json:"oids,omitempty"`
}

// GatewayDesiredState is what the device service asks a gateway to run, built from the registry. Version is a digest
// of the rest: it changes exactly when the content does.
type GatewayDesiredState struct {
	Name      string          `json:"name,omitempty"`
	GatewayID string          `json:"gateway_id"`
	Version   string          `json:"version"`
	CanarySID string          `json:"canary_sid,omitempty"`
	Probes    []GatewayProbe  `json:"probes,omitempty"`
	Sources   []GatewaySource `json:"sources"`
}

// NetworkDocument is the full topology the registry serves to the console.
type NetworkDocument struct {
	Organization       Organization        `json:"organization"`
	Units              []OrgUnit           `json:"units"`
	Volcanoes          []Volcano           `json:"volcanoes"`
	Networks           []Network           `json:"networks"`
	Sites              []Site              `json:"sites"`
	Instruments        []Instrument        `json:"instruments"`
	SensorChannels     []SensorChannel     `json:"sensor_channels"`
	Links              []Link              `json:"links"`
	Assets             []Asset             `json:"assets"`
	Acquisitions       []Acquisition       `json:"acquisitions,omitempty"`
	Gateways           []Gateway           `json:"gateways,omitempty"`
	Events             []ObjectEvent       `json:"events,omitempty"`
	Attachments        []Attachment        `json:"attachments,omitempty"`
	Datasets           []Dataset           `json:"datasets,omitempty"`
	ManualObservations []ManualObservation `json:"manual_observations,omitempty"`
}

// ObjectEvent is one entry in the change log of an object: a site visit, a maintenance action, a
// lifecycle transition, a note. Entries are append-only. Corrections are new entries that reference the old one.
type ObjectEvent struct {
	ID         string    `json:"id"`
	At         time.Time `json:"at"`
	Actor      string    `json:"actor"`
	ObjectType string    `json:"object_type"` // site, asset, network, unit, volcano, instrument, dataset
	ObjectID   string    `json:"object_id"`
	// ObjectName is the object's full resource name, in responses; it is not part of the hash.
	ObjectName string `json:"object_name,omitempty"`
	// Kind is one of created, updated, transition, visit, maintenance, note, withdrawn, attachment,
	// attachment_removed, dataset, retired, restored, deleted, removed.
	Kind        string   `json:"kind"`
	Summary     string   `json:"summary"`
	Detail      string   `json:"detail,omitempty"`
	Attachments []string `json:"attachment_ids,omitempty"`
	// Corrects is the id of an earlier visit, maintenance or note entry on the same object that this one replaces
	//; kind "withdrawn" retracts it. Entries are never edited.
	Corrects string `json:"corrects,omitempty"`
	// PerformedAt may be before At. Concerns names what the work was done on when not the object itself.
	// PerformedBy may be a team or contractor rather than the entry's author.
	PerformedAt *time.Time `json:"performed_at,omitempty"`
	Concerns    string     `json:"concerns,omitempty"`
	WorkType    string     `json:"work_type,omitempty"`
	PerformedBy string     `json:"performed_by,omitempty"`
	// SiteID, on an asset's entries, is where the asset was when the entry was written. Set by the registry so a
	// place's work log can include work done on equipment there.
	SiteID string `json:"site_id,omitempty"`
	// PrevHash chains each entry to the one before it. Hash is SHA-256 over the entry with Hash empty.
	// A change to any past entry breaks the chain, so the log is tamper-evident.
	PrevHash string `json:"prev_hash"`
	Hash     string `json:"hash"`
}

var WorkTypes = []string{"inspection", "repair", "replacement", "calibration", "cleaning", "renovation", "installation", "other"}

// Attachment is a photo, video, document or survey file linked to an object. Content is stored by SHA-256.
type Attachment struct {
	ID             string         `json:"id"`
	Name           string         `json:"name,omitempty"`
	ObjectType     string         `json:"object_type"`
	ObjectID       string         `json:"object_id"`
	Kind           string         `json:"kind"` // photo, video, document, survey
	Filename       string         `json:"filename"`
	ContentType    string         `json:"content_type"`
	Size           int64          `json:"size"`
	SHA256         string         `json:"sha256"`
	CapturedAt     *time.Time     `json:"captured_at,omitempty"`
	Uploaded       time.Time      `json:"uploaded"`
	Uploader       string         `json:"uploader"`
	Classification Classification `json:"classification"`
	// MetadataStripped is true when location and camera metadata were removed before storage.
	MetadataStripped bool `json:"metadata_stripped"`
}

// Dataset is a survey or processed product: EDM, radar, GBInSAR, derived seismic products, manual inspection.
// Provenance is explicit: DerivedFrom lists the datasets it was produced from.
type Dataset struct {
	ID              string    `json:"id"`
	Name            string    `json:"name,omitempty"`
	Kind            string    `json:"kind"` // edm, radar, gbinsar, seismic_derived, manual, other
	Title           string    `json:"title"`
	SiteID          string    `json:"site_id,omitempty"`
	InstrumentID    string    `json:"instrument_id,omitempty"`
	CapturedFrom    time.Time `json:"captured_from"`
	CapturedTo      time.Time `json:"captured_to"`
	ProcessingLevel string    `json:"processing_level"` // raw, processed, derived
	DerivedFrom     []string  `json:"derived_from,omitempty"`
	Processor       string    `json:"processor,omitempty"`
	AttachmentIDs   []string  `json:"attachment_ids,omitempty"`
	Recorded        time.Time `json:"recorded"`
	Recorder        string    `json:"recorder"`
	Notes           string    `json:"notes,omitempty"`
}

// ManualObservation is a value read by a person: a gas reading, a visual crater observation, a
// manual level gauge. It is kept apart from sensor telemetry, with the method and observer recorded.
type ManualObservation struct {
	ID     string `json:"id"`
	SiteID string `json:"site_id"` // the site the value is about
	// ObservedFromSiteID is where the observer was, for example the observation post a crater was watched
	// from. Empty when the reading was taken at SiteID itself.
	ObservedFromSiteID string    `json:"observed_from_site_id,omitempty"`
	Parameter          string    `json:"parameter"`
	Value              float64   `json:"value"`
	Unit               string    `json:"unit"`
	Method             string    `json:"method"`
	Observer           string    `json:"observer"`
	ObservedAt         time.Time `json:"observed_at"`
	Recorded           time.Time `json:"recorded"`
	Recorder           string    `json:"recorder"`
	Notes              string    `json:"notes,omitempty"`
}

// Segment is one file of a segment stream (GNSS RINEX, camera image, spectrum): its bytes are in the object store at
// Key, content-addressed by SHA256, and only this record travels on the bus (topic segment.meta.v1).
type Segment struct {
	SID        string    `json:"sid"`
	Start      time.Time `json:"start"`
	End        time.Time `json:"end"`
	Format     string    `json:"format"`
	Size       int64     `json:"size"`
	SHA256     string    `json:"sha256"`
	Key        string    `json:"key"`
	Producer   string    `json:"producer"`
	ReceivedAt time.Time `json:"received_at"`
}
