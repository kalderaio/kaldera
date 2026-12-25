package main

import (
	"image"
	"image/color"
	"math"
	"time"
)

const (
	frameW = 640
	frameH = 360
)

func ridge(x float64) float64 {
	const summit = 120.0
	d := math.Abs(x - frameW/2)
	if d < 32 {
		return summit + 6*math.Cos(d/32*math.Pi/2) // the crater rim dips a little
	}
	return summit + math.Pow((d-32)/290, 1.4)*(frameH-summit)
}

// hash is deterministic noise in [0, 1) for a pixel and a time.
func hash(x, y int, seed int64) float64 {
	h := uint64(x)*73856093 ^ uint64(y)*19349663 ^ uint64(seed)*83492791
	h ^= h >> 13
	h *= 0x5bd1e995
	h ^= h >> 15
	return float64(h%10000) / 10000
}

func plume(x, y float64, t time.Time) float64 {
	s := float64(t.Unix())
	wind := 0.6 + 0.4*math.Sin(s/1800)
	var d float64
	for i := 0; i < 9; i++ {
		age := math.Mod(s/40+float64(i)/9, 1) // each puff rises over 40 seconds
		cy := 112 - age*110
		cx := frameW/2 + age*age*140*wind + 8*math.Sin(s/90+float64(i))
		r := 10 + age*55
		dist := math.Hypot(x-cx, y-cy)
		if dist < r {
			d += (1 - dist/r) * (1 - age) * 0.6
		}
	}
	return math.Min(d, 1)
}

// daylight is 0 at night, 1 at midday, from the local clock.
func daylight(t time.Time) float64 {
	h := float64(t.Hour()) + float64(t.Minute())/60
	return math.Max(0, math.Sin((h-6)/12*math.Pi))
}

func lerp(a, b, f float64) uint8 { return uint8(math.Max(0, math.Min(255, a+(b-a)*f))) }

func visual(t time.Time) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, frameW, frameH))
	day := daylight(t.Local())
	seed := t.Unix()
	for y := 0; y < frameH; y++ {
		for x := 0; x < frameW; x++ {
			fy := float64(y) / frameH
			n := hash(x, y, seed)*10 - 5
			var r, g, b float64
			if float64(y) < ridge(float64(x)) {
				r, g, b = 10+day*(110-80*fy), 18+day*(160-60*fy), 40+day*(215-40*fy)
				if p := plume(float64(x), float64(y), t); p > 0 {
					grey := 40 + day*180
					r, g, b = r+(grey-r)*p, g+(grey-g)*p, b+(grey-b)*p
				}
			} else {
				shade := 0.55 + 0.45*hash(x/6, y/6, 1)
				r, g, b = (12+day*80)*shade, (10+day*68)*shade, (9+day*55)*shade
				if glow := 1 - math.Hypot(float64(x-frameW/2), float64(y-124))/24; glow > 0 {
					r += glow * 255 * (1 - day*0.8)
					g += glow * 90 * (1 - day*0.8)
				}
			}
			img.SetRGBA(x, y, color.RGBA{lerp(0, r+n, 1), lerp(0, g+n, 1), lerp(0, b+n, 1), 255})
		}
	}
	return img
}

// ironbow maps 0..1 to the palette thermal cameras use: black, purple, red, orange, yellow, white.
func ironbow(v float64) color.RGBA {
	stops := [][3]float64{{0, 0, 10}, {70, 0, 120}, {200, 20, 60}, {250, 120, 0}, {255, 220, 40}, {255, 255, 235}}
	v = math.Max(0, math.Min(1, v)) * float64(len(stops)-1)
	i := int(v)
	if i >= len(stops)-1 {
		i, v = len(stops)-2, float64(len(stops)-1)
	}
	f := v - float64(i)
	a, b := stops[i], stops[i+1]
	return color.RGBA{lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f), 255}
}

func thermal(t time.Time) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, frameW, frameH))
	day := daylight(t.Local())
	pulse := 0.85 + 0.15*math.Sin(float64(t.Unix())/120)
	for y := 0; y < frameH; y++ {
		for x := 0; x < frameW; x++ {
			v := 0.05
			if float64(y) >= ridge(float64(x)) {
				v = 0.22 + 0.12*day + 0.05*hash(x/5, y/5, 2)
				if hot := 1 - math.Hypot(float64(x-frameW/2), float64(y-126))/40; hot > 0 {
					v += hot * hot * pulse
				}
			} else {
				v += 0.35 * plume(float64(x), float64(y), t)
			}
			img.SetRGBA(x, y, ironbow(v+hash(x, y, t.Unix())*0.02))
		}
	}
	return img
}
