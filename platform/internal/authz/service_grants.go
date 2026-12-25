package authz

// MainCatalogue is the catalogue every environment has.
const MainCatalogue = "catalogue:main"

// ServiceGrants are the built-in services' own grants, the same in every environment; `iam authz bootstrap` writes
// them with the model. Services that write derived streams (rsam, spectral, asl, lahar, gas) are writers on the
// platform, because their streams follow each site's stations.
var ServiceGrants = []Tuple{
	// Readers of the stations and stream inventory, and of external apps (device, ingest, data API, FDSN, QC, health)
	{User: "service:stations-reader", Relation: "viewer", Object: Platform},
	{User: "service:stations-reader", Relation: "precise_location_reader", Object: Platform},
	{User: "service:health", Relation: "viewer", Object: Platform},

	// Noise PSD backfills read the archive through FDSN dataselect.
	{User: "service:qc", Relation: "viewer", Object: Platform},

	// Services that drive the device service
	{User: "service:fleet", Relation: "operator", Object: Platform},
	{User: "service:access", Relation: "operator", Object: Platform},
	// Live: sends camera clip requests to stations, reads catalogue events and alarms for its trigger rules
	{User: "service:live", Relation: "operator", Object: Platform},
	{User: "service:live", Relation: "viewer", Object: MainCatalogue},

	{User: "service:rsam", Relation: "viewer", Object: Platform},
	{User: "service:rsam", Relation: "writer", Object: Platform},
	{User: "service:spectral", Relation: "viewer", Object: Platform},
	{User: "service:spectral", Relation: "writer", Object: Platform},

	// Event applications
	{User: "service:magnitude", Relation: "viewer", Object: Platform},
	{User: "service:magnitude", Relation: "measurer", Object: Platform},
	{User: "service:locator", Relation: "viewer", Object: Platform},
	{User: "service:locator", Relation: "locator", Object: Platform},
	{User: "service:locator", Relation: "analyst", Object: MainCatalogue}, // the associator's automatic events
	{User: "service:classifier", Relation: "viewer", Object: Platform},
	{User: "service:classifier", Relation: "classifier", Object: Platform},
	{User: "service:detector", Relation: "viewer", Object: Platform},
	{User: "service:detector", Relation: "analyst", Object: MainCatalogue},
	{User: "service:detector", Relation: "signaller", Object: Platform}, // its swarm notices
	{User: "service:mlpicker", Relation: "viewer", Object: Platform},
	{User: "service:mlpicker", Relation: "analyst", Object: MainCatalogue},
	{User: "service:similarity", Relation: "viewer", Object: Platform},
	{User: "service:similarity", Relation: "analyst", Object: MainCatalogue},
	{User: "service:momenttensor", Relation: "viewer", Object: Platform},
	{User: "service:momenttensor", Relation: "measurer", Object: Platform},

	{User: "service:planner", Relation: "viewer", Object: Platform},
	{User: "service:deformation", Relation: "viewer", Object: Platform},
	{User: "service:deformation", Relation: "precise_location_reader", Object: Platform},

	// Twin: precise locations for coverage
	{User: "service:twin", Relation: "viewer", Object: Platform},
	{User: "service:twin", Relation: "precise_location_reader", Object: Platform},
	{User: "service:twin", Relation: "viewer", Object: MainCatalogue},

	// Aviation: operator to send through Broadcast
	{User: "service:aviation", Relation: "operator", Object: Platform},

	{User: "service:lahar", Relation: "viewer", Object: Platform},
	{User: "service:lahar", Relation: "writer", Object: Platform},
	{User: "service:gas", Relation: "viewer", Object: Platform},
	{User: "service:gas", Relation: "writer", Object: Platform},
	{User: "service:gas", Relation: "viewer", Object: MainCatalogue},
	{User: "service:thermal", Relation: "viewer", Object: Platform},

	// ASL: precise positions for distances, writer of its DR streams
	{User: "service:asl", Relation: "viewer", Object: Platform},
	{User: "service:asl", Relation: "precise_location_reader", Object: Platform},
	{User: "service:asl", Relation: "writer", Object: Platform},
	{User: "service:asl", Relation: "viewer", Object: MainCatalogue},

	{User: "service:obslog", Relation: "viewer", Object: Platform},
	{User: "service:obslog", Relation: "operator", Object: Platform},
	{User: "service:obslog", Relation: "viewer", Object: MainCatalogue},
	{User: "service:alarms", Relation: "viewer", Object: Platform},
	{User: "service:alarms", Relation: "operator", Object: Platform},
	{User: "service:alarms", Relation: "viewer", Object: MainCatalogue},
	{User: "service:forecast", Relation: "viewer", Object: Platform},
	{User: "service:forecast", Relation: "viewer", Object: MainCatalogue},

	// Infrasound: precise element positions for array geometry, analyst in main to post explosions
	{User: "service:infrasound", Relation: "viewer", Object: Platform},
	{User: "service:infrasound", Relation: "precise_location_reader", Object: Platform},
	{User: "service:infrasound", Relation: "analyst", Object: MainCatalogue},

	// The assistant acts for the people using its app, with delegated tokens IAM narrows to what the app declared.
	{User: "service:assistant", Relation: "delegator", Object: "app:assistant"},
}
