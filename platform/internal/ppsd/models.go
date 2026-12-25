package ppsd

import "math"

// Peterson (1993), Observations and modeling of seismic background noise, USGS Open-File Report 93-322, tables 3
// and 4: from each period P up to the next, the model is A + B·log10(P) dB rel. 1 (m/s²)²/Hz. The last period
// closes the table.
var (
	nlnmP = []float64{0.10, 0.17, 0.40, 0.80, 1.24, 2.40, 4.30, 5.00, 6.00, 10.00, 12.00, 15.60, 21.90, 31.60, 45.00, 70.00, 101.00, 154.00, 328.00, 600.00, 10000.00, 100000.00}
	nlnmA = []float64{-162.36, -166.70, -170.00, -166.40, -168.60, -159.98, -141.10, -71.36, -97.26, -132.18, -205.27, -37.65, -114.37, -160.58, -187.50, -216.47, -185.00, -168.34, -217.43, -258.28, -346.88}
	nlnmB = []float64{5.64, 0.00, -8.30, 28.90, 52.48, 29.81, 0.00, -99.77, -66.49, -31.57, 36.16, -104.33, -47.10, -16.28, 0.00, 15.70, 0.00, -7.61, 11.90, 26.60, 48.75}

	nhnmP = []float64{0.10, 0.22, 0.32, 0.80, 3.80, 4.60, 6.30, 7.90, 15.40, 20.00, 354.80, 100000.00}
	nhnmA = []float64{-108.73, -150.34, -122.31, -116.85, -108.48, -74.66, 0.66, -93.37, 73.54, -151.52, -206.66}
	nhnmB = []float64{-17.23, -80.50, -23.87, 32.51, 18.08, -32.95, -127.18, -22.42, -162.98, 10.01, 31.63}
)

func model(ps, as, bs []float64, p float64) float64 {
	if !(p >= ps[0]) || p > ps[len(ps)-1] {
		return math.NaN()
	}
	i := len(as) - 1
	for j := 1; j < len(ps); j++ {
		if p < ps[j] {
			i = j - 1
			break
		}
	}
	return as[i] + bs[i]*math.Log10(p)
}

// NLNM is Peterson's new low noise model at period p seconds, NaN outside 0.1 s to 100 000 s.
func NLNM(p float64) float64 { return model(nlnmP, nlnmA, nlnmB, p) }

// NHNM is Peterson's new high noise model at period p seconds, NaN outside 0.1 s to 100 000 s.
func NHNM(p float64) float64 { return model(nhnmP, nhnmA, nhnmB, p) }
