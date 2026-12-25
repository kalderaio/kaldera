package twin

import (
	"encoding/binary"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sync"
)

// DEM is a local elevation model of SRTM-style tiles (one degree each, named like S08E100.hgt, big-endian 16-bit
// metres, rows from the north, 1201 or 3601 a side), so an air-gapped site draws its terrain without a tile server.
type DEM struct {
	Dir string

	mu    sync.Mutex
	tiles map[string]*hgt
}

type hgt struct {
	size int
	data []int16
}

const hgtVoid = -32768

func NewDEM(dir string) (*DEM, error) {
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return nil, fmt.Errorf("twin: the DEM directory %q is not readable", dir)
	}
	return &DEM{Dir: dir, tiles: map[string]*hgt{}}, nil
}

func tileName(lat, lon float64) string {
	la, lo := int(math.Floor(lat)), int(math.Floor(lon))
	ns, ew := "N", "E"
	if la < 0 {
		ns, la = "S", -la
	}
	if lo < 0 {
		ew, lo = "W", -lo
	}
	return fmt.Sprintf("%s%02d%s%03d.hgt", ns, la, ew, lo)
}

func (d *DEM) tile(name string) *hgt {
	d.mu.Lock()
	defer d.mu.Unlock()
	if t, ok := d.tiles[name]; ok {
		return t
	}
	var t *hgt
	if b, err := os.ReadFile(filepath.Join(d.Dir, name)); err == nil {
		if size := int(math.Sqrt(float64(len(b) / 2))); size*size*2 == len(b) && size > 1 {
			t = &hgt{size: size, data: make([]int16, size*size)}
			for i := range t.data {
				t.data[i] = int16(binary.BigEndian.Uint16(b[2*i:]))
			}
		}
	}
	d.tiles[name] = t
	return t
}

// Elevation is the bilinear height at a point; false where there is no tile or the tile has a hole.
func (d *DEM) Elevation(lat, lon float64) (float64, bool) {
	t := d.tile(tileName(lat, lon))
	if t == nil {
		return 0, false
	}
	n := float64(t.size - 1)
	x := (lon - math.Floor(lon)) * n
	y := (math.Floor(lat) + 1 - lat) * n
	x0, y0 := int(math.Floor(x)), int(math.Floor(y))
	x1, y1 := min(x0+1, t.size-1), min(y0+1, t.size-1)
	fx, fy := x-float64(x0), y-float64(y0)
	at := func(r, c int) (float64, bool) {
		v := t.data[r*t.size+c]
		return float64(v), v != hgtVoid
	}
	a, ok1 := at(y0, x0)
	b, ok2 := at(y0, x1)
	c, ok3 := at(y1, x0)
	e, ok4 := at(y1, x1)
	if !ok1 || !ok2 || !ok3 || !ok4 {
		return 0, false
	}
	return a*(1-fx)*(1-fy) + b*fx*(1-fy) + c*(1-fx)*fy + e*fx*fy, true
}

// Terrain is a square grid of heights around an origin, metres east and north of it; nil where unknown.
type Terrain struct {
	Source string     `json:"source"`
	E0     float64    `json:"e0_m"`
	N0     float64    `json:"n0_m"`
	StepM  float64    `json:"step_m"`
	Cols   int        `json:"cols"`
	Rows   int        `json:"rows"`
	Height []*float64 `json:"elevation_m"`
}

// grid samples the DEM on cols×cols points spanning ±half metres around the origin; nil when it covers none of it.
func (d *DEM) grid(lat0, lon0, half float64, cols int) *Terrain {
	step := 2 * half / float64(cols-1)
	t := &Terrain{Source: "dem", E0: -half, N0: -half, StepM: round(step, 1), Cols: cols, Rows: cols, Height: make([]*float64, cols*cols)}
	any := false
	c := math.Cos(lat0 * math.Pi / 180)
	for r := 0; r < cols; r++ {
		for k := 0; k < cols; k++ {
			e, n := -half+float64(k)*step, -half+float64(r)*step
			if h, ok := d.Elevation(lat0+n/mPerDegLat, lon0+e/(mPerDegLonEq*c)); ok {
				v := math.Round(h)
				t.Height[r*cols+k] = &v
				any = true
			}
		}
	}
	if !any {
		return nil
	}
	return t
}
