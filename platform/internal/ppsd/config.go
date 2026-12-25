package ppsd

import "fmt"

// Band is a period band whose noise level is reported (the median PSD averaged over the band).
type Band struct {
	Name       string  `json:"name"`
	MinPeriodS float64 `json:"min_period_s"`
	MaxPeriodS float64 `json:"max_period_s"`
}

// Config holds the thresholds of the channel flags and the reported bands. Zero values take the defaults.
type Config struct {
	FlagHours   int     // the flags read the median of the segments that started in the last FlagHours; default 6
	DeadPct     float64 // median below the NLNM at this share of periods, in percent, is dead; default 50
	NoisyPct    float64 // median above the NHNM at this share of periods is noisy; default 50
	MinCoverage float64 // share of an hour's windows a segment needs to be kept; default 0.75
	Bands       []Band
}

// MaxBands is how many bands a configuration may report.
const MaxBands = 12

// DefaultBands are the cultural band (1 to 10 Hz) and the secondary and primary microseisms.
func DefaultBands() []Band {
	return []Band{
		{Name: "cultural", MinPeriodS: 0.1, MaxPeriodS: 1},
		{Name: "microseism-secondary", MinPeriodS: 2, MaxPeriodS: 8},
		{Name: "microseism-primary", MinPeriodS: 10, MaxPeriodS: 20},
	}
}

func (c *Config) Defaults() {
	if c.FlagHours == 0 {
		c.FlagHours = 6
	}
	if c.DeadPct == 0 {
		c.DeadPct = 50
	}
	if c.NoisyPct == 0 {
		c.NoisyPct = 50
	}
	if c.MinCoverage == 0 {
		c.MinCoverage = 0.75
	}
	if len(c.Bands) == 0 {
		c.Bands = DefaultBands()
	}
}

// Check reports the first invalid value.
func (c Config) Check() error {
	switch {
	case c.FlagHours < 0 || c.FlagHours > 168:
		return fmt.Errorf("noise.flag_hours: %d is not between 1 and 168", c.FlagHours)
	case c.DeadPct < 0 || c.DeadPct > 100:
		return fmt.Errorf("noise.dead_below_nlnm_pct: %v is not a percentage", c.DeadPct)
	case c.NoisyPct < 0 || c.NoisyPct > 100:
		return fmt.Errorf("noise.noisy_above_nhnm_pct: %v is not a percentage", c.NoisyPct)
	case c.MinCoverage < 0 || c.MinCoverage > 1:
		return fmt.Errorf("noise.min_coverage: %v is not a share between 0 and 1", c.MinCoverage)
	}
	if len(c.Bands) > MaxBands {
		return fmt.Errorf("noise.bands: at most %d bands", MaxBands)
	}
	seen := map[string]bool{}
	for _, b := range c.Bands {
		switch {
		case b.Name == "":
			return fmt.Errorf("noise.bands: every band needs a name")
		case seen[b.Name]:
			return fmt.Errorf("noise.bands: %q is named twice", b.Name)
		case !(b.MinPeriodS > 0) || b.MaxPeriodS <= b.MinPeriodS:
			return fmt.Errorf("noise.bands: %q needs 0 < min_period_s < max_period_s", b.Name)
		case b.MaxPeriodS > Period(KMax) || b.MinPeriodS < Period(KMin):
			return fmt.Errorf("noise.bands: %q must lie between %.3g s and %.3g s", b.Name, Period(KMin), Period(KMax))
		}
		seen[b.Name] = true
	}
	return nil
}
