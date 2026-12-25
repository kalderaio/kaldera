// Package dsp holds the platform's own signal processing: Butterworth filters as second-order sections, for the
// chart endpoints. Scientific processing (picking, magnitudes, location) is done by Python applications
// with ObsPy, not here. The filter design follows SciPy's butter(..., output="sos") step by
// step (prototype, frequency transform, bilinear transform), and the tests compare outputs with SciPy's.
package dsp

import (
	"fmt"
	"math"
	"math/cmplx"
	"sort"
	"strconv"
	"strings"
)

// Section is one biquad: b0 + b1 z⁻¹ + b2 z⁻² over 1 + a1 z⁻¹ + a2 z⁻² (a0 normalised to 1).
type Section struct {
	B0, B1, B2, A1, A2 float64
}

type Kind int

const (
	Lowpass Kind = iota
	Highpass
	Bandpass
)

// Spec describes a Butterworth filter. Low is used by Highpass and Bandpass, High by Lowpass and Bandpass, in Hz.
type Spec struct {
	Kind      Kind
	Order     int
	Low, High float64
}

// ParseSpec reads the API form: "bp:<lo>:<hi>", "hp:<f>" or "lp:<f>", with order 4.
func ParseSpec(s string) (Spec, error) {
	parts := strings.Split(s, ":")
	num := func(i int) (float64, error) {
		v, err := strconv.ParseFloat(parts[i], 64)
		if err != nil || v <= 0 || math.IsInf(v, 0) || math.IsNaN(v) {
			return 0, fmt.Errorf("filter %q: %q is not a positive frequency", s, parts[i])
		}
		return v, nil
	}
	switch {
	case parts[0] == "bp" && len(parts) == 3:
		lo, err := num(1)
		if err != nil {
			return Spec{}, err
		}
		hi, err := num(2)
		if err != nil {
			return Spec{}, err
		}
		if lo >= hi {
			return Spec{}, fmt.Errorf("filter %q: the low corner must be below the high corner", s)
		}
		return Spec{Kind: Bandpass, Order: 4, Low: lo, High: hi}, nil
	case parts[0] == "hp" && len(parts) == 2:
		f, err := num(1)
		return Spec{Kind: Highpass, Order: 4, Low: f}, err
	case parts[0] == "lp" && len(parts) == 2:
		f, err := num(1)
		return Spec{Kind: Lowpass, Order: 4, High: f}, err
	}
	return Spec{}, fmt.Errorf("filter %q: use bp:<lo>:<hi>, hp:<f> or lp:<f>", s)
}

// Design returns the filter's sections for sample rate fs. Corners must lie strictly between 0 and fs/2.
func Design(sp Spec, fs float64) ([]Section, error) {
	if sp.Order < 1 || sp.Order > 10 {
		return nil, fmt.Errorf("order must be 1 to 10")
	}
	nyq := fs / 2
	check := func(f float64) error {
		if !(f > 0 && f < nyq) {
			return fmt.Errorf("corner %g Hz must be between 0 and %g Hz (half the sample rate)", f, nyq)
		}
		return nil
	}
	warp := func(f float64) float64 { return 2 * fs * math.Tan(math.Pi*f/fs) }

	// Analog prototype: poles on the left half of the unit circle, no zeros, gain 1.
	n := sp.Order
	var p []complex128
	for m := -n + 1; m < n; m += 2 {
		p = append(p, -cmplx.Exp(complex(0, math.Pi*float64(m)/float64(2*n))))
	}
	var z []complex128
	k := 1.0

	switch sp.Kind {
	case Lowpass:
		if err := check(sp.High); err != nil {
			return nil, err
		}
		wo := warp(sp.High)
		for i := range p {
			p[i] *= complex(wo, 0)
		}
		k *= math.Pow(wo, float64(len(p)))
	case Highpass:
		if err := check(sp.Low); err != nil {
			return nil, err
		}
		wo := warp(sp.Low)
		prod := complex(1, 0)
		for i := range p {
			prod *= -p[i]
			p[i] = complex(wo, 0) / p[i]
		}
		k *= real(1 / prod)
		for range p {
			z = append(z, 0)
		}
	case Bandpass:
		if err := check(sp.Low); err != nil {
			return nil, err
		}
		if err := check(sp.High); err != nil {
			return nil, err
		}
		w1, w2 := warp(sp.Low), warp(sp.High)
		bw, wo := w2-w1, math.Sqrt(w1*w2)
		var pb []complex128
		for _, q := range p {
			ql := q * complex(bw/2, 0)
			r := cmplx.Sqrt(ql*ql - complex(wo*wo, 0))
			pb = append(pb, ql+r, ql-r)
		}
		for range p {
			z = append(z, 0)
		}
		k *= math.Pow(bw, float64(len(p)))
		p = pb
	default:
		return nil, fmt.Errorf("unknown filter kind")
	}

	// Bilinear transform; zeros at infinity map to z = -1.
	fs2 := complex(2*fs, 0)
	num, den := complex(1, 0), complex(1, 0)
	zz := make([]complex128, 0, len(p))
	for _, q := range z {
		num *= fs2 - q
		zz = append(zz, (fs2+q)/(fs2-q))
	}
	pz := make([]complex128, len(p))
	for i, q := range p {
		den *= fs2 - q
		pz[i] = (fs2 + q) / (fs2 - q)
	}
	for len(zz) < len(pz) {
		zz = append(zz, -1)
	}
	k *= real(num / den)
	return toSections(zz, pz, k), nil
}

// toSections pairs conjugate poles into biquads, each with two of the zeros (all real here: +1 or -1), the gain in
// the first. Real poles (odd orders) pair with each other, a single one makes a first-order section.
func toSections(zeros, poles []complex128, k float64) []Section {
	var pairs [][2]complex128
	var reals []float64
	used := make([]bool, len(poles))
	for i, q := range poles {
		if used[i] {
			continue
		}
		used[i] = true
		if math.Abs(imag(q)) < 1e-12 {
			reals = append(reals, real(q))
			continue
		}
		best, bd := -1, math.Inf(1)
		for j := i + 1; j < len(poles); j++ {
			if !used[j] {
				if d := cmplx.Abs(poles[j] - cmplx.Conj(q)); d < bd {
					best, bd = j, d
				}
			}
		}
		used[best] = true
		pairs = append(pairs, [2]complex128{q, poles[best]})
	}
	// Sections ordered from the pole farthest from the unit circle to the nearest, as SciPy does.
	sort.Slice(pairs, func(i, j int) bool { return cmplx.Abs(pairs[i][0]) < cmplx.Abs(pairs[j][0]) })
	zr := make([]float64, len(zeros))
	for i, q := range zeros {
		zr[i] = real(q)
	}
	sort.Float64s(zr) // the -1 zeros first, then +1: interleave so a band-pass section gets one of each
	var zs []float64
	for i, j := 0, len(zr)-1; i <= j; i, j = i+1, j-1 {
		zs = append(zs, zr[i])
		if i != j {
			zs = append(zs, zr[j])
		}
	}
	take := func(m int) (float64, float64, float64) { // m zeros → numerator coefficients
		switch {
		case m == 2 && len(zs) >= 2:
			a, b := zs[0], zs[1]
			zs = zs[2:]
			return 1, -(a + b), a * b
		case len(zs) >= 1:
			a := zs[0]
			zs = zs[1:]
			return 1, -a, 0
		}
		return 1, 0, 0
	}
	var out []Section
	for _, pr := range pairs {
		b0, b1, b2 := take(2)
		out = append(out, Section{b0, b1, b2, -real(pr[0] + pr[1]), real(pr[0] * pr[1])})
	}
	for i := 0; i < len(reals); i += 2 {
		if i+1 < len(reals) {
			b0, b1, b2 := take(2)
			out = append(out, Section{b0, b1, b2, -(reals[i] + reals[i+1]), reals[i] * reals[i+1]})
		} else {
			b0, b1, b2 := take(1)
			out = append(out, Section{b0, b1, b2, -reals[i], 0})
		}
	}
	out[0].B0 *= k
	out[0].B1 *= k
	out[0].B2 *= k
	return out
}

// Filter runs sections causally (direct form II transposed), keeping state between calls, so a stream can be
// filtered record by record with the same result as all at once.
type Filter struct {
	s     []Section
	state [][2]float64
}

// NewFilter starts a filter at rest.
func NewFilter(s []Section) *Filter {
	return &Filter{s: s, state: make([][2]float64, len(s))}
}

// Process filters x in place.
func (f *Filter) Process(x []float64) {
	for i, sec := range f.s {
		z1, z2 := f.state[i][0], f.state[i][1]
		for n, v := range x {
			y := sec.B0*v + z1
			z1 = sec.B1*v - sec.A1*y + z2
			z2 = sec.B2*v - sec.A2*y
			x[n] = y
		}
		f.state[i] = [2]float64{z1, z2}
	}
}
