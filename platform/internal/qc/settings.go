package qc

import (
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"regexp"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/ppsd"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

// QC's tuning is one settings document ("default") in the service's own database: the thresholds that raise flags,
// the patterns that read GPS and state of health from status text, the limits those readings are judged by, and the
// noise PSD's flags and bands.
// Fields left out take the engine's defaults.

const (
	SettingsKind  = "qc.tuning"
	DefaultScope  = "default"
	SettingsTable = "qc_settings"
)

// Tuning is the "default" document.
type Tuning struct {
	Grace           string  `json:"grace,omitempty"`
	MinRateHz       float64 `json:"min_rate_hz,omitempty"`
	ClipLevel       int32   `json:"clip_level,omitempty"`
	BaselineMinutes int     `json:"baseline_minutes,omitempty"`
	HistoryMinutes  int     `json:"history_minutes,omitempty"`
	DeadFactor      float64 `json:"dead_factor,omitempty"`
	DeadMinutes     int     `json:"dead_minutes,omitempty"`
	HighFactor      float64 `json:"high_factor,omitempty"`
	LatencyWarnS    float64 `json:"latency_warn_s,omitempty"`
	IncompleteBelow float64 `json:"incomplete_below,omitempty"`
	GPS             struct {
		LockedRe      string `json:"locked_re,omitempty"`
		UnlockedRe    string `json:"unlocked_re,omitempty"`
		UnlockedAfter string `json:"unlocked_after,omitempty"`
	} `json:"gps"`
	SOH struct {
		BatteryRe     string   `json:"battery_re,omitempty"`
		TemperatureRe string   `json:"temperature_re,omitempty"`
		MassRe        string   `json:"mass_re,omitempty"`
		BatteryWarnV  float64  `json:"battery_warn_v,omitempty"`
		BatteryFaultV float64  `json:"battery_fault_v,omitempty"`
		TempLowC      *float64 `json:"temp_low_c,omitempty"`
		TempHighC     *float64 `json:"temp_high_c,omitempty"`
		MassWarnPct   float64  `json:"mass_warn_pct,omitempty"`
		Stale         string   `json:"stale,omitempty"`
	} `json:"soh"`
	Noise struct {
		FlagHours         int         `json:"flag_hours,omitempty"`
		DeadBelowNLNMPct  float64     `json:"dead_below_nlnm_pct,omitempty"`
		NoisyAboveNHNMPct float64     `json:"noisy_above_nhnm_pct,omitempty"`
		MinCoverage       float64     `json:"min_coverage,omitempty"`
		Bands             []ppsd.Band `json:"bands,omitempty"`
	} `json:"noise"`
}

func duration(name, s string) (time.Duration, error) {
	if s == "" {
		return 0, nil
	}
	d, err := time.ParseDuration(s)
	if err != nil || d <= 0 {
		return 0, fmt.Errorf("%s: %q is not a positive duration (e.g. 90s, 5m)", name, s)
	}
	return d, nil
}

func pattern(name, s string, groups int) (*regexp.Regexp, error) {
	if s == "" {
		return nil, nil
	}
	re, err := regexp.Compile(s)
	if err != nil {
		return nil, fmt.Errorf("%s: %v", name, err)
	}
	if re.NumSubexp() < groups {
		return nil, fmt.Errorf("%s: needs at least %d capture groups", name, groups)
	}
	return re, nil
}

// Config turns the document into the engine's configuration.
func (t Tuning) Config() (Config, error) {
	var c Config
	var err error
	check := func(e error) {
		if err == nil {
			err = e
		}
	}
	d := func(name, s string) time.Duration { v, e := duration(name, s); check(e); return v }
	p := func(name, s string, groups int) *regexp.Regexp { v, e := pattern(name, s, groups); check(e); return v }
	c.Grace = d("grace", t.Grace)
	c.GPSUnlockedAfter = d("gps.unlocked_after", t.GPS.UnlockedAfter)
	c.SOHLimits.Stale = d("soh.stale", t.SOH.Stale)
	c.GPSLocked = p("gps.locked_re", t.GPS.LockedRe, 0)
	c.GPSUnlocked = p("gps.unlocked_re", t.GPS.UnlockedRe, 0)
	c.SOH.Battery = p("soh.battery_re", t.SOH.BatteryRe, 1)
	c.SOH.Temperature = p("soh.temperature_re", t.SOH.TemperatureRe, 1)
	c.SOH.MassPosition = p("soh.mass_re", t.SOH.MassRe, 2)
	if err != nil {
		return c, err
	}
	switch {
	case t.MinRateHz < 0, t.ClipLevel < 0, t.BaselineMinutes < 0, t.HistoryMinutes < 0, t.DeadMinutes < 0,
		t.DeadFactor < 0, t.HighFactor < 0, t.LatencyWarnS < 0, t.SOH.MassWarnPct < 0:
		return c, fmt.Errorf("thresholds cannot be negative")
	case t.IncompleteBelow < 0 || t.IncompleteBelow > 1:
		return c, fmt.Errorf("incomplete_below: %v is not a share between 0 and 1", t.IncompleteBelow)
	case t.DeadFactor >= 1:
		return c, fmt.Errorf("dead_factor: %v must be below 1 (a share of the baseline)", t.DeadFactor)
	case t.HighFactor != 0 && t.HighFactor <= 1:
		return c, fmt.Errorf("high_factor: %v must be above 1 (a multiple of the baseline)", t.HighFactor)
	case t.HistoryMinutes != 0 && t.BaselineMinutes > t.HistoryMinutes:
		return c, fmt.Errorf("baseline_minutes cannot exceed history_minutes")
	case t.SOH.BatteryWarnV != 0 && t.SOH.BatteryFaultV > t.SOH.BatteryWarnV:
		return c, fmt.Errorf("soh: battery_fault_v must not be above battery_warn_v")
	case (t.SOH.TempLowC == nil) != (t.SOH.TempHighC == nil):
		return c, fmt.Errorf("soh: give both temp_low_c and temp_high_c, or neither")
	case t.SOH.TempLowC != nil && *t.SOH.TempLowC >= *t.SOH.TempHighC:
		return c, fmt.Errorf("soh: temp_low_c must be below temp_high_c")
	}
	n := t.Noise
	c.Noise = ppsd.Config{FlagHours: n.FlagHours, DeadPct: n.DeadBelowNLNMPct, NoisyPct: n.NoisyAboveNHNMPct, MinCoverage: n.MinCoverage, Bands: n.Bands}
	if err := c.Noise.Check(); err != nil {
		return c, err
	}
	if c.Grace > 30*time.Minute {
		return c, fmt.Errorf("grace: at most 30m")
	}
	c.MinRate, c.ClipLevel = t.MinRateHz, t.ClipLevel
	c.BaselineMinutes, c.HistoryMinutes = t.BaselineMinutes, t.HistoryMinutes
	c.DeadFactor, c.DeadMinutes, c.HighFactor = t.DeadFactor, t.DeadMinutes, t.HighFactor
	c.LatencyWarn, c.IncompleteBelow = t.LatencyWarnS, t.IncompleteBelow
	c.SOHLimits.BatteryWarn, c.SOHLimits.BatteryFault, c.SOHLimits.MassWarn = t.SOH.BatteryWarnV, t.SOH.BatteryFaultV, t.SOH.MassWarnPct
	if t.SOH.TempLowC != nil {
		c.SOHLimits.TempLow, c.SOHLimits.TempHigh = *t.SOH.TempLowC, *t.SOH.TempHighC
	}
	return c, nil
}

// ValidateSettings checks one document and returns it normalised.
func ValidateSettings(scope string, doc json.RawMessage) (json.RawMessage, error) {
	if scope != DefaultScope {
		return nil, settingsdoc.Invalid("%q: QC has one scope, %q", scope, DefaultScope)
	}
	var t Tuning
	if err := settingsdoc.Decode(doc, &t); err != nil {
		return nil, settingsdoc.Invalid("%v", err)
	}
	if _, err := t.Config(); err != nil {
		return nil, settingsdoc.Invalid("%v", err)
	}
	return json.Marshal(t)
}

// ConfigFrom is the engine configuration the current documents give (defaults when there are none).
func ConfigFrom(cur map[string]settingsdoc.Entry) Config {
	e, ok := cur[DefaultScope]
	if !ok {
		return Config{}
	}
	var t Tuning
	if json.Unmarshal(e.Doc, &t) != nil {
		return Config{}
	}
	c, err := t.Config()
	if err != nil {
		return Config{}
	}
	return c
}

//go:embed migrations/*.sql
var migrationFiles embed.FS

// Schema is the settings database's migrations.
func Schema() settingsdoc.Schema {
	sub, _ := fs.Sub(migrationFiles, "migrations")
	return settingsdoc.Schema{Files: sub, MigrationTable: "qc_schema_migrations", LockKey: 0x71633030}
}

// TuningOf is the document that gives c, with every default written out.
func TuningOf(c Config) Tuning {
	c.defaults()
	var t Tuning
	t.Grace, t.MinRateHz, t.ClipLevel = c.Grace.String(), c.MinRate, c.ClipLevel
	t.BaselineMinutes, t.HistoryMinutes = c.BaselineMinutes, c.HistoryMinutes
	t.DeadFactor, t.DeadMinutes, t.HighFactor = c.DeadFactor, c.DeadMinutes, c.HighFactor
	t.LatencyWarnS, t.IncompleteBelow = c.LatencyWarn, c.IncompleteBelow
	t.GPS.LockedRe, t.GPS.UnlockedRe, t.GPS.UnlockedAfter = c.GPSLocked.String(), c.GPSUnlocked.String(), c.GPSUnlockedAfter.String()
	t.SOH.BatteryRe, t.SOH.TemperatureRe, t.SOH.MassRe = c.SOH.Battery.String(), c.SOH.Temperature.String(), c.SOH.MassPosition.String()
	l := c.SOHLimits
	t.SOH.BatteryWarnV, t.SOH.BatteryFaultV, t.SOH.MassWarnPct, t.SOH.Stale = l.BatteryWarn, l.BatteryFault, l.MassWarn, l.Stale.String()
	t.SOH.TempLowC, t.SOH.TempHighC = &l.TempLow, &l.TempHigh
	n := c.Noise
	n.Defaults()
	t.Noise.FlagHours, t.Noise.DeadBelowNLNMPct, t.Noise.NoisyAboveNHNMPct, t.Noise.MinCoverage, t.Noise.Bands = n.FlagHours, n.DeadPct, n.NoisyPct, n.MinCoverage, n.Bands
	return t
}
