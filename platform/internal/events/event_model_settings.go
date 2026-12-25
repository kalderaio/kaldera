package events

import (
	"fmt"
	"slices"
)

const (
	defaultMaxAutomaticOrigins = 20
	defaultPickRetentionDays   = 30
)

// PickSettings: unassociated picks are kept RetentionDays, so they can be associated again after a relocation or a
// model change; the associator groups them into automatic events.
type PickSettings struct {
	RetentionDays int                `json:"retention_days"`
	Associator    AssociatorSettings `json:"associator"`
}

// AssociatorSettings tune the travel-time grid associator: a candidate event needs MinP P picks on MinStations
// stations whose times fit a source on the grid (GridKm spacing over the location search volume) within the
// tolerances; picks are taken in windows of WindowS.
type AssociatorSettings struct {
	Enabled     bool    `json:"enabled"`
	MinStations int     `json:"min_stations"`
	MinP        int     `json:"min_p"`
	PToleranceS float64 `json:"p_tolerance_s"`
	SToleranceS float64 `json:"s_tolerance_s"`
	GridKm      float64 `json:"grid_km"`
	WindowS     float64 `json:"window_s"`
}

// MomentTensorSettings tune the waveform moment-tensor inversion: automatic runs (Enabled) for events of at least
// AutoMinMagnitude with a preferred origin; the stations, channels, band and velocity model (a location model by
// name; empty: location.model) it inverts with.
type MomentTensorSettings struct {
	Enabled          bool       `json:"enabled"`
	AutoMinMagnitude float64    `json:"auto_min_magnitude"`
	Stations         []string   `json:"stations"`
	Channels         string     `json:"channels"`
	BandHz           [2]float64 `json:"band_hz"`
	Model            string     `json:"model"`
	InversionType    string     `json:"inversion_type"`
	MinStations      int        `json:"min_stations"`
	MaxDistanceKm    float64    `json:"max_distance_km"`
	MaxTimeShiftS    float64    `json:"max_time_shift_s"`
	WindowS          float64    `json:"window_s"`
}

var inversionTypes = map[string]bool{"full": true, "deviatoric": true, "double_couple": true}

// pickRetentionDays is how long the volcano's unassociated picks are kept.
func (v Volcano) pickRetentionDays() int {
	if v.Picks == nil || v.Picks.RetentionDays == 0 {
		return defaultPickRetentionDays
	}
	return v.Picks.RetentionDays
}

func (v Volcano) maxAutomaticOrigins() int {
	if v.Location == nil || v.Location.MaxAutomaticOrigins == 0 {
		return defaultMaxAutomaticOrigins
	}
	return v.Location.MaxAutomaticOrigins
}

func (v *Volcano) checkEventModel() error {
	if p := v.Picks; p != nil {
		if p.RetentionDays == 0 {
			p.RetentionDays = defaultPickRetentionDays
		}
		if p.RetentionDays < 1 || p.RetentionDays > 3650 {
			return fmt.Errorf("picks: retention_days must be 1 to 3650")
		}
		a := &p.Associator
		if a.MinStations == 0 {
			a.MinStations = 3
		}
		if a.MinP == 0 {
			a.MinP = 3
		}
		if a.PToleranceS == 0 {
			a.PToleranceS = 0.5
		}
		if a.SToleranceS == 0 {
			a.SToleranceS = 1
		}
		if a.GridKm == 0 {
			a.GridKm = 1
		}
		if a.WindowS == 0 {
			a.WindowS = 30
		}
		if a.MinStations < 2 || a.MinStations > 50 || a.MinP < 2 || a.MinP > 50 {
			return fmt.Errorf("picks associator: min_stations and min_p must be 2 to 50")
		}
		if !(a.PToleranceS > 0 && a.PToleranceS <= 5 && a.SToleranceS > 0 && a.SToleranceS <= 10) {
			return fmt.Errorf("picks associator: p_tolerance_s 0 to 5 s, s_tolerance_s 0 to 10 s")
		}
		if !(a.GridKm >= 0.1 && a.GridKm <= 10 && a.WindowS >= 5 && a.WindowS <= 600) {
			return fmt.Errorf("picks associator: grid_km 0.1 to 10, window_s 5 to 600")
		}
		if a.Enabled && v.Location == nil {
			return fmt.Errorf("picks associator: needs the volcano's location settings (summit and velocity model)")
		}
	}
	if m := v.MomentTensor; m != nil {
		if m.AutoMinMagnitude == 0 {
			m.AutoMinMagnitude = 2.5
		}
		if m.Channels == "" {
			m.Channels = "HH?"
		}
		if m.BandHz == [2]float64{} {
			m.BandHz = [2]float64{0.05, 0.5}
		}
		if m.InversionType == "" {
			m.InversionType = "deviatoric"
		}
		if m.MinStations == 0 {
			m.MinStations = 3
		}
		if m.MaxDistanceKm == 0 {
			m.MaxDistanceKm = 50
		}
		if m.MaxTimeShiftS == 0 {
			m.MaxTimeShiftS = 2
		}
		if m.WindowS == 0 {
			m.WindowS = 60
		}
		if !(m.AutoMinMagnitude >= -2 && m.AutoMinMagnitude <= 9) {
			return fmt.Errorf("moment_tensor: auto_min_magnitude must be -2 to 9")
		}
		if !channelPatRe.MatchString(m.Channels) || len(m.Channels) != 3 {
			return fmt.Errorf("moment_tensor: channels is a three-character pattern (HH?)")
		}
		if err := band("moment_tensor band_hz", m.BandHz); err != nil {
			return err
		}
		if !inversionTypes[m.InversionType] {
			return fmt.Errorf("moment_tensor: inversion_type is full, deviatoric or double_couple")
		}
		if m.MinStations < 1 || m.MinStations > 50 || !(m.MaxDistanceKm > 0 && m.MaxDistanceKm <= 500) {
			return fmt.Errorf("moment_tensor: min_stations 1 to 50, max_distance_km 0 to 500")
		}
		if !(m.MaxTimeShiftS >= 0 && m.MaxTimeShiftS <= 10 && m.WindowS >= 5 && m.WindowS <= 600) {
			return fmt.Errorf("moment_tensor: max_time_shift_s 0 to 10, window_s 5 to 600")
		}
		for _, s := range m.Stations {
			if !slices.Contains(v.Stations, s) {
				return fmt.Errorf("moment_tensor: station %q is not one of the volcano's stations", s)
			}
		}
		if m.Model != "" && !slices.Contains(modelNames(v.Location), m.Model) {
			return fmt.Errorf("moment_tensor: model %q is not one of the volcano's location models", m.Model)
		}
	}
	return nil
}
