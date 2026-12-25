package ppsd

import (
	"math"
	"sync"
)

// spectrum is a sum of windowed power spectra of one sample rate and window length.
type spectrum struct {
	rate  float64
	n     int
	sum   []float64 // n/2+1 bins of |X|²
	count int
}

func newSpectrum(rate float64, n int) *spectrum {
	return &spectrum{rate: rate, n: n, sum: make([]float64, n/2+1)}
}

var scratch = sync.Pool{New: func() any { return &[2][]float64{} }}

// taper is McNamara and Buland's window, as ObsPy's PPSD applies it: a cosine taper over 10% at each end, with its
// sum of squares.
type taper struct {
	w     []float64
	sumSq float64
}

var tapers sync.Map // n -> *taper

func taperFor(n int) *taper {
	if t, ok := tapers.Load(n); ok {
		return t.(*taper)
	}
	t := &taper{w: make([]float64, n)}
	frac := int(float64(n)*0.2/2 + 0.5)
	for i := range t.w {
		switch {
		case frac > 1 && i < frac:
			t.w[i] = 0.5 * (1 - math.Cos(math.Pi*float64(i)/float64(frac-1)))
		case frac > 1 && i >= n-frac:
			t.w[i] = 0.5 * (1 + math.Cos(math.Pi*float64(i-(n-frac))/float64(frac-1)))
		default:
			t.w[i] = 1
		}
		t.sumSq += t.w[i] * t.w[i]
	}
	tapers.Store(n, t)
	return t
}

// add takes one window of n samples: linear trend removed, tapered.
func (s *spectrum) add(x []float32) {
	n := s.n
	tp := taperFor(n)
	buf := scratch.Get().(*[2][]float64)
	defer scratch.Put(buf)
	if cap(buf[0]) < n {
		buf[0], buf[1] = make([]float64, n), make([]float64, n)
	}
	re, im := buf[0][:n], buf[1][:n]
	// Least-squares line through (i, x[i]).
	var sy, sxy float64
	for i, v := range x[:n] {
		sy += float64(v)
		sxy += float64(i) * float64(v)
	}
	fn := float64(n)
	mx := (fn - 1) / 2
	sxx := fn * (fn*fn - 1) / 12
	slope := (sxy - mx*sy) / sxx
	icept := sy/fn - slope*mx
	for i, v := range x[:n] {
		re[i] = (float64(v) - icept - slope*float64(i)) * tp.w[i]
		im[i] = 0
	}
	fft(re, im)
	for k := range s.sum {
		s.sum[k] += re[k]*re[k] + im[k]*im[k]
	}
	s.count++
}

func (s *spectrum) merge(o *spectrum) {
	for k := range s.sum {
		s.sum[k] += o.sum[k]
	}
	s.count += o.count
}

func (s *spectrum) clone() *spectrum {
	c := *s
	c.sum = append([]float64(nil), s.sum...)
	return &c
}

// density is the one-sided PSD in counts²/Hz: white noise of variance σ² reads 2σ²/rate.
func (s *spectrum) density() []float64 {
	out := make([]float64, len(s.sum))
	if s.count == 0 {
		return out
	}
	scale := 1 / (s.rate * taperFor(s.n).sumSq * float64(s.count))
	for k, v := range s.sum {
		p := v * scale
		if k > 0 && k < len(s.sum)-1 {
			p *= 2
		}
		out[k] = p
	}
	return out
}

// Curve is a PSD on the period grid from K0 on, in dB rel. 1 (m/s²)²/Hz.
type Curve struct {
	K0 int
	DB []float64
}

// At is the value at grid index k, NaN outside the curve.
func (c Curve) At(k int) float64 {
	if i := k - c.K0; i >= 0 && i < len(c.DB) {
		return c.DB[i]
	}
	return math.NaN()
}

// binFactors evaluates c at every FFT bin of an n-sample window (NaN where undefined); a channel keeps them, since a
// full response with FIR stages costs millions of operations to evaluate.
func binFactors(c *corrector, rate float64, n int) []float32 {
	df := rate / float64(n)
	out := make([]float32, n/2+1)
	out[0] = float32(math.NaN())
	for i := 1; i < len(out); i++ {
		out[i] = float32(c.factor(float64(i) * df))
	}
	return out
}

// smooth corrects a counts² PSD with per-bin factors and averages its dB values over a full octave centred on every grid period the
// spectrum resolves, as ObsPy's PPSD does: the octave must lie above three frequency steps (clear of the taper's
// leakage from DC) and below the Nyquist frequency.
func smooth(psd []float64, rate float64, n int, factors []float32) Curve {
	df := rate / float64(n)
	nyq := rate / 2
	// Prefix sums of the corrected dB; bins whose correction is undefined are skipped.
	pre := make([]float64, len(psd)+1)
	cnt := make([]int, len(psd)+1)
	for i, p := range psd {
		v, ok := 0.0, false
		if i > 0 {
			if f := float64(factors[i]); f > 0 && p > 0 && !math.IsInf(f, 0) {
				v, ok = 10*math.Log10(p*f), true
			}
		}
		pre[i+1], cnt[i+1] = pre[i], cnt[i]
		if ok {
			pre[i+1] += v
			cnt[i+1]++
		}
	}
	var out Curve
	for k := KMin; k <= KMax; k++ {
		fc := 1 / Period(k)
		lo, hi := fc/math.Sqrt2, fc*math.Sqrt2
		if hi > nyq || lo < 3*df {
			if len(out.DB) > 0 {
				break
			}
			continue
		}
		a := int(math.Ceil(lo / df))
		b := int(math.Floor(hi / df))
		if b >= len(psd) {
			b = len(psd) - 1
		}
		m := cnt[b+1] - cnt[a]
		v := math.NaN()
		if m > 0 {
			v = (pre[b+1] - pre[a]) / float64(m)
		}
		if len(out.DB) == 0 {
			out.K0 = k
		}
		out.DB = append(out.DB, v)
	}
	return out
}
