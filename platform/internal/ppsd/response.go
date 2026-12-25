package ppsd

import (
	"math"
	"math/cmplx"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

// What a channel's PSD is corrected with.
const (
	ResponseFull        = "full"        // every stage the registry holds
	ResponseSensitivity = "sensitivity" // the overall gain alone: flat, so read the PSD near its gain frequency
	ResponseNone        = "none"        // a seismic channel without a response: no PSD, never a guessed one
)

// groundMotion returns the exponent of 2πf that turns a PSD of the input units into acceleration, and metres per
// input unit; false for units that are not ground motion.
func groundMotion(units string) (int, float64, bool) {
	u := strings.ToUpper(strings.ReplaceAll(units, " ", ""))
	scale := 1.0
	switch {
	case strings.HasPrefix(u, "NM"):
		scale, u = 1e-9, u[2:]
	case strings.HasPrefix(u, "MM"):
		scale, u = 1e-3, u[2:]
	case strings.HasPrefix(u, "CM"):
		scale, u = 1e-2, u[2:]
	case strings.HasPrefix(u, "M"):
		u = u[1:]
	default:
		return 0, 0, false
	}
	switch u {
	case "":
		return 4, scale, true
	case "/S":
		return 2, scale, true
	case "/S**2", "/S2", "/S/S", "/S^2":
		return 0, scale, true
	}
	return 0, 0, false
}

// seismic reports whether a SEED channel code names a seismometer or accelerometer (instrument H, L, N or P).
func seismic(channel string) bool {
	return len(channel) == 3 && strings.ContainsRune("HLNP", rune(channel[1]))
}

// corrector turns a counts² PSD into acceleration. Nil means the channel has no PSD.
type corrector struct {
	kind  string
	units string
	exp   int
	scale float64
	gain  float64           // the product of the stage gains, or the overall sensitivity
	shape []inventory.Stage // the stages with a frequency dependence
}

// correctorFor reads a stream epoch: the corrector, or the reason there is none ("none" for a seismic channel
// without a response, "" for a channel that is not seismic at all).
func correctorFor(st inventory.Stream) (*corrector, string) {
	if r := st.Response; r != nil && len(r.Stages) > 0 {
		exp, scale, ok := groundMotion(r.InputUnits)
		if !ok {
			return nil, ""
		}
		c := &corrector{kind: ResponseFull, units: r.InputUnits, exp: exp, scale: scale, gain: 1}
		for _, s := range r.Stages {
			if s.Gain != 0 {
				c.gain *= s.Gain
			}
			if s.Kind != inventory.StageGain {
				c.shape = append(c.shape, s)
			}
		}
		return c, ResponseFull
	}
	gain, units := st.Gain, st.GainUnit
	if st.Response != nil && st.Response.Sensitivity > 0 {
		gain, units = st.Response.Sensitivity, st.Response.InputUnits
	}
	if gain > 0 {
		if exp, scale, ok := groundMotion(units); ok {
			return &corrector{kind: ResponseSensitivity, units: units, exp: exp, scale: scale, gain: gain}, ResponseSensitivity
		}
		return nil, ""
	}
	if seismic(st.Channel) {
		return nil, ResponseNone
	}
	return nil, ""
}

// factor multiplies a counts² PSD at f into (m/s²)²/Hz.
func (c *corrector) factor(f float64) float64 {
	h := complex(c.gain, 0)
	for i := range c.shape {
		h *= stageAt(&c.shape[i], f)
	}
	a := cmplx.Abs(h)
	if a == 0 || math.IsNaN(a) {
		return math.NaN()
	}
	w := math.Pow(2*math.Pi*f, float64(c.exp))
	return c.scale * c.scale * w / (a * a)
}

// stageAt is a stage's normalised shape at f: poles and zeros with their normalisation factor, or an FIR filter
// relative to its value at the gain frequency (its gain is counted separately, as StationXML gives it).
func stageAt(s *inventory.Stage, f float64) complex128 {
	switch s.Kind {
	case inventory.StagePAZ:
		return pazAt(s, f)
	case inventory.StageFIR:
		c := firCoefficients(s)
		if len(c) == 0 || s.Decimation == nil || s.Decimation.InputSampleRate <= 0 {
			return 1
		}
		ref := cmplx.Abs(firAt(c, s.Decimation.InputSampleRate, s.GainFrequency))
		if ref == 0 {
			ref = 1
		}
		return complex(cmplx.Abs(firAt(c, s.Decimation.InputSampleRate, f))/ref, 0)
	}
	return 1
}

func pazAt(s *inventory.Stage, f float64) complex128 {
	t := strings.ToUpper(s.Transfer)
	var x complex128
	switch {
	case strings.HasPrefix(t, "DIGITAL"):
		rate := 1.0
		if s.Decimation != nil && s.Decimation.InputSampleRate > 0 {
			rate = s.Decimation.InputSampleRate
		}
		x = cmplx.Exp(complex(0, 2*math.Pi*f/rate))
	case strings.Contains(t, "HERTZ"):
		x = complex(0, f)
	default:
		x = complex(0, 2*math.Pi*f)
	}
	norm := s.NormalizationFactor
	if norm == 0 {
		norm = 1
	}
	h := complex(norm, 0)
	for _, z := range s.Zeros {
		h *= x - complex(z[0], z[1])
	}
	for _, p := range s.Poles {
		h /= x - complex(p[0], p[1])
	}
	return h
}

func firCoefficients(s *inventory.Stage) []float64 {
	c := s.Coefficients
	switch strings.ToUpper(s.Symmetry) {
	case "EVEN":
		out := append([]float64(nil), c...)
		for i := len(c) - 1; i >= 0; i-- {
			out = append(out, c[i])
		}
		return out
	case "ODD":
		out := append([]float64(nil), c...)
		for i := len(c) - 2; i >= 0; i-- {
			out = append(out, c[i])
		}
		return out
	}
	return c
}

func firAt(c []float64, rate, f float64) complex128 {
	w := 2 * math.Pi * f / rate
	var re, im float64
	for k, v := range c {
		re += v * math.Cos(w*float64(k))
		im -= v * math.Sin(w*float64(k))
	}
	return complex(re, im)
}
