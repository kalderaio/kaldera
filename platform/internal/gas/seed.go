package gas

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"math/rand/v2"
	"time"
)

// The development sample: fictional instruments, fumaroles and campaigns around the demo registry's volcano, with
// generated measurements. Every record carries origin "sample".

var SampleVolcano = struct {
	ID       string
	Lon, Lat float64
}{"volcano1", 100.4457, -7.5407}

const sampleAnchorID = "~sample-anchor"

type sampleAnchor struct {
	At time.Time `json:"at"`
}

func destination(lon, lat, bearingDeg, metres float64) (float64, float64) {
	d := metres / earthR
	b := bearingDeg * math.Pi / 180
	p1, l1 := lat*math.Pi/180, lon*math.Pi/180
	p2 := math.Asin(math.Sin(p1)*math.Cos(d) + math.Cos(p1)*math.Sin(d)*math.Cos(b))
	l2 := l1 + math.Atan2(math.Sin(b)*math.Sin(d)*math.Cos(p1), math.Cos(d)-math.Sin(p1)*math.Sin(p2))
	return round(l2*180/math.Pi, 6), round(p2*180/math.Pi, 6)
}

type sampleInstrument struct {
	id, name, kind      string
	bearing, km, planeB float64
}

var sampleInstruments = []sampleInstrument{
	{"doas-west", "Scanning DOAS West", "scanning_doas", 248, 5.5, 338},
	{"doas-northwest", "Scanning DOAS North-west", "scanning_doas", 259, 7.5, 350},
	{"doas-mobile", "Mobile DOAS", "mobile_doas", 200, 9, 0},
	{"mg-rim-west", "MultiGAS west rim", "multigas", 245, 0.35, 0},
	{"mg-rim-south", "MultiGAS south rim", "multigas", 190, 0.3, 0},
}

// scenario is the sample's state at a time: quiet degassing, then over the last five days before the anchor a rise
// in SO2 flux and, in the final hours, a CO2/SO2 jump.
type scenario struct {
	fluxTD, dirDeg, speedMS, heightM float64
	co2so2, h2sso2, h2oso2           float64
}

func scenarioAt(anchor, at time.Time, rng *rand.Rand) scenario {
	h := anchor.Sub(at).Hours()
	day := float64(at.Unix()) / 86400
	s := scenario{fluxTD: 260 + 60*math.Sin(day*0.9), dirDeg: math.Mod(252+10*math.Sin(day*1.7)+5*math.Sin(day*6.1)+360, 360),
		speedMS: 6 + 2.5*math.Sin(day*2.3), heightM: 1900 + 250*math.Sin(day*1.3), co2so2: 3.6 + 0.4*math.Sin(day*1.1), h2sso2: 0.22, h2oso2: 38}
	if h < 120 {
		f := math.Min(1, (120-math.Max(h, -48))/120)
		s.fluxTD += 1100 * f * f
		s.co2so2 += 0.8 * f
	}
	if h < 8 {
		s.co2so2 = 8.2 + 0.5*math.Sin(day*30)
		s.h2sso2 = 0.3
	}
	s.fluxTD *= 1 + 0.12*rng.NormFloat64()
	s.co2so2 *= 1 + 0.08*rng.NormFloat64()
	s.h2sso2 *= 1 + 0.1*rng.NormFloat64()
	s.h2oso2 *= 1 + 0.15*rng.NormFloat64()
	s.dirDeg = math.Mod(s.dirDeg+3*rng.NormFloat64()+360, 360)
	s.speedMS = math.Max(1.5, s.speedMS*(1+0.08*rng.NormFloat64()))
	return s
}

// sampleScan draws a scan profile for the plume of the scenario as the instrument sees it, scaled so its flux is
// the scenario's.
func sampleScan(in Instrument, sc scenario, at time.Time, rng *rand.Rand) ScanInput {
	g := *in.Scan
	vb, vk := bearingKm(SampleVolcano.Lon, SampleVolcano.Lat, in.Lon, in.Lat)
	off := vk * 1000 * math.Sin((vb-sc.dirDeg)*math.Pi/180)
	along := math.Max(500, vk*1000*math.Cos((vb-sc.dirDeg)*math.Pi/180))
	side := math.Cos((sc.dirDeg + 90 - g.PlaneBearingDeg) * math.Pi / 180)
	centre := math.Atan2(-off*math.Copysign(1, side), sc.heightM) * 180 / math.Pi
	width := math.Atan2(math.Max(250, 0.22*along), sc.heightM) * 180 / math.Pi
	var angles, cols, errs []float64
	for a := g.MinAngleDeg; a <= g.MaxAngleDeg+1e-9; a += g.StepDeg {
		angles = append(angles, round(a, 2))
		cols = append(cols, math.Exp(-0.5*math.Pow((a-centre)/(width/2), 2)))
	}
	unit := scanFlux(g, angles, cols, nil, sc.heightM, sc.speedMS, sc.dirDeg, "wind_model")
	scale := 0.0
	if unit.kgS > 0 {
		scale = sc.fluxTD / kgsToTD(unit.kgS)
	}
	cloudy := rng.Float64() < 0.08
	for i := range cols {
		noise := 3 + 0.04*cols[i]*scale
		if cloudy {
			noise *= 4
		}
		cols[i] = round(cols[i]*scale+12+noise*rng.NormFloat64(), 1)
		errs = append(errs, round(noise, 1))
	}
	return ScanInput{StartedAt: at, DurationS: 420, HeightM: round(sc.heightM, 0), SpeedMS: round(sc.speedMS, 2), DirDeg: round(sc.dirDeg, 1),
		SpeedSource: "wind_model", Angles: angles, Columns: cols, ColumnErr: errs, Origin: "sample"}
}

func sampleReading(in Instrument, sc scenario, at time.Time, rng *rand.Rand) ReadingInput {
	vb, _ := bearingKm(SampleVolcano.Lon, SampleVolcano.Lat, in.Lon, in.Lat)
	inPlume := math.Cos((vb - sc.dirDeg) * math.Pi / 180)
	so2 := math.Max(0.1, (2+sc.fluxTD/120)*math.Max(0.05, inPlume)*(1+0.2*rng.NormFloat64()))
	r2 := math.Min(0.99, 0.55+0.4*math.Min(1, so2/5)+0.03*rng.NormFloat64())
	x := ReadingInput{At: at, WindowS: 1800, SO2PeakPPM: round(so2, 2), CO2SO2: ptr(round(sc.co2so2, 2)), H2SSO2: ptr(round(sc.h2sso2, 3)), H2OSO2: ptr(round(sc.h2oso2, 1)),
		R2CO2: ptr(round(r2, 2)), R2H2S: ptr(round(math.Min(0.99, r2+0.02), 2)), R2H2O: ptr(round(r2-0.1, 2)), Origin: "sample"}
	if rng.Float64() < 0.03 {
		x.Flags = []string{"sensor_drift"}
	}
	return x
}

// Seed writes the sample when no instrument exists: instruments, fumaroles, campaigns with samples in each custody
// state, thresholds and 30 days of measurements. It answers how many objects it wrote.
func (s *Service) Seed(ctx context.Context) (int, error) {
	now := s.now()
	n := 0
	err := s.Store.Write(ctx, func(t tx) error {
		if len(allInstruments(t, "")) > 0 {
			return nil
		}
		anchor := sampleAnchor{At: now}
		t.Put(kThresholds, sampleAnchorID, &anchor)
		th := defaultThresholds(SampleVolcano.ID)
		th.FluxWatchTD, th.FluxWarningTD, th.CO2SO2Warning = 1000, 3000, ptr(15.0)
		th.UpdatedBy, th.UpdatedAt, th.DefaultsInUse = "sample", ptr(now), false
		t.Put(kThresholds, th.VolcanoID, &th)
		for _, si := range sampleInstruments {
			lon, lat := destination(SampleVolcano.Lon, SampleVolcano.Lat, si.bearing, si.km*1000)
			in := Instrument{ID: si.id, VolcanoID: SampleVolcano.ID, DisplayName: si.name, Kind: si.kind, Lon: lon, Lat: lat, Active: true, Origin: "sample",
				Notes: "Sample instrument for development; its measurements are generated.", CreatedAt: now, UpdatedAt: now}
			if si.kind == "scanning_doas" {
				in.Scan = &ScanGeometry{PlaneBearingDeg: si.planeB, ConeDeg: 90, MinAngleDeg: -80, MaxAngleDeg: 80, StepDeg: 3.2}
			}
			in.Name = nameOf("gas_instrument", in.ID)
			t.Put(kInstruments, in.ID, &in)
			n++
		}
		n += seedHistory(t, now.Add(-30*24*time.Hour), now, now)
		n += seedCampaigns(t, now)
		return nil
	})
	return n, err
}

func sampleRNG(at time.Time, salt string) *rand.Rand {
	var h uint64 = 1469598103934665603
	for _, c := range salt {
		h = (h ^ uint64(c)) * 1099511628211
	}
	return rand.New(rand.NewPCG(uint64(at.Unix()), h))
}

// seedHistory writes the sample instruments' measurements in [from, to).
func seedHistory(t tx, from, to, anchor time.Time) int {
	n := 0
	for _, in := range allInstruments(t, "") {
		if in.Origin != "sample" || !in.Active {
			continue
		}
		switch in.Kind {
		case "scanning_doas":
			for at := from.Truncate(15 * time.Minute); at.Before(to); at = at.Add(15 * time.Minute) {
				if at.Before(from) || !daylight(SampleVolcano.Lon, at) {
					continue
				}
				rng := sampleRNG(at, in.ID)
				sc, prof := buildScan(in, sampleScan(in, scenarioAt(anchor, at, rng), at, rng), at)
				putScan(t, sc, prof)
				n++
			}
		case "multigas":
			for at := from.Truncate(30 * time.Minute); at.Before(to); at = at.Add(30 * time.Minute) {
				if at.Before(from) {
					continue
				}
				rng := sampleRNG(at, in.ID)
				putReading(t, buildReading(in, sampleReading(in, scenarioAt(anchor, at, rng), at, rng)))
				n++
			}
		case "mobile_doas":
			for _, d := range []int{27, 19, 11, 3} {
				at := dayStart(from.Add(time.Duration(30-d) * 24 * time.Hour)).Add(2 * time.Hour)
				if at.Before(from) || !at.Before(to) {
					continue
				}
				rng := sampleRNG(at, in.ID)
				x := sampleTraverse(in, scenarioAt(anchor, at, rng), at, rng)
				t.Put(kTraverses, x.ID, &x)
				n++
			}
		}
	}
	return n
}

// sampleTraverse drives an arc 8 km from the vent across the plume.
func sampleTraverse(in Instrument, sc scenario, at time.Time, rng *rand.Rand) Traverse {
	x := Traverse{ID: fmt.Sprintf("tr-sample-%d", at.Unix()), VolcanoID: in.VolcanoID, InstrumentID: ptr(in.ID), StartedAt: at, EndedAt: at.Add(70 * time.Minute),
		PlumeSpeedMS: round(sc.speedMS, 2), PlumeDirectionDeg: round(sc.dirDeg, 1), SpeedSource: "wind_model", Origin: "sample", CreatedBy: "sample", CreatedAt: at,
		Notes: "Sample traverse along the ring road, generated."}
	var shape []float64
	for b := sc.dirDeg - 40; b <= sc.dirDeg+40; b += 1.6 {
		lon, lat := destination(SampleVolcano.Lon, SampleVolcano.Lat, b, 8000)
		w := math.Exp(-0.5 * math.Pow((b-sc.dirDeg)/9, 2))
		shape = append(shape, w)
		x.Points = append(x.Points, TraversePoint{Lon: lon, Lat: lat, Column: w})
	}
	unit, _, _ := traverseFlux(x.Points, sc.speedMS, sc.dirDeg, "wind_model")
	scale := sc.fluxTD / math.Max(unit, 1e-9)
	for i := range x.Points {
		x.Points[i].Column = round(shape[i]*scale+5+4*rng.NormFloat64(), 1)
	}
	x.FluxTD, x.FluxErrTD, x.LengthKm = traverseFlux(x.Points, x.PlumeSpeedMS, x.PlumeDirectionDeg, x.SpeedSource)
	x.Name = nameOf("gas_traverse", x.ID)
	return x
}

type sampleFumarole struct {
	id, name, field string
	bearing, metres float64
	temp            float64
}

var sampleFumaroles = []sampleFumarole{
	{"fu-north-1", "N1", "North crater field", 10, 140, 412},
	{"fu-north-2", "N2", "North crater field", 30, 170, 268},
	{"fu-north-3", "N3", "North crater field", 350, 120, 545},
	{"fu-south-1", "S1", "South crater field", 165, 150, 186},
	{"fu-south-2", "S2", "South crater field", 195, 190, 121},
	{"fu-south-3", "S3", "South crater field", 180, 110, 97},
}

func seedCampaigns(t tx, now time.Time) int {
	n := 0
	for _, f := range sampleFumaroles {
		lon, lat := destination(SampleVolcano.Lon, SampleVolcano.Lat, f.bearing, f.metres)
		x := Fumarole{ID: f.id, VolcanoID: SampleVolcano.ID, DisplayName: f.name, Field: f.field, Lon: lon, Lat: lat, Origin: "sample", UpdatedAt: now, Notes: "Sample fumarole."}
		x.Name = nameOf("fumarole", x.ID)
		t.Put(kFumaroles, x.ID, &x)
		n++
	}
	team := []string{"Field geochemist A (sample)", "Field geochemist B (sample)"}
	camps := []struct {
		id, title string
		daysAgo   int
		states    []string
		tempShift float64
	}{
		{"cp-sample-earlier", "Crater sampling, earlier (sample)", 24, []string{"analysed", "analysed", "analysed", "analysed", "analysed", "discarded"}, 0},
		{"cp-sample-recent", "Crater sampling, recent (sample)", 2, []string{"at_lab", "at_lab", "in_transit", "in_transit", "collected", "collected"}, 35},
	}
	for ci, cp := range camps {
		day := dayStart(now).Add(-time.Duration(cp.daysAgo) * 24 * time.Hour)
		c := Campaign{ID: cp.id, VolcanoID: SampleVolcano.ID, Title: cp.title, StartedOn: day.Format("2006-01-02"), EndedOn: ptr(day.Add(24 * time.Hour).Format("2006-01-02")),
			Team: team, Notes: "Sample campaign for development.", Origin: "sample", CreatedBy: "sample", CreatedAt: day, UpdatedAt: day}
		c.Name = nameOf("gas_campaign", c.ID)
		t.Put(kCampaigns, c.ID, &c)
		n++
		for i, f := range sampleFumaroles {
			at := day.Add(time.Duration(1+i) * time.Hour)
			rng := sampleRNG(at, f.id)
			temp := round(f.temp+cp.tempShift*(1-float64(i)/6)+8*rng.NormFloat64(), 0)
			sm := Sample{ID: fmt.Sprintf("gs-sample-%d-%d", ci+1, i+1), CampaignID: c.ID, FumaroleID: f.id, Code: fmt.Sprintf("SMP-%d-%02d", ci+1, i+1),
				CollectedAt: at, CollectedBy: team[i%2], TemperatureC: &temp, Method: "giggenbach", Status: "collected", Holder: team[i%2], Origin: "sample", Ratios: map[string]float64{},
				Custody: []Custody{{At: at, Action: "collected", Holder: team[i%2], By: "sample"}}}
			state := cp.states[i]
			step := func(after time.Duration, action, holder, note string) {
				sm.Custody = append(sm.Custody, Custody{At: at.Add(after), Action: action, Holder: holder, Note: note, By: "sample"})
				sm.Holder = holder
			}
			if state != "collected" {
				step(20*time.Hour, "shipped", "Courier (sample)", "")
				sm.Status = "in_transit"
			}
			if state == "at_lab" || state == "analysed" || state == "discarded" {
				step(40*time.Hour, "received", "Geochemistry lab (sample)", "")
				sm.Status = "at_lab"
			}
			switch state {
			case "analysed":
				hot := (temp - 90) / 450
				co2 := 2.5 + 3*hot
				mol := map[string]float64{"H2O": round(93-co2-2*hot, 2), "CO2": round(co2, 2), "SO2": round(0.6+1.2*hot, 3), "H2S": round(0.5-0.25*hot, 3),
					"HCl": round(0.15+0.3*hot, 3), "HF": 0.02, "N2": 0.5, "H2": round(0.1+0.5*hot, 3), "CH4": 0.001}
				total := 0.0
				for _, v := range mol {
					total += v
				}
				mol["H2O"] = round(mol["H2O"]+100-total, 2)
				res := Results{Lab: "Geochemistry lab (sample)", AnalysedOn: day.Add(9 * 24 * time.Hour).Format("2006-01-02"), Analyst: "Lab analyst (sample)", MolPct: mol, Total: 100}
				sm = applyResults(sm, res, "sample", at.Add(9*24*time.Hour), "")
			case "discarded":
				step(48*time.Hour, "discarded", "Geochemistry lab (sample)", "bottle cracked in transit")
				sm.Status = "discarded"
			}
			sm.UpdatedAt = sm.Custody[len(sm.Custody)-1].At
			sm.Name = nameOf("gas_sample", sm.ID)
			t.Put(kSamples, sm.ID, &sm)
			n++
		}
	}
	return n
}

// Simulate keeps writing the sample instruments' measurements, up to now, every interval.
func (s *Service) Simulate(ctx context.Context, every time.Duration) {
	last := s.now()
	tk := time.NewTicker(every)
	defer tk.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tk.C:
		}
		now := s.now()
		err := s.Store.Write(ctx, func(t tx) error {
			var a sampleAnchor
			if !t.Get(kThresholds, sampleAnchorID, &a) {
				return nil
			}
			seedHistory(t, last, now, a.At)
			return nil
		})
		if err != nil {
			slog.Error("gas: simulating", "err", err)
			continue
		}
		last = now
	}
}
