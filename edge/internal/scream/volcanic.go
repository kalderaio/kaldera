package scream

import (
	"hash/fnv"
	"math"
	"time"
)

// A volcanic synthetic signal, for demonstrations and for exercising the picker. Like SynthSample it is a
// pure function, here of the station, the component and the absolute time, so every station sees the same events
// (each with its own delay and amplitude) and the verifier can recompute any sample.
//
// Time is cut into 90-second slots. About half of the slots hold an event, starting somewhere in the slot's first
// 30 seconds: volcano-tectonic (impulsive, P then S), multiphase (several emergent pulses), low-frequency,
// rockfall (a long spindle of broadband energy) or a short tremor episode. Under it runs white noise, a 0.2 Hz
// microseism and a constant offset, so filters and demeaning are exercised too.
//
// With repeaters (SetVolcanicRepeaters), half of the events come instead from a few fixed sources, one per family:
// the same place, kind and waveform each time, at a different size, as repeating earthquakes (multiplets) do.

// Event kinds in the volcanic signal.
const (
	VolcanicVT = iota
	VolcanicMP
	VolcanicLF
	VolcanicRockfall
	VolcanicTremor
)

// VolcanicSlotSeconds is the length of one slot.
const VolcanicSlotSeconds = 90

// VolcanicEvent describes the event in a slot, for tests and for checking a detector against the truth.
type VolcanicEvent struct {
	Kind  int
	Onset float64 // seconds since the Unix epoch, at the source (before the station's delay)
	// The source, relative to the summit in km: east, north, and up (negative is below the summit).
	East, North, Up float64
	Duration        float64 // seconds
	Size            float64 // amplitude scale, counts
	Family          int     // 1 to the number of repeater families for a repeating event, else 0
	seed            uint64
}

var repeaters int

// SetVolcanicRepeaters makes half of the events repeat from n fixed sources (0: none, the default).
func SetVolcanicRepeaters(n int) { repeaters = max(n, 0) }

// VolcanicSlot returns the event in slot s, if any.
func VolcanicSlot(s int64) (VolcanicEvent, bool) {
	h := mix(uint64(s) ^ 0x5eed_c0de_15)
	if h%100 >= 50 {
		return VolcanicEvent{}, false
	}
	e := VolcanicEvent{seed: h, Onset: float64(s*VolcanicSlotSeconds) + float64((h>>8)%3000)/100}
	size := math.Pow(10, float64((h>>24)%100)/100*1.3) // 1 to 20, mostly small, as in nature
	switch k := (h >> 16) % 100; {
	case k < 30:
		e.Kind, e.Duration, e.Size = VolcanicVT, 18, 3000*size
	case k < 50:
		e.Kind, e.Duration, e.Size = VolcanicMP, 25, 2500*size
	case k < 65:
		e.Kind, e.Duration, e.Size = VolcanicLF, 30, 2500*size
	case k < 90:
		e.Kind, e.Duration, e.Size = VolcanicRockfall, 40+float64((h>>40)%40), 1500*size
	default:
		e.Kind, e.Duration, e.Size = VolcanicTremor, 55, 800*size
	}
	if repeaters > 0 && (h>>48)%100 < 50 {
		e.Family = int((h>>32)%uint64(repeaters)) + 1
		e.seed = mix(uint64(e.Family)*0x9e3779b97f4a7c15 ^ 0xfa_1111)
		switch e.Family % 3 {
		case 1:
			e.Kind, e.Duration, e.Size = VolcanicVT, 18, 3000*size
		case 2:
			e.Kind, e.Duration, e.Size = VolcanicLF, 30, 2500*size
		default:
			e.Kind, e.Duration, e.Size = VolcanicMP, 25, 2500*size
		}
	}
	e.East, e.North, e.Up = sourceOf(e.Kind, e.seed)
	return e, true
}

// sourceOf places an event within a few km of the summit, at a depth typical of its kind (a ground truth to locate).
func sourceOf(kind int, h uint64) (east, north, up float64) {
	r := func(k uint64) float64 { return unit(mix(h ^ k)) }
	radius, top, bottom := 1.5, 0.3, 1.5
	switch kind {
	case VolcanicVT:
		radius, top, bottom = 2.0, 0.8, 6.0
	case VolcanicLF:
		radius, top, bottom = 1.2, 0.5, 2.5
	case VolcanicRockfall:
		radius, top, bottom = 0.8, 0.05, 0.1 // on the surface, near the dome
	case VolcanicTremor:
		radius, top, bottom = 0.6, 0.8, 1.5
	}
	az, dist := 2*math.Pi*r(11), radius*math.Sqrt(r(12))
	return dist * math.Sin(az), dist * math.Cos(az), -(top + (bottom-top)*r(13))
}

// Geometry places stations and the summit, so arrivals follow distance. Without it, each station has a
// fixed delay and gain derived from its code (the original synthetic, for tests that need no geometry).
type Geometry struct {
	Summit   GeoPoint            `json:"summit"`
	Stations map[string]GeoPoint `json:"stations"` // by station code
	VpKmS    float64             `json:"vp_km_s"`
	VpVs     float64             `json:"vp_vs"`
}

// GeoPoint is a position: degrees and metres above sea level.
type GeoPoint struct {
	Lat   float64 `json:"lat"`
	Lon   float64 `json:"lon"`
	ElevM float64 `json:"elevation_m"`
}

var geometry *Geometry

// SetVolcanicGeometry makes the volcanic signal's arrivals physical; nil returns to the code-derived delays.
func SetVolcanicGeometry(g *Geometry) { geometry = g }

// ENU returns p relative to the summit in km (east, north, up), on a local flat earth (fine within tens of km).
func (g *Geometry) ENU(p GeoPoint) (float64, float64, float64) {
	const kmPerDeg = 111.195
	east := (p.Lon - g.Summit.Lon) * kmPerDeg * math.Cos(g.Summit.Lat*math.Pi/180)
	north := (p.Lat - g.Summit.Lat) * kmPerDeg
	return east, north, (p.ElevM - g.Summit.ElevM) / 1000
}

// Source returns an event's source as a position (degrees, metres above sea level).
func (g *Geometry) Source(e VolcanicEvent) GeoPoint {
	const kmPerDeg = 111.195
	return GeoPoint{Lat: g.Summit.Lat + e.North/kmPerDeg, Lon: g.Summit.Lon + e.East/(kmPerDeg*math.Cos(g.Summit.Lat*math.Pi/180)),
		ElevM: g.Summit.ElevM + e.Up*1000}
}

// arrival returns a station's P delay, S delay (seconds after the origin time) and amplitude factor for an event.
func arrival(e VolcanicEvent, station string) (p, s, gain float64) {
	d, gn := stationProps(station)
	if geometry == nil {
		return d, d + 0.8 + d, gn
	}
	st, ok := geometry.Stations[station]
	if !ok {
		return d, d + 0.8 + d, gn
	}
	x, y, z := geometry.ENU(st)
	dist := math.Sqrt((x-e.East)*(x-e.East) + (y-e.North)*(y-e.North) + (z-e.Up)*(z-e.Up))
	vp := geometry.VpKmS
	return dist / vp, dist / (vp / geometry.VpVs), gn * 2 / math.Max(dist, 1)
}

// station properties derived from its code: distance (delay) and site amplification.
func stationProps(station string) (delay, gain float64) {
	h := fnv.New64a()
	h.Write([]byte(station))
	x := mix(h.Sum64())
	return float64(x%150) / 100, 0.6 + float64((x>>16)%80)/100
}

func componentGain(c byte) float64 {
	switch c {
	case 'N', '1':
		return 0.8
	case 'E', '2':
		return 0.7
	}
	return 1
}

// unit returns a value in [0, 1) from a hash.
func unit(h uint64) float64 { return float64(h>>11) / (1 << 53) }

// wave is a packet of sinusoids with frequencies in [f0, f1) Hz, phase-randomised by seed.
func wave(seed uint64, f0, f1, dt float64) float64 {
	v := 0.0
	for j := uint64(0); j < 3; j++ {
		f := f0 + (f1-f0)*unit(mix(seed+j*7919))
		ph := 2 * math.Pi * unit(mix(seed+j*104729))
		v += math.Sin(2*math.Pi*f*dt+ph) / 3
	}
	return v
}

func onsetEnv(dt, rise, decay float64) float64 {
	if dt < 0 {
		return 0
	}
	return (1 - math.Exp(-dt/rise)) * math.Exp(-dt/decay)
}

// eventValue is the event's contribution at time t (Unix seconds) on a station's component.
func eventValue(e VolcanicEvent, station string, comp byte, t float64, sampleIndex uint64) float64 {
	delay, sDelay, gain := arrival(e, station)
	dt := t - (e.Onset + delay)
	if dt < 0 || dt > e.Duration+30 {
		return 0
	}
	a := e.Size * gain * componentGain(comp)
	cs := e.seed ^ uint64(comp)<<32 // components differ in phase
	switch e.Kind {
	case VolcanicVT:
		sp := sDelay - delay // S-P grows with distance
		p := onsetEnv(dt, 0.03, 1.8) * wave(cs, 6, 12, dt)
		hs := 1.3
		if comp != 'Z' {
			hs = 2.2
		}
		s := hs * onsetEnv(dt-sp, 0.05, 2.8) * wave(cs+1, 4, 8, dt)
		return a * (p + s)
	case VolcanicMP:
		v := 0.0
		for j, at := range []float64{0, 1.6, 3.4} {
			v += (1 - 0.25*float64(j)) * onsetEnv(dt-at, 0.25, 3.5) * wave(cs+uint64(j), 3, 6, dt)
		}
		return a * v
	case VolcanicLF:
		return a * onsetEnv(dt, 0.8, 6) * wave(cs, 1, 2.5, dt)
	case VolcanicRockfall:
		if dt > e.Duration {
			return 0
		}
		env := math.Pow(math.Sin(math.Pi*dt/e.Duration), 2) * (1 + 0.6*math.Sin(2*math.Pi*dt/7.3))
		noise := float64(int64(mix(cs^sampleIndex)%2001)-1000) / 1000 // broadband
		return a * env * (0.6*noise + 0.4*wave(cs, 5, 15, dt))
	default: // tremor: harmonic, smooth envelope
		if dt > e.Duration {
			return 0
		}
		env := math.Pow(math.Sin(math.Pi*dt/e.Duration), 2)
		f := 1.8 + 0.4*unit(cs)
		return a * env * (math.Sin(2*math.Pi*f*dt) + 0.5*math.Sin(2*math.Pi*2*f*dt+1) + 0.25*math.Sin(2*math.Pi*3*f*dt+2))
	}
}

// VolcanicSample returns the sample of station's component at Unix time t (seconds).
func VolcanicSample(station string, comp byte, t float64) int32 {
	h := fnv.New64a()
	h.Write([]byte(station))
	h.Write([]byte{comp})
	seed := h.Sum64()
	idx := uint64(math.Round(t * 1000)) // a per-sample noise index, independent of the sample rate
	v := 2000 + 400*math.Sin(2*math.Pi*0.2*t+float64(seed%97)) + float64(int64(mix(seed^idx)%601)-300)
	slot := int64(math.Floor(t / VolcanicSlotSeconds))
	for s := slot - 1; s <= slot; s++ { // an event lasts at most 30 + 80 + 30 s, under two slots
		if e, ok := VolcanicSlot(s); ok {
			v += eventValue(e, station, comp, t, idx)
		}
	}
	return int32(math.Max(math.MinInt32, math.Min(math.MaxInt32, v)))
}

// VolcanicBlock returns n samples of a stream starting at sample first after t0. The stream ID's first four
// characters name the station and the fifth the component, as in the simulator's stream IDs (ST01Z2).
func VolcanicBlock(streamID string, t0 time.Time, first int64, n int, rate float64) []int32 {
	station, comp := streamID, byte('Z')
	if len(streamID) >= 5 {
		station, comp = streamID[:4], streamID[4]
	}
	base := float64(t0.UnixNano()) / 1e9
	out := make([]int32, n)
	for k := range out {
		out[k] = VolcanicSample(station, comp, base+float64(first+int64(k))/rate)
	}
	return out
}
