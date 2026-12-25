package lahar

import "math"

const earthR = 6_371_008.8

func rad(d float64) float64 { return d * math.Pi / 180 }
func deg(r float64) float64 { return r * 180 / math.Pi }

func distanceM(a, b Coord) float64 {
	dLat := rad(b[1] - a[1])
	dLon := rad(b[0] - a[0])
	h := math.Pow(math.Sin(dLat/2), 2) + math.Cos(rad(a[1]))*math.Cos(rad(b[1]))*math.Pow(math.Sin(dLon/2), 2)
	return 2 * earthR * math.Asin(math.Min(1, math.Sqrt(h)))
}

// destination is the point a distance away on a bearing (degrees clockwise from north).
func destination(from Coord, bearing, metres float64) Coord {
	d := metres / earthR
	b := rad(bearing)
	lat1, lon1 := rad(from[1]), rad(from[0])
	lat2 := math.Asin(math.Sin(lat1)*math.Cos(d) + math.Cos(lat1)*math.Sin(d)*math.Cos(b))
	lon2 := lon1 + math.Atan2(math.Sin(b)*math.Sin(d)*math.Cos(lat1), math.Cos(d)-math.Sin(lat1)*math.Sin(lat2))
	return Coord{deg(lon2), deg(lat2)}
}

// along is the point a distance along a line, clamped to its ends.
func along(line []Coord, km float64) Coord {
	if len(line) == 0 {
		return Coord{}
	}
	left := km * 1000
	for i := 1; i < len(line); i++ {
		seg := distanceM(line[i-1], line[i])
		if left <= seg && seg > 0 {
			f := left / seg
			a, b := line[i-1], line[i]
			return Coord{round6(a[0] + (b[0]-a[0])*f), round6(a[1] + (b[1]-a[1])*f)}
		}
		left -= seg
	}
	return line[len(line)-1]
}

func bearing(a, b Coord) float64 {
	y := math.Sin(rad(b[0]-a[0])) * math.Cos(rad(b[1]))
	x := math.Cos(rad(a[1]))*math.Sin(rad(b[1])) - math.Sin(rad(a[1]))*math.Cos(rad(b[1]))*math.Cos(rad(b[0]-a[0]))
	return math.Mod(deg(math.Atan2(y, x))+360, 360)
}

func compass8(b float64) string {
	k := []string{"N", "NE", "E", "SE", "S", "SW", "W", "NW"}
	return k[int(math.Round(math.Mod(math.Mod(b, 360)+360, 360)/45))%8]
}

func round6(v float64) float64 { return math.Round(v*1e6) / 1e6 }
func round1(v float64) float64 { return math.Round(v*10) / 10 }
func round2(v float64) float64 { return math.Round(v*100) / 100 }
