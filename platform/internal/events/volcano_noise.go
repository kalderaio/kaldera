package events

import (
	"fmt"
	"slices"
	"strings"
)

// NoiseSettings tune ambient-noise monitoring (the forecast service): daily correlations of station pairs
// ("NET.A-NET.B") and autocorrelations of single stations ("NET.A") on the volcano's stations, and dv/v by stretching.
type NoiseSettings struct {
	Enabled       bool       `json:"enabled"`
	Pairs         []string   `json:"pairs"`
	Channel       string     `json:"channel"`
	BandHz        [2]float64 `json:"band_hz"`
	MaxLagS       float64    `json:"max_lag_s"`
	CodaS         [2]float64 `json:"coda_s"`
	StackDays     int        `json:"stack_days"`
	ReferenceDays int        `json:"reference_days"` // 0: every stored day
	MaxStretch    float64    `json:"max_stretch"`
	LookbackDays  int        `json:"lookback_days"`
}

func (p *NoiseSettings) check(volcanoStations []string) error {
	if p.Channel == "" {
		p.Channel = "HHZ"
	}
	if p.BandHz == [2]float64{} {
		p.BandHz = [2]float64{0.5, 2}
	}
	if p.MaxLagS == 0 {
		p.MaxLagS = 30
	}
	if p.CodaS == [2]float64{} {
		p.CodaS = [2]float64{5, 25}
	}
	if p.StackDays == 0 {
		p.StackDays = 5
	}
	if p.MaxStretch == 0 {
		p.MaxStretch = 0.02
	}
	if p.LookbackDays == 0 {
		p.LookbackDays = 30
	}
	if p.Pairs == nil {
		p.Pairs = []string{}
	}
	seen := map[string]bool{}
	for _, pair := range p.Pairs {
		parts := strings.Split(pair, "-")
		if len(parts) > 2 || seen[pair] || (len(parts) == 2 && parts[0] == parts[1]) {
			return fmt.Errorf("noise pairs: %q is not a unique NET.A-NET.B pair or NET.A station", pair)
		}
		for _, s := range parts {
			if !stationCodeRe.MatchString(s) || !slices.Contains(volcanoStations, s) {
				return fmt.Errorf("noise pairs: %s is not one of the volcano's stations", s)
			}
		}
		seen[pair] = true
	}
	switch {
	case len(p.Pairs) > 50:
		return fmt.Errorf("noise: at most 50 pairs")
	case !seedChannelRe.MatchString(p.Channel):
		return fmt.Errorf("noise: channel is three letters or digits")
	case !(p.BandHz[0] >= 0.05 && p.BandHz[1] > p.BandHz[0] && p.BandHz[1] <= 10):
		return fmt.Errorf("noise: band_hz is [low, high] with 0.05 <= low < high <= 10")
	case !(p.MaxLagS >= 5 && p.MaxLagS <= 300):
		return fmt.Errorf("noise: max_lag_s must be 5 to 300")
	case !(p.CodaS[0] >= 0 && p.CodaS[1] > p.CodaS[0] && p.CodaS[1] <= p.MaxLagS):
		return fmt.Errorf("noise: coda_s is [start, end] with 0 <= start < end <= max_lag_s")
	case p.StackDays < 1 || p.StackDays > 60:
		return fmt.Errorf("noise: stack_days must be 1 to 60")
	case p.ReferenceDays < 0 || p.ReferenceDays > 365:
		return fmt.Errorf("noise: reference_days must be 0 to 365")
	case !(p.MaxStretch >= 0.001 && p.MaxStretch <= 0.1):
		return fmt.Errorf("noise: max_stretch must be 0.001 to 0.1")
	case p.LookbackDays < 1 || p.LookbackDays > 365:
		return fmt.Errorf("noise: lookback_days must be 1 to 365")
	case p.Enabled && len(p.Pairs) == 0:
		return fmt.Errorf("noise: needs at least one pair or station when enabled")
	}
	return nil
}
