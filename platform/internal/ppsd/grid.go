// Package ppsd computes probabilistic power spectral densities of seismic channels (McNamara and Buland, 2004).
//
// A segment is one hour of a channel, and segments start every half hour, so they overlap by half. Its PSD is the
// mean of tapered FFT power spectra (Welch, windows overlapping by three quarters), corrected for the instrument
// response to ground acceleration, its dB values averaged over a full octave at every eighth octave, in dB relative
// to 1 (m/s²)²/Hz; ObsPy's PPSD computes the same. The PPSD over a period is the
// histogram of its segments' PSDs in 1 dB bins, read against Peterson's (1993) new low and high noise models.
//
// The windows of a segment never straddle its half-hour midpoint, so each half hour is accumulated on its own as the
// samples arrive and a segment is the sum of two adjacent halves: a channel holds one window of samples, not an hour.
package ppsd

import (
	"math"
	"time"
)

const (
	PerOctave = 8   // period steps per octave
	KMin      = -60 // shortest period on the grid: 2^(-60/8) s, about 5.5 ms
	KMax      = 64  // longest: 2^(64/8) = 256 s
	GridLen   = KMax - KMin + 1

	DBMin = -200 // histogram range, 1 dB bins, dB rel. 1 (m/s²)²/Hz
	DBMax = -50

	SegmentLength = time.Hour
	Half          = SegmentLength / 2
)

// Period is the grid's k-th period in seconds.
func Period(k int) float64 { return math.Exp2(float64(k) / PerOctave) }

// GridPeriods lists every period of the grid, shortest first.
func GridPeriods() []float64 {
	out := make([]float64, GridLen)
	for i := range out {
		out[i] = Period(KMin + i)
	}
	return out
}
