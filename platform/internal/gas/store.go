package gas

import (
	"time"

	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

type (
	tx = docstore.Tx
	// Store keeps the service's documents.
	Store = docstore.Store
)

func NewMemoryStore() Store { return docstore.NewMemory() }

func sortAt(t time.Time, id string) string { return docstore.Stamp(t) + " " + id }

var (
	kInstruments = docstore.Kind{Table: "gas_instruments", Cols: []string{"volcano_id"}, Index: func(v any) map[string]string {
		return map[string]string{"volcano_id": v.(*Instrument).VolcanoID}
	}}
	kScans = docstore.Kind{Table: "gas_scans", Cols: []string{"volcano_id", "instrument_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		x := v.(*Scan)
		return map[string]string{"volcano_id": x.VolcanoID, "instrument_id": x.InstrumentID, "sort_at": sortAt(x.StartedAt, x.ID)}
	}}
	kProfiles  = docstore.Kind{Table: "gas_scan_profiles"}
	kTraverses = docstore.Kind{Table: "gas_traverses", Cols: []string{"volcano_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		x := v.(*Traverse)
		return map[string]string{"volcano_id": x.VolcanoID, "sort_at": sortAt(x.StartedAt, x.ID)}
	}}
	kReadings = docstore.Kind{Table: "gas_readings", Cols: []string{"volcano_id", "instrument_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		x := v.(*Reading)
		return map[string]string{"volcano_id": x.VolcanoID, "instrument_id": x.InstrumentID, "sort_at": sortAt(x.At, x.ID)}
	}}
	kFumaroles = docstore.Kind{Table: "gas_fumaroles", Cols: []string{"volcano_id"}, Index: func(v any) map[string]string {
		return map[string]string{"volcano_id": v.(*Fumarole).VolcanoID}
	}}
	kCampaigns = docstore.Kind{Table: "gas_campaigns", Cols: []string{"volcano_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		x := v.(*Campaign)
		return map[string]string{"volcano_id": x.VolcanoID, "sort_at": x.StartedOn + " " + x.ID}
	}}
	kSamples = docstore.Kind{Table: "gas_samples", Cols: []string{"campaign_id", "fumarole_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		x := v.(*Sample)
		return map[string]string{"campaign_id": x.CampaignID, "fumarole_id": x.FumaroleID, "sort_at": sortAt(x.CollectedAt, x.ID)}
	}}
	kThresholds = docstore.Kind{Table: "gas_thresholds"}
	kAlarms     = docstore.Kind{Table: "gas_alarms", Cols: []string{"volcano_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		x := v.(*AlarmRecord)
		return map[string]string{"volcano_id": x.VolcanoID, "sort_at": sortAt(x.Since, x.ID)}
	}}
)

var allKinds = []docstore.Kind{kInstruments, kScans, kProfiles, kTraverses, kReadings, kFumaroles, kCampaigns, kSamples, kThresholds, kAlarms}
