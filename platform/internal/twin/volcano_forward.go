package twin

import (
	"math"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/api"
)

// SourceInput is a deformation source to model: a Mogi point source, or a rectangular dislocation (Okada). Positions
// are km east and north of the summit, depths km below it, rates per year.
type SourceInput struct {
	Kind             string   `json:"kind"`
	EastKm           float64  `json:"east_km"`
	NorthKm          float64  `json:"north_km"`
	DepthKm          float64  `json:"depth_km"`
	DVM3PerYr        *float64 `json:"dv_m3_per_yr,omitempty"`
	StrikeDeg        *float64 `json:"strike_deg,omitempty"`
	DipDeg           *float64 `json:"dip_deg,omitempty"`
	LengthKm         *float64 `json:"length_km,omitempty"`
	WidthKm          *float64 `json:"width_km,omitempty"`
	StrikeSlipMPerYr *float64 `json:"strike_slip_m_per_yr,omitempty"`
	DipSlipMPerYr    *float64 `json:"dip_slip_m_per_yr,omitempty"`
	OpeningMPerYr    *float64 `json:"opening_m_per_yr,omitempty"`
}

type forwardInput struct {
	Source *SourceInput `json:"source"`
	Window *struct {
		From *time.Time `json:"from"`
		To   *time.Time `json:"to"`
	} `json:"window"`
	Title *string `json:"title"`
	Notes *string `json:"notes"`
}

type stationFit struct {
	Station    string   `json:"station"`
	E          float64  `json:"e_m"`
	N          float64  `json:"n_m"`
	Observed   *Vel     `json:"observed"`
	Predicted  Vel      `json:"predicted"`
	Residual   *Vel     `json:"residual"`
	Normalised *float64 `json:"normalised"`
}

type TiltFit struct {
	Station string `json:"station"`
	// RadialMicroradPerYr is positive when the ground tilts down away from the summit.
	RadialMicroradPerYr float64 `json:"radial_urad_per_yr"`
}

type Misfit struct {
	Stations          int     `json:"stations"`
	WRMS              float64 `json:"wrms_mm_yr"`
	ChiSquaredReduced float64 `json:"chi2r"`
	VarianceReduction float64 `json:"variance_reduction"`
}

// Field is the modelled vertical velocity on a grid around the summit, mm/yr.
type Field struct {
	E0    float64   `json:"e0_m"`
	N0    float64   `json:"n0_m"`
	StepM float64   `json:"step_m"`
	Cols  int       `json:"cols"`
	Rows  int       `json:"rows"`
	Up    []float64 `json:"up_mm_yr"`
}

type ForwardResult struct {
	Source      SourceInput  `json:"source"`
	Window      Window       `json:"window"`
	Deformation Part         `json:"deformation"`
	Stations    []stationFit `json:"stations"`
	Tilt        []TiltFit    `json:"tilt"`
	Misfit      Misfit       `json:"misfit"`
	Field       Field        `json:"field"`
}

// ForwardRun is a forward model kept with its inputs and what it gave.
type ForwardRun struct {
	ID        string        `json:"id"`
	Name      string        `json:"name"`
	Volcano   string        `json:"volcano"`
	Title     string        `json:"title"`
	Notes     string        `json:"notes"`
	Result    ForwardResult `json:"result"`
	CreatedAt time.Time     `json:"created_at"`
	CreatedBy string        `json:"created_by"`
	UpdatedAt time.Time     `json:"updated_at"`
}

func between(v *float64, lo, hi float64) bool {
	return v != nil && *v >= lo && *v <= hi && !math.IsNaN(*v)
}

func zero(v *float64) float64 {
	if v == nil {
		return 0
	}
	return *v
}

// checkSource validates a source and drops the parameters its kind does not use.
func checkSource(in *SourceInput) (SourceInput, error) {
	if in == nil {
		return SourceInput{}, fail(400, "source is required")
	}
	s := *in
	if math.Abs(s.EastKm) > 50 || math.Abs(s.NorthKm) > 50 || math.IsNaN(s.EastKm) || math.IsNaN(s.NorthKm) {
		return s, fail(400, "east_km and north_km are within 50 km of the summit")
	}
	if !between(&s.DepthKm, 0.05, 30) {
		return s, fail(400, "depth_km is from 0.05 to 30")
	}
	switch s.Kind {
	case "mogi":
		if !between(s.DVM3PerYr, -1e10, 1e10) || *s.DVM3PerYr == 0 {
			return s, fail(400, "dv_m3_per_yr is a volume change per year, not zero, of at most 1e10 m³")
		}
		return SourceInput{Kind: "mogi", EastKm: s.EastKm, NorthKm: s.NorthKm, DepthKm: s.DepthKm, DVM3PerYr: s.DVM3PerYr}, nil
	case "okada":
		switch {
		case !between(s.StrikeDeg, 0, 360):
			return s, fail(400, "strike_deg is from 0 to 360")
		case !between(s.DipDeg, 0, 90):
			return s, fail(400, "dip_deg is from 0 to 90")
		case !between(s.LengthKm, 0.01, 50) || !between(s.WidthKm, 0.01, 50):
			return s, fail(400, "length_km and width_km are from 0.01 to 50")
		}
		for _, v := range []*float64{s.StrikeSlipMPerYr, s.DipSlipMPerYr, s.OpeningMPerYr} {
			if v != nil && !between(v, -100, 100) {
				return s, fail(400, "slip and opening are at most 100 m per year")
			}
		}
		if zero(s.StrikeSlipMPerYr) == 0 && zero(s.DipSlipMPerYr) == 0 && zero(s.OpeningMPerYr) == 0 {
			return s, fail(400, "give a strike slip, dip slip or opening")
		}
		if top := s.DepthKm - math.Sin(*s.DipDeg*math.Pi/180)**s.WidthKm/2; top < 0 {
			return s, fail(422, "the dislocation reaches above the ground: make it deeper, narrower or less steep")
		}
		s.DVM3PerYr = nil
		return s, nil
	}
	return s, fail(400, "kind is mogi or okada")
}

// displacement is the source's velocity at a point, mm/yr.
func displacement(src SourceInput, e, n float64) Vel {
	var ue, un, uu float64
	if src.Kind == "mogi" {
		ue, un, uu = mogi(src.EastKm*1000, src.NorthKm*1000, src.DepthKm*1000, *src.DVM3PerYr, e, n)
	} else {
		ue, un, uu = okada(Rect{
			E: src.EastKm * 1000, N: src.NorthKm * 1000, Depth: src.DepthKm * 1000, StrikeDeg: *src.StrikeDeg, DipDeg: *src.DipDeg,
			Length: *src.LengthKm * 1000, Width: *src.WidthKm * 1000,
			StrikeSlip: zero(src.StrikeSlipMPerYr), DipSlip: zero(src.DipSlipMPerYr), Opening: zero(src.OpeningMPerYr),
		}, e, n)
	}
	return Vel{VE: round(ue*1000, 3), VN: round(un*1000, 3), VU: round(uu*1000, 3)}
}

// misfit compares the modelled velocities with the observed ones, weighted by their 1σ. params is the number of
// parameters fitted to them (none for a forward model).
func misfit(fits []stationFit, params int) Misfit {
	var chi2, w, power float64
	k := 0
	for _, f := range fits {
		o := f.Observed
		if o == nil {
			continue
		}
		k++
		for _, c := range [][3]float64{{o.VE, f.Predicted.VE, o.SE}, {o.VN, f.Predicted.VN, o.SN}, {o.VU, f.Predicted.VU, o.SU}} {
			s := math.Max(c[2], 0.1)
			r := (c[0] - c[1]) / s
			chi2 += r * r
			w += 1 / (s * s)
			power += c[0] * c[0] / (s * s)
		}
	}
	if k == 0 {
		return Misfit{}
	}
	dof := 3*k - params
	m := Misfit{Stations: k, WRMS: round(math.Sqrt(chi2/w), 2)}
	if dof > 0 {
		m.ChiSquaredReduced = round(chi2/float64(dof), 2)
	}
	if power > 0 {
		m.VarianceReduction = round(1-chi2/power, 3)
	}
	return m
}

func (s *Service) readForward(c *volcanoCall, in *forwardInput) (SourceInput, Window, error) {
	src, err := checkSource(in.Source)
	if err != nil {
		return src, Window{}, err
	}
	now := s.now()
	win := Window{now.Add(-90 * 24 * time.Hour), now}
	if in.Window != nil {
		if in.Window.To != nil {
			win.To = in.Window.To.UTC()
		}
		if in.Window.From != nil {
			win.From = in.Window.From.UTC()
		} else {
			win.From = win.To.Add(-90 * 24 * time.Hour)
		}
	}
	switch {
	case win.To.After(now.Add(time.Minute)):
		return src, win, fail(422, "the window ends in the future")
	case win.To.Sub(win.From) < 7*24*time.Hour:
		return src, win, fail(400, "the window is at least 7 days")
	case win.To.Sub(win.From) > 5*366*24*time.Hour:
		return src, win, fail(400, "the window is at most five years")
	}
	return src, win, nil
}

// forward runs a source against the stations the caller may see: deformation's network for its readers (with the
// observed velocities over the window), otherwise the registry's located stations.
func (s *Service) forward(c *volcanoCall, src SourceInput, win Window) (ForwardResult, error) {
	summit := summitOf(c.volcano)
	if summit == nil {
		return ForwardResult{}, fail(422, "the volcano has no summit position in the registry")
	}
	res := ForwardResult{Source: src, Window: win, Stations: []stationFit{}, Tilt: []TiltFit{}}
	ctx := c.ctx()
	type pos struct{ e, n float64 }
	at := map[string]pos{}
	observed := map[string]*Vel{}
	if !c.access.deformation {
		res.Deformation = Part{PartForbidden}
	} else if net, err := s.deformationFor(ctx, c.volcano.ID); err != nil {
		res.Deformation = partFor(true, err)
	} else {
		res.Deformation = Part{PartOK}
		for _, st := range net.Stations {
			if st.Role == "monitoring" {
				e, n := toLocal(st.Lon, st.Lat, summit.Lon, summit.Lat)
				at[st.Code] = pos{e, n}
			}
		}
		vs, err := s.velocities(ctx, c.volcano.ID, win.From.Truncate(time.Hour), win.To.Truncate(time.Hour))
		if err != nil {
			res.Deformation = partFor(true, err)
		}
		for _, v := range vs {
			observed[v.Station] = &Vel{VE: v.VE, VN: v.VN, VU: v.VU, SE: v.SE, SN: v.SN, SU: v.SU}
		}
		if tilts, err := fetch(s, key("tilt-stations", c.volcano.ID), func() ([]TiltStation, error) { return s.vsrc().TiltStations(ctx, c.volcano.ID) }); err == nil {
			for _, t := range tilts {
				p, ok := at[t.Station]
				if !ok {
					continue
				}
				res.Tilt = append(res.Tilt, TiltFit{Station: t.Station, RadialMicroradPerYr: round(radialTilt(src, p.e, p.n)*1e6, 3)})
			}
		}
	}
	if len(at) == 0 {
		for _, st := range volcanoStations(s.doc(), c.volcano.ID) {
			n := Node{Kind: "station", Station: st.Code, SiteID: st.ID, Restricted: st.Classification == wire.ClassRestricted}
			if st.Placement.Kind == wire.PlaceGeo && c.access.view.node(n) && c.access.view.locate(n) && slices.Contains(st.Disciplines, "deformation") {
				e, nn := toLocal(st.Placement.Lon, st.Placement.Lat, summit.Lon, summit.Lat)
				at[st.Code] = pos{e, nn}
			}
		}
	}
	codes := make([]string, 0, len(at))
	for code := range at {
		codes = append(codes, code)
	}
	slices.Sort(codes)
	for _, code := range codes {
		p := at[code]
		f := stationFit{Station: code, E: round(p.e, 1), N: round(p.n, 1), Predicted: displacement(src, p.e, p.n), Observed: observed[code]}
		if o := f.Observed; o != nil {
			r := Vel{VE: round(o.VE-f.Predicted.VE, 2), VN: round(o.VN-f.Predicted.VN, 2), VU: round(o.VU-f.Predicted.VU, 2)}
			f.Residual = &r
			nz := round(math.Sqrt((sq(r.VE/math.Max(o.SE, 0.1))+sq(r.VN/math.Max(o.SN, 0.1))+sq(r.VU/math.Max(o.SU, 0.1)))/3), 2)
			f.Normalised = &nz
		}
		res.Stations = append(res.Stations, f)
	}
	res.Misfit = misfit(res.Stations, 0)
	half := 6000.0
	for _, f := range res.Stations {
		half = math.Max(half, math.Hypot(f.E, f.N)*1.2)
	}
	half = math.Min(half, 25000)
	const cols = 41
	step := 2 * half / (cols - 1)
	res.Field = Field{E0: -half, N0: -half, StepM: round(step, 1), Cols: cols, Rows: cols, Up: make([]float64, cols*cols)}
	for r := 0; r < cols; r++ {
		for k := 0; k < cols; k++ {
			res.Field.Up[r*cols+k] = round(displacement(src, -half+float64(k)*step, -half+float64(r)*step).VU, 2)
		}
	}
	return res, nil
}

func sq(v float64) float64 { return v * v }

// radialTilt is the ground tilt down and away from the summit, radians per year: exact for Mogi, from the modelled
// uplift's gradient for a dislocation.
func radialTilt(src SourceInput, e, n float64) float64 {
	r := math.Hypot(e, n)
	if r < 1 {
		return 0
	}
	if src.Kind == "mogi" {
		se, sn := src.EastKm*1000, src.NorthKm*1000
		t := mogiTilt(se, sn, src.DepthKm*1000, *src.DVM3PerYr, e, n)
		// Project the tilt (radial about the source) onto the direction away from the summit.
		dr := math.Hypot(e-se, n-sn)
		if dr < 1 {
			return 0
		}
		return t * ((e-se)*e + (n-sn)*n) / (dr * r)
	}
	const h = 5.0
	ue, un := e/r, n/r
	up1 := displacement(src, e+ue*h, n+un*h).VU
	up0 := displacement(src, e-ue*h, n-un*h).VU
	return -(up1 - up0) / 1000 / (2 * h)
}

func (s *Service) postForward(c *volcanoCall) (int, any, error) {
	var in forwardInput
	if err := c.decode(&in); err != nil {
		return 0, nil, err
	}
	src, win, err := s.readForward(c, &in)
	if err != nil {
		return 0, nil, err
	}
	res, err := s.forward(c, src, win)
	if err != nil {
		return 0, nil, err
	}
	return 200, res, nil
}

// ---- runs ---------------------------------------------------------------------------------------------------------

func (s *Service) listRuns(c *volcanoCall) (int, any, error) {
	runs, err := s.Store.ForwardRuns(c.ctx(), c.volcano.ID)
	if err != nil {
		return 0, nil, err
	}
	slices.SortFunc(runs, func(a, b ForwardRun) int { return b.CreatedAt.Compare(a.CreatedAt) })
	if runs == nil {
		runs = []ForwardRun{}
	}
	return 200, map[string]any{"runs": runs}, nil
}

func (s *Service) run(c *volcanoCall) (ForwardRun, error) {
	r, ok, err := s.Store.ForwardRun(c.ctx(), c.r.PathValue("run"))
	if err != nil {
		return r, err
	}
	if !ok || r.Volcano != c.volcano.ID {
		return r, fail(404, "no such forward-model run")
	}
	return r, nil
}

func (s *Service) getRun(c *volcanoCall) (int, any, error) {
	r, err := s.run(c)
	if err != nil {
		return 0, nil, err
	}
	return 200, r, nil
}

func checkText(title, notes *string, needTitle bool) error {
	if title != nil || needTitle {
		if title == nil || strings.TrimSpace(*title) == "" || len([]rune(*title)) > 120 {
			return fail(400, "title is required, at most 120 characters")
		}
	}
	if notes != nil && len([]rune(*notes)) > 2000 {
		return fail(400, "notes are at most 2000 characters")
	}
	return nil
}

func (s *Service) createRun(c *volcanoCall) (int, any, error) {
	var in forwardInput
	if err := c.decode(&in); err != nil {
		return 0, nil, err
	}
	if err := checkText(in.Title, in.Notes, true); err != nil {
		return 0, nil, err
	}
	src, win, err := s.readForward(c, &in)
	if err != nil {
		return 0, nil, err
	}
	res, err := s.forward(c, src, win)
	if err != nil {
		return 0, nil, err
	}
	now := s.now()
	id := api.NewID("fr")
	r := ForwardRun{ID: id, Name: resname.MustBuild("twin_forward_run", id), Volcano: c.volcano.ID, Title: strings.TrimSpace(*in.Title), Result: res, CreatedAt: now, CreatedBy: c.actor(), UpdatedAt: now}
	if in.Notes != nil {
		r.Notes = *in.Notes
	}
	if err := s.Store.PutForwardRun(c.ctx(), r); err != nil {
		return 0, nil, err
	}
	c.audit("forward run saved", r.Name, "volcano", r.Volcano, "kind", src.Kind)
	return 201, r, nil
}

func (s *Service) patchRun(c *volcanoCall) (int, any, error) {
	r, err := s.run(c)
	if err != nil {
		return 0, nil, err
	}
	var in forwardInput
	if err := c.decode(&in); err != nil {
		return 0, nil, err
	}
	if in.Source != nil || in.Window != nil {
		return 0, nil, fail(400, "a run's inputs do not change; save a new run")
	}
	if err := checkText(in.Title, in.Notes, false); err != nil {
		return 0, nil, err
	}
	if in.Title != nil {
		r.Title = strings.TrimSpace(*in.Title)
	}
	if in.Notes != nil {
		r.Notes = *in.Notes
	}
	r.UpdatedAt = s.now()
	if err := s.Store.PutForwardRun(c.ctx(), r); err != nil {
		return 0, nil, err
	}
	c.audit("forward run updated", r.Name)
	return 200, r, nil
}

func (s *Service) deleteRun(c *volcanoCall) (int, any, error) {
	r, err := s.run(c)
	if err != nil {
		return 0, nil, err
	}
	if _, err := s.Store.DeleteForwardRun(c.ctx(), r.ID); err != nil {
		return 0, nil, err
	}
	c.audit("forward run deleted", r.Name)
	return 204, nil, nil
}
