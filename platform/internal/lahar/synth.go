package lahar

import (
	"context"
	"log/slog"
	"math"
	"time"
)

// Simulated signals for the sample: afternoon showers on most days, a storm over the southern catchments peaking
// 40 minutes before the sample was written, an older storm a week before it, telemetry gaps, and the sample's flow
// detections as pulses at their detectors. Deterministic for a given sample time.

func hash(xs ...float64) float64 {
	h := uint32(2166136261)
	for _, x := range xs {
		h ^= uint32(int32(math.Floor(x * 1000)))
		h *= 16777619
		h ^= h >> 13
	}
	return float64(h%100000) / 100000
}

func seedOf(id string) float64 {
	s := 0
	for _, ch := range id {
		s += int(ch)
	}
	return float64(s)
}

var (
	stormPeak    = map[string]float64{"rg-summit": 30, "rg-st03": 60, "rg-upper": 70, "rg-charlie": 18, "rg-delta": 12, "rg-bravo": 6, "rg-echo": 5}
	showerFactor = map[string]float64{"rg-summit": 1.3, "rg-st03": 1.1, "rg-upper": 1, "rg-charlie": 0.9, "rg-delta": 0.7, "rg-bravo": 0.8, "rg-echo": 0.6}
	background   = map[string]float64{"afm": 80, "seismic": 120, "water_level": 35}
)

func gauss(t, at, sigma time.Duration) float64 {
	x := float64(t-at) / float64(sigma)
	return math.Exp(-0.5 * x * x)
}

type synth struct{ seeded time.Time }

func (s synth) rel(t time.Time) time.Duration { return t.Sub(s.seeded) }

// intensity in mm/h at a gauge at a moment, before gaps.
func (s synth) intensity(gauge string, t time.Time, lon float64) float64 {
	peak, ok := stormPeak[gauge]
	if !ok {
		peak = 10 + math.Mod(seedOf(gauge), 20)
	}
	factor, ok := showerFactor[gauge]
	if !ok {
		factor = 0.8
	}
	d := s.rel(t)
	day := 24 * time.Hour
	v := peak * gauss(d, -40*time.Minute, 35*time.Minute)
	if d > -40*time.Minute && d < 90*time.Minute {
		v += 2.5 * factor
	}
	v += 45 * factor * gauss(d, -7*day-2*time.Hour, 40*time.Minute)
	offset := time.Duration(math.Round(lon/15)) * time.Hour
	local := t.Add(offset)
	dayN := float64(local.Unix() / 86400)
	if hash(dayN, 7) < 0.55 && (d > 6*time.Hour || d < -6*time.Hour) {
		dayStart := time.Unix(int64(dayN)*86400, 0).UTC().Add(-offset)
		start := dayStart.Add(time.Duration((13 + hash(dayN, 11)*3) * float64(time.Hour)))
		dur := time.Duration((1 + hash(dayN, 13)*2) * float64(time.Hour))
		p := (4 + hash(dayN, 17)*26) * factor * (0.7 + hash(dayN, seedOf(gauge))*0.6)
		v += p * gauss(t.Sub(start), dur/2, dur/4)
	}
	if v < 0.15 {
		return 0
	}
	return v
}

// gaugeMissing: the sample's telemetry gaps; Delta stopped reporting 50 minutes before the sample was written.
func (s synth) gaugeMissing(gauge string, t time.Time) bool {
	d := s.rel(t)
	switch gauge {
	case "rg-bravo":
		return d >= -9*time.Hour && d < -6*time.Hour
	case "rg-delta":
		return d >= -50*time.Minute
	case "rg-summit":
		return d >= -69*time.Hour && d < -67*time.Hour-30*time.Minute
	}
	return false
}

// detectorMissing: Kappa AFM 1 stopped three hours before the sample was written.
func (s synth) detectorMissing(id string, t time.Time) bool {
	return id == "fd-k1" && s.rel(t) >= -3*time.Hour
}

func (s synth) amplitude(d *Detector, t time.Time) float64 {
	base := background[d.Kind]
	noise := 1 + (hash(float64(t.Unix()/60), seedOf(d.ID))-0.5)*0.3
	k := 4.0
	if d.Kind == "water_level" {
		k = 1.5
	}
	v := base*noise + s.intensity("rg-charlie", t, d.Lon)*k
	for _, e := range sampleFlowEvents(s.seeded) {
		for _, st := range e.Stations {
			if st.DetectorID != d.ID || t.Before(st.Onset) {
				continue
			}
			amp := st.Peak
			if d.Kind == "water_level" {
				amp /= 10
			}
			var shape float64
			if !t.After(st.PeakAt) {
				shape = float64(t.Sub(st.Onset)) / float64(max(time.Minute, st.PeakAt.Sub(st.Onset)))
			} else {
				tau := max(5*time.Minute, time.Duration(st.DurationS/2.5*float64(time.Second)))
				shape = math.Exp(-float64(t.Sub(st.PeakAt)) / float64(tau))
			}
			v += amp * shape
		}
	}
	return math.Round(v)
}

// readings of the sample's sources over [from, to): rain per whole 10-minute step (from the step from falls in),
// amplitude per minute.
func (s synth) readings(gauges []Gauge, detectors []Detector, from, to time.Time) map[string][]reading {
	out := map[string][]reading{}
	for _, g := range gauges {
		if _, ok := stormPeak[g.ID]; !ok {
			continue
		}
		for t := gridStart(from, rainStep); !t.Add(rainStep).After(to); t = t.Add(rainStep) {
			if s.gaugeMissing(g.ID, t) {
				continue
			}
			mm := round1(s.intensity(g.ID, t.Add(rainStep/2), g.Lon) * rainStep.Hours())
			out["gauge:"+g.ID] = append(out["gauge:"+g.ID], reading{t, mm})
		}
	}
	for i := range detectors {
		d := &detectors[i]
		if !isSampleDetector(d.ID) {
			continue
		}
		for t := gridStart(from, time.Minute); t.Before(to); t = t.Add(time.Minute) {
			if t.Before(from) || s.detectorMissing(d.ID, t) {
				continue
			}
			out["detector:"+d.ID] = append(out["detector:"+d.ID], reading{t, s.amplitude(d, t)})
		}
	}
	return out
}

// Simulate keeps writing the sample's readings up to now, every interval, while the sample is there. For a demo
// without rain gauges or flow detectors; refused in production.
func (s *Service) Simulate(ctx context.Context, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		if err := s.simulateOnce(ctx); err != nil && ctx.Err() == nil {
			slog.Error("lahar: simulation pass failed", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func (s *Service) simulateOnce(ctx context.Context) error {
	now := s.now()
	return s.Store.Write(ctx, func(t tx) error {
		var st Settings
		t.get(kSettings, "settings", &st)
		if st.SampleSeededAt == nil {
			return nil
		}
		from := now.Add(-lookback)
		if st.SimulatedUntil != nil && st.SimulatedUntil.After(from) {
			from = *st.SimulatedUntil
		}
		until := gridStart(now, time.Minute)
		if !until.After(from) {
			return nil
		}
		syn := synth{seeded: *st.SampleSeededAt}
		for src, rs := range syn.readings(allGauges(t), allDetectors(t, ""), from, until) {
			t.addReadings(src, rs)
		}
		next := until
		st.SimulatedUntil = &next
		t.put(kSettings, "settings", &st)
		return nil
	})
}
