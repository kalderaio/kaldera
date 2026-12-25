package twin

import (
	"math"
	"sort"
	"strings"
	"time"
)

// Coverage is a screening measure from station geometry alone: for each cell of a grid, the stations within
// detection distance and the largest azimuthal gap between them, seen from the cell. It is not a noise-based
// detection threshold.

const earthKm = 6371.0

type LonLat struct{ Lon, Lat float64 }

type Grid struct {
	Lon0 float64 `json:"lon0"`
	Lat0 float64 `json:"lat0"`
	DLon float64 `json:"dlon"`
	DLat float64 `json:"dlat"`
	Cols int     `json:"cols"`
	Rows int     `json:"rows"`
}

func rad(d float64) float64 { return d * math.Pi / 180 }

func distanceKm(a, b LonLat) float64 {
	dLat, dLon := rad(b.Lat-a.Lat), rad(b.Lon-a.Lon)
	h := math.Pow(math.Sin(dLat/2), 2) + math.Cos(rad(a.Lat))*math.Cos(rad(b.Lat))*math.Pow(math.Sin(dLon/2), 2)
	return 2 * earthKm * math.Asin(math.Sqrt(h))
}

func azimuthDeg(from, to LonLat) float64 {
	y := math.Sin(rad(to.Lon-from.Lon)) * math.Cos(rad(to.Lat))
	x := math.Cos(rad(from.Lat))*math.Sin(rad(to.Lat)) - math.Sin(rad(from.Lat))*math.Cos(rad(to.Lat))*math.Cos(rad(to.Lon-from.Lon))
	return math.Mod(math.Atan2(y, x)*180/math.Pi+360, 360)
}

// azimuthalGap is the largest gap between azimuths in degrees: 360 with fewer than two.
func azimuthalGap(az []float64) float64 {
	if len(az) < 2 {
		return 360
	}
	s := append([]float64(nil), az...)
	sort.Float64s(s)
	gap := 360 - s[len(s)-1] + s[0]
	for i := 1; i < len(s); i++ {
		gap = math.Max(gap, s[i]-s[i-1])
	}
	return gap
}

// quality: 0 none, 1 detected only, 2 located fairly, 3 located well.
func quality(n int, gap float64) int {
	switch {
	case n >= 4 && gap <= 180:
		return 3
	case n >= 3 && gap <= 270:
		return 2
	case n >= 1:
		return 1
	}
	return 0
}

func cellQuality(cell LonLat, stations []LonLat, radiusKm float64) int {
	var az []float64
	for _, s := range stations {
		if distanceKm(cell, s) <= radiusKm {
			az = append(az, azimuthDeg(cell, s))
		}
	}
	return quality(len(az), azimuthalGap(az))
}

// gridAround is a grid around the points, padded by padKm, with square-ish cells.
func gridAround(points []LonLat, padKm float64, cols int) Grid {
	minLon, maxLon, minLat, maxLat := math.Inf(1), math.Inf(-1), math.Inf(1), math.Inf(-1)
	for _, p := range points {
		minLon, maxLon = math.Min(minLon, p.Lon), math.Max(maxLon, p.Lon)
		minLat, maxLat = math.Min(minLat, p.Lat), math.Max(maxLat, p.Lat)
	}
	midLat := (minLat + maxLat) / 2
	padLat := padKm / 111.2
	padLon := padKm / (111.2 * math.Cos(rad(midLat)))
	lon0, lat0 := minLon-padLon, minLat-padLat
	width := maxLon + padLon - lon0
	height := maxLat + padLat - lat0
	dlon := width / float64(cols)
	dlat := dlon * math.Cos(rad(midLat))
	return Grid{Lon0: lon0, Lat0: lat0, DLon: dlon, DLat: dlat, Cols: cols, Rows: max(1, int(math.Ceil(height/dlat)))}
}

func (g Grid) centre(i int) LonLat {
	return LonLat{Lon: g.Lon0 + (float64(i%g.Cols)+0.5)*g.DLon, Lat: g.Lat0 + (float64(i/g.Cols)+0.5)*g.DLat}
}

func coverageCells(g Grid, stations []LonLat, radiusKm float64) []int {
	out := make([]int, g.Cols*g.Rows)
	for i := range out {
		out[i] = cellQuality(g.centre(i), stations, radiusKm)
	}
	return out
}

func (g Grid) cellAreaKm2() float64 {
	midLat := g.Lat0 + float64(g.Rows)*g.DLat/2
	return g.DLat * 111.2 * g.DLon * 111.2 * math.Cos(rad(midLat))
}

func round(v float64, places int) float64 {
	p := math.Pow(10, float64(places))
	return math.Round(v*p) / p
}

func areaByQuality(g Grid, cells []int) QualityArea {
	n := [4]int{}
	for _, c := range cells {
		n[c]++
	}
	a := g.cellAreaKm2()
	return QualityArea{Good: round(float64(n[3])*a, 1), Fair: round(float64(n[2])*a, 1), Poor: round(float64(n[1])*a, 1)}
}

// detectionKm is the detection distance for an event of magnitude m at a volcano network: 8 km at M1, doubling per
// unit, between 4 and 60 km.
func detectionKm(m *float64) float64 {
	mag := 1.0
	if m != nil {
		mag = *m
	}
	return math.Min(60, math.Max(4, 8*math.Pow(2, mag-1)))
}

type eventInput struct {
	ID, Name  string
	Time      time.Time
	Magnitude *float64
	Lon, Lat  float64
	Picked    []string
}

func eventInputs(evs []CatalogueEvent) []eventInput {
	var out []eventInput
	for _, e := range evs {
		if e.Origin == nil {
			continue
		}
		set := map[string]bool{}
		for _, p := range e.Picks {
			if strings.HasPrefix(strings.ToUpper(p.Phase), "P") {
				if st := stationOfSID(p.SID); st != "" {
					set[st] = true
				}
			}
		}
		out = append(out, eventInput{ID: e.ID, Name: e.Name, Time: e.Time, Magnitude: e.Magnitude, Lon: e.Origin.Longitude, Lat: e.Origin.Latitude, Picked: keys(set)})
	}
	return out
}

// eventEffect judges an event by its P picks; without picks, by the stations within detection distance of its
// magnitude. Locatable with four stations or more.
func eventEffect(e eventInput, stations map[string]LonLat, lost map[string]bool) EventEffect {
	basis := "picks"
	before := e.Picked
	if len(before) == 0 {
		basis = "estimated"
		for _, code := range keys(stations) {
			if distanceKm(LonLat{e.Lon, e.Lat}, stations[code]) <= detectionKm(e.Magnitude) {
				before = append(before, code)
			}
		}
	}
	lostList := []string{}
	after := 0
	for _, s := range before {
		if lost[s] {
			lostList = append(lostList, s)
		} else {
			after++
		}
	}
	return EventEffect{ID: e.ID, Name: e.Name, Time: e.Time, Magnitude: e.Magnitude, Lon: e.Lon, Lat: e.Lat,
		StationsBefore: len(before), StationsAfter: after, LostStations: lostList,
		LocatableBefore: len(before) >= 4, LocatableAfter: after >= 4, Basis: basis}
}
