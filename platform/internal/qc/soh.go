package qc

import (
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

// State of health: battery voltage, temperature and mass positions, read per station from the digitiser's status
// text (the LOG stream). Readings are irregular: one per status block that carries them.

// SOHPatterns extract readings from status text. Each regexp's last submatch is the number; MassPosition's first
// submatch is the component (Z, N, E, or U, V, W). The defaults match common wordings; the settings can replace them.
type SOHPatterns struct {
	Battery      *regexp.Regexp
	Temperature  *regexp.Regexp
	MassPosition *regexp.Regexp
}

func DefaultSOHPatterns() SOHPatterns {
	return SOHPatterns{
		Battery:      regexp.MustCompile(`(?i)\b(?:batt(?:ery)?|supply|input|power)\b[^\d\n-]{0,24}(-?\d+(?:\.\d+)?)\s*V\b`),
		Temperature:  regexp.MustCompile(`(?i)\btemp(?:erature)?\b[^\d\n-]{0,24}(-?\d+(?:\.\d+)?)\s*°?\s*C\b`),
		MassPosition: regexp.MustCompile(`(?i)\bmass\s*pos(?:ition)?\b\s*([ZNEUVW])\b[^\d\n-]{0,12}(-?\d+(?:\.\d+)?)\s*%`),
	}
}

// SOHLimits decide the flags.
type SOHLimits struct {
	BatteryWarn, BatteryFault float64 // volts, below; defaults 12.0 and 11.5 (a 12 V lead-acid system)
	TempLow, TempHigh         float64 // °C, outside; defaults -5 and 55
	MassWarn                  float64 // |%| of full range; default 50 (recentre the masses)
	Stale                     time.Duration
}

func (l *SOHLimits) defaults() {
	if l.BatteryWarn == 0 {
		l.BatteryWarn = 12.0
	}
	if l.BatteryFault == 0 {
		l.BatteryFault = 11.5
	}
	if l.TempLow == 0 && l.TempHigh == 0 {
		l.TempLow, l.TempHigh = -5, 55
	}
	if l.MassWarn == 0 {
		l.MassWarn = 50
	}
	if l.Stale == 0 {
		l.Stale = 15 * time.Minute
	}
}

// SOHReading is one status block's readings for a station. Absent values are nil.
type SOHReading struct {
	Station      string             `json:"station"` // NET_STA
	At           time.Time          `json:"at"`
	BatteryV     *float64           `json:"battery_v,omitempty"`
	TemperatureC *float64           `json:"temperature_c,omitempty"`
	MassPos      map[string]float64 `json:"mass_position_pct,omitempty"`
}

// SOHState is a station's latest readings and flags.
type SOHState struct {
	SOHReading
	Flags []Flag `json:"flags"`
}

// ParseSOH reads one status text. It returns nil when the text carries no readings.
func ParseSOH(p SOHPatterns, station string, at time.Time, text string) *SOHReading {
	r := &SOHReading{Station: station, At: at}
	num := func(m []string) (float64, bool) {
		if len(m) == 0 {
			return 0, false
		}
		v, err := strconv.ParseFloat(m[len(m)-1], 64)
		return v, err == nil && !math.IsNaN(v) && !math.IsInf(v, 0)
	}
	found := false
	if p.Battery != nil {
		if v, ok := num(p.Battery.FindStringSubmatch(text)); ok && v > 0 && v < 100 {
			r.BatteryV, found = &v, true
		}
	}
	if p.Temperature != nil {
		if v, ok := num(p.Temperature.FindStringSubmatch(text)); ok && v > -60 && v < 120 {
			r.TemperatureC, found = &v, true
		}
	}
	if p.MassPosition != nil {
		for _, m := range p.MassPosition.FindAllStringSubmatch(text, -1) {
			if v, ok := num(m); ok && math.Abs(v) <= 100 {
				if r.MassPos == nil {
					r.MassPos = map[string]float64{}
				}
				r.MassPos[strings.ToUpper(m[1])] = v
				found = true
			}
		}
	}
	if !found {
		return nil
	}
	return r
}

// sohFlags judges a reading against the limits.
func sohFlags(r SOHReading, l SOHLimits, now time.Time) []Flag {
	flags := []Flag{}
	if now.Sub(r.At) > l.Stale {
		return append(flags, Flag{Kind: "soh-stale", Severity: Warning, Since: r.At, Detail: "no state of health for " + now.Sub(r.At).Round(time.Minute).String()})
	}
	if b := r.BatteryV; b != nil {
		switch {
		case *b < l.BatteryFault:
			flags = append(flags, Flag{Kind: "battery-low", Severity: Fault, Since: r.At, Detail: ftoa(*b) + " V, below " + ftoa(l.BatteryFault) + " V"})
		case *b < l.BatteryWarn:
			flags = append(flags, Flag{Kind: "battery-low", Severity: Warning, Since: r.At, Detail: ftoa(*b) + " V, below " + ftoa(l.BatteryWarn) + " V"})
		}
	}
	if t := r.TemperatureC; t != nil && (*t < l.TempLow || *t > l.TempHigh) {
		flags = append(flags, Flag{Kind: "temperature", Severity: Warning, Since: r.At, Detail: ftoa(*t) + " °C"})
	}
	comps := make([]string, 0, len(r.MassPos))
	for c := range r.MassPos {
		comps = append(comps, c)
	}
	sort.Strings(comps)
	for _, c := range comps {
		if v := r.MassPos[c]; math.Abs(v) > l.MassWarn {
			flags = append(flags, Flag{Kind: "mass-position", Severity: Warning, Since: r.At,
				Detail: c + " at " + ftoa(v) + "% of range: recentre the masses"})
		}
	}
	return flags
}

// addSOH keeps a station's latest readings (called from status with the engine lock held). Readings in one block may
// be partial; each value keeps its latest.
func (e *Engine) addSOH(rec *mseed3.Record, station string) {
	r := ParseSOH(e.cfg.SOH, station, rec.Start, string(rec.Text))
	if r == nil {
		return
	}
	cur := e.soh[station]
	if cur == nil {
		e.soh[station] = r
		e.sohNew = append(e.sohNew, *r)
		return
	}
	if r.At.Before(cur.At) {
		return
	}
	if r.BatteryV != nil {
		cur.BatteryV = r.BatteryV
	}
	if r.TemperatureC != nil {
		cur.TemperatureC = r.TemperatureC
	}
	for c, v := range r.MassPos {
		if cur.MassPos == nil {
			cur.MassPos = map[string]float64{}
		}
		cur.MassPos[c] = v
	}
	cur.At = r.At
	e.sohNew = append(e.sohNew, *r)
}

// SOH returns every station's latest readings with their flags.
func (e *Engine) SOH(now time.Time) []SOHState {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := make([]SOHState, 0, len(e.soh))
	for _, r := range e.soh {
		c := *r
		if r.MassPos != nil {
			c.MassPos = map[string]float64{}
			for k, v := range r.MassPos {
				c.MassPos[k] = v
			}
		}
		out = append(out, SOHState{SOHReading: c, Flags: sohFlags(c, e.cfg.SOHLimits, now)})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Station < out[j].Station })
	return out
}

// TakeSOHReadings returns the readings received since the last call, for storage.
func (e *Engine) TakeSOHReadings() []SOHReading {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := e.sohNew
	e.sohNew = nil
	return out
}

// Limits returns the thresholds QC applies, for clients that show them (one source of truth).
func (e *Engine) Limits() map[string]float64 {
	e.mu.Lock()
	l := e.cfg.SOHLimits
	e.mu.Unlock()
	return map[string]float64{"battery_fault_v": l.BatteryFault, "battery_warning_v": l.BatteryWarn,
		"mass_position_warning_pct": l.MassWarn, "temperature_low_c": l.TempLow, "temperature_high_c": l.TempHigh}
}
