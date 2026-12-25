package ppsd

import "math"

// fft transforms re and im in place (radix 2; the length must be a power of two).
func fft(re, im []float64) {
	n := len(re)
	for i, j := 1, 0; i < n; i++ {
		bit := n >> 1
		for ; j&bit != 0; bit >>= 1 {
			j ^= bit
		}
		j ^= bit
		if i < j {
			re[i], re[j] = re[j], re[i]
			im[i], im[j] = im[j], im[i]
		}
	}
	for size := 2; size <= n; size <<= 1 {
		half := size >> 1
		step := -2 * math.Pi / float64(size)
		for k := 0; k < half; k++ {
			wr, wi := math.Cos(step*float64(k)), math.Sin(step*float64(k))
			for i := k; i < n; i += size {
				j := i + half
				xr := re[j]*wr - im[j]*wi
				xi := re[j]*wi + im[j]*wr
				re[j], im[j] = re[i]-xr, im[i]-xi
				re[i], im[i] = re[i]+xr, im[i]+xi
			}
		}
	}
}

// windowLength is the FFT length for a sample rate: the largest power of two at most a quarter of an hour's samples
// (65 536 at 100 Hz, about 11 minutes), so a half hour holds several windows overlapping by three quarters.
func windowLength(rate float64) int {
	limit := int(rate * SegmentLength.Seconds() / 4)
	n := 16
	for n*2 <= limit {
		n *= 2
	}
	return n
}
