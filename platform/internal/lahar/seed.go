package lahar

import (
	"context"
	"math"
	"time"
)

// The sample: fictional rivers, gauges and detectors laid out around a sample volcano, for development. Village and
// bridge names are invented. Times are relative to when the sample is written.

// SampleVolcano is the volcano of the demo registry the sample is laid out around.
var SampleVolcano = struct {
	ID string
	At Coord
}{"volcano1", Coord{100.4457, -7.5407}}

const sampleReviewer = "analyst@example.org"

// channelLine is a river channel from near the summit outwards, bending gradually from one bearing to another.
func channelLine(summit Coord, b, bendTo float64, km int) []Coord {
	p := destination(summit, b, 600)
	out := []Coord{{round6(p[0]), round6(p[1])}}
	for i := 1; i <= km; i++ {
		bb := b + (bendTo-b)*math.Min(1, float64(i)/14) + math.Sin(float64(i)*1.7)*6
		p = destination(p, bb, 1000)
		out = append(out, Coord{round6(p[0]), round6(p[1])})
	}
	return out
}

// sectorPolygon is the upper catchment as a sector from the summit, where the deposits rain turns into lahars lie.
func sectorPolygon(summit Coord, b, half, km float64) []Coord {
	first := destination(summit, b, 300)
	ring := []Coord{{round6(first[0]), round6(first[1])}}
	for i := 0; i <= 6; i++ {
		f := 1.0
		if i == 0 || i == 6 {
			f = 0.85
		}
		p := destination(summit, b-half+2*half*float64(i)/6, km*1000*f)
		ring = append(ring, Coord{round6(p[0]), round6(p[1])})
	}
	return append(ring, ring[0])
}

type riverDef struct {
	id, name              string
	bearing, bendTo, half float64
	volume                float64
	source                string
	asOfDays              int
	template              string
	groups                []string
	area                  string
}

var sampleRivers = []riverDef{
	{"gamma", "Gamma", 165, 172, 7, 2_400_000, "survey", 40, "tpl-road", []string{"g-village-heads", "g-responders", "g-krb3"}, "Village 6, Village 3 and Village 7 along the Gamma"},
	{"omicron", "Omicron", 182, 186, 6, 650_000, "assessment", 20, "", []string{"g-village-heads", "g-responders"}, "Village 1 along the Omicron"},
	{"kappa", "Kappa", 196, 192, 5, 300_000, "estimate", 75, "", []string{"g-responders"}, "Village 2 along the Kappa"},
	{"beta", "Beta", 222, 200, 9, 900_000, "survey", 40, "tpl-road", []string{"g-village-heads", "g-responders", "g-volunteers"}, "Village 4 along the Beta"},
	{"pi", "Pi", 256, 240, 10, 0, "estimate", 0, "", []string{}, "Village 5 along the Pi"},
}

type pointDef struct {
	river, id, name, kind string
	km, population        float64
}

var samplePoints = []pointDef{
	{"gamma", "pt-g-sand3", "Sand-mining site G-3", "sand_mining", 11, 0},
	{"gamma", "pt-g-village7", "Village 7 bridge", "bridge", 13.5, 0},
	{"gamma", "pt-g-village6", "Village 6", "village", 16, 2400},
	{"gamma", "pt-g-village3", "Village 3", "village", 19, 3100},
	{"gamma", "pt-g-ring", "Ring road crossing", "road", 23, 0},
	{"omicron", "pt-o-pit1", "Omicron sand pit O-1", "sand_mining", 10, 0},
	{"omicron", "pt-o-village1", "Village 1", "village", 15, 1800},
	{"kappa", "pt-k-bridge", "Kappa bridge", "bridge", 12, 0},
	{"kappa", "pt-k-village2", "Village 2", "village", 14, 1200},
	{"beta", "pt-b-dam2", "Check dam B-2", "dam", 9, 0},
	{"beta", "pt-b-village4", "Village 4", "village", 13, 2700},
	{"beta", "pt-b-ring", "Ring road bridge", "bridge", 22, 0},
	{"pi", "pt-p-pit4", "Sand pit P-4", "sand_mining", 8, 0},
	{"pi", "pt-p-village5", "Village 5", "village", 15, 1500},
	{"pi", "pt-p-bridge", "Main road bridge", "bridge", 18, 0},
}

type gaugeDef struct {
	id, name, site, instrument string
	at                         Coord
	elev                       float64
	rivers                     []string
}

func sampleGauges(summit Coord) []gaugeDef {
	return []gaugeDef{
		{"rg-summit", "Northern flank", "site-st04", "", Coord{100.429, -7.5105}, 2150, []string{"gamma", "omicron", "kappa", "beta", "pi"}},
		{"rg-st03", "Southern flank", "site-st03", "", Coord{100.471, -7.559}, 1650, []string{"gamma", "omicron"}},
		{"rg-upper", "Upper Gamma", "", "", destination(summit, 163, 7500), 1300, []string{"gamma"}},
		{"rg-charlie", "Charlie post", "site-pos-charlie", "", Coord{100.43, -7.6}, 900, []string{"omicron", "kappa", "beta"}},
		{"rg-delta", "Delta post", "site-pos-delta", "", Coord{100.35, -7.6}, 750, []string{"beta", "pi"}},
		{"rg-bravo", "Bravo post", "site-pos-bravo", "ins-bravo-wx", Coord{100.42, -7.48}, 1350, []string{"pi"}},
		{"rg-echo", "Echo post", "site-pos-echo", "", Coord{100.47, -7.5}, 1500, []string{}},
	}
}

type detectorDef struct {
	id, name, river, kind  string
	km                     float64
	site, station, channel string
	cctv                   string
}

var sampleDetectors = []detectorDef{
	{"fd-g1", "Gamma upper (seismic)", "gamma", "seismic", 5, "site-st05", "ST05", "seismic-rms", ""},
	{"fd-g2", "Gamma AFM 2", "gamma", "afm", 10, "", "", "", ""},
	{"fd-g3", "Gamma AFM 3", "gamma", "afm", 14, "", "", "", "https://cctv.example.org/gamma-3"},
	{"fd-o1", "Omicron AFM 1", "omicron", "afm", 7, "", "", "", ""},
	{"fd-k1", "Kappa AFM 1", "kappa", "afm", 8, "", "", "", ""},
	{"fd-b1", "Beta upper (seismic)", "beta", "seismic", 5.5, "site-st06", "ST06", "seismic-rms", ""},
	{"fd-b2", "Beta AFM 2", "beta", "afm", 9, "", "", "", ""},
	{"fd-p1", "Pi AFM 1", "pi", "afm", 6, "", "", "", ""},
	{"fd-p2", "Pi water level", "pi", "water_level", 12, "", "", "", "https://cctv.example.org/pi-wl"},
}

func isSampleDetector(id string) bool {
	for _, d := range sampleDetectors {
		if d.id == id {
			return true
		}
	}
	return false
}

func optStr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func optNum(v float64) *float64 {
	if v == 0 {
		return nil
	}
	return &v
}

// sampleFlowEvents are the sample's detections: one under way on the Gamma, a confirmed one on the Beta a week
// earlier, and one on the Omicron rejected as traffic.
func sampleFlowEvents(a time.Time) []FlowEvent {
	m, h, d := time.Minute, time.Hour, 24*time.Hour
	on := a.Add(-34 * m)
	return []FlowEvent{
		{ID: "fe-gamma-now", RiverID: "gamma", DetectedAt: on.Add(2 * m), Status: "pending", Stations: []Sighting{
			{"fd-g1", on, on.Add(7 * m), 2400, 1800},
			{"fd-g2", on.Add(1000 * time.Second), on.Add(1000*time.Second + 6*m), 1900, 960},
			{"fd-g3", on.Add(1800 * time.Second), a.Add(-m), 1450, 180},
		}},
		{ID: "fe-beta-week", RiverID: "beta", DetectedAt: a.Add(-7*d - 88*m), Status: "confirmed", Stations: []Sighting{
			{"fd-b1", a.Add(-7*d - 90*m), a.Add(-7*d - 80*m), 1300, 2700},
			{"fd-b2", a.Add(-7*d - 90*m + 745*time.Second), a.Add(-7*d - 66*m), 1000, 2400},
		}, Review: &Review{By: sampleReviewer, At: a.Add(-7*d - 70*m), Note: "Confirmed by the Charlie post: muddy flow over check dam B-2."}, LaharID: ptr("lh-beta-week")},
		{ID: "fe-omicron-noise", RiverID: "omicron", DetectedAt: a.Add(-2*d - 5*h), Status: "rejected", Stations: []Sighting{
			{"fd-o1", a.Add(-2*d - 5*h - 2*m), a.Add(-2*d - 5*h), 950, 300},
		}, Review: &Review{By: sampleReviewer, At: a.Add(-2*d - 4*h - 40*m), Note: "Sand-truck traffic at the crossing next to the sensor; no rain in the catchment."}},
	}
}

func sampleLahars(a time.Time) []Lahar {
	m, h, d := time.Minute, time.Hour, 24*time.Hour
	at := func(x time.Duration) time.Time { return a.Add(x) }
	pt := func(x time.Duration) *time.Time { return ptr(a.Add(x)) }
	f := func(v float64) *float64 { return &v }
	l := func(x Lahar) Lahar {
		x.CreatedBy = sampleReviewer
		x.CreatedAt = x.StartedAt
		if x.EndedAt != nil {
			x.CreatedAt = *x.EndedAt
		}
		x.UpdatedAt = x.CreatedAt
		if x.Warnings == nil {
			x.Warnings = []LaharWarning{}
		}
		return x
	}
	w := func(x time.Duration, summary string) []LaharWarning {
		return []LaharWarning{{At: at(x), Summary: summary}}
	}
	return []Lahar{
		l(Lahar{ID: "lh-beta-week", RiverID: "beta", StartedAt: at(-7*d - 90*m), EndedAt: pt(-7*d + 40*m), FlowEventID: ptr("fe-beta-week"),
			Rain: LaharRain{f(68), f(44), f(52)}, DetectedAt: pt(-7*d - 88*m), FurthestKm: f(12), VolumeM3: f(45_000),
			Warnings: w(-7*d-82*m, "WhatsApp and SMS to the Beta village heads and responders"),
			Impact:   Impact{"minor", []string{"sand_mining"}, "Sand-mining trucks withdrew in time; one excavator was stranded at check dam B-2."}}),
		l(Lahar{ID: "lh-gamma-nov", RiverID: "gamma", StartedAt: at(-26*d - 3*h), EndedAt: pt(-26 * d),
			Rain: LaharRain{f(112), f(61), f(85)}, DetectedAt: pt(-26*d - 3*h + 3*m), FurthestKm: f(17), VolumeM3: f(120_000),
			Warnings: w(-26*d-3*h+9*m, "Road closure notice to the Gamma villages"),
			Impact:   Impact{"moderate", []string{"road", "bridge"}, "The road at Village 7 bridge was closed for two days; the bridge approach was scoured."}}),
		l(Lahar{ID: "lh-pi-oct", RiverID: "pi", StartedAt: at(-60*d - 2*h), EndedAt: pt(-60 * d),
			Rain: LaharRain{f(54), f(35), f(30)}, DetectedAt: pt(-60*d - 2*h + 5*m), FurthestKm: f(9), VolumeM3: f(15_000),
			Impact: Impact{"minor", []string{"farmland"}, "Rice fields next to sand pit P-4 covered with mud."}}),
		l(Lahar{ID: "lh-gamma-last", RiverID: "gamma", StartedAt: at(-380*d - 4*h), EndedAt: pt(-380*d - h),
			Rain: LaharRain{f(140), f(72), f(96)}, DetectedAt: pt(-380*d - 4*h + 4*m), FurthestKm: f(21), VolumeM3: f(310_000),
			Warnings: w(-380*d-4*h+8*m, "Evacuation order for Village 6 and Village 3"),
			Impact:   Impact{"severe", []string{"bridge", "houses", "road"}, "Village 7 bridge deck lost; four houses on the river bank damaged. Evacuated in time."}}),
		l(Lahar{ID: "lh-beta-old", RiverID: "beta", StartedAt: at(-420*d - 2*h), EndedAt: pt(-420 * d),
			Rain: LaharRain{f(96), f(58), f(70)}, FurthestKm: f(14), VolumeM3: f(80_000),
			Impact: Impact{"severe", []string{"houses", "casualties"}, "Two houses at the river bank buried; one person injured. The upper detector was offline."},
			Notes:  "Led to the second detector at 9 km."}),
		l(Lahar{ID: "lh-kappa-old", RiverID: "kappa", StartedAt: at(-760*d - 2*h), EndedAt: pt(-760*d - h),
			Rain: LaharRain{f(75), f(40), f(41)}, DetectedAt: pt(-760*d - 2*h + 6*m), FurthestKm: f(12), VolumeM3: f(30_000),
			Warnings: w(-760*d-2*h+15*m, "Warning to Village 2"),
			Impact:   Impact{"moderate", []string{"bridge", "check_dam"}, "Kappa bridge closed for a day; a check dam spillway damaged."}}),
	}
}

// Seed writes the sample when the service has no rivers yet, and its simulated readings up to now. It keeps what
// exists: once anything is configured it adds nothing.
func (s *Service) Seed(ctx context.Context) (int, error) {
	a := s.now().Truncate(time.Minute)
	n := 0
	err := s.Store.Write(ctx, func(t tx) error {
		if len(allRivers(t, "")) > 0 {
			return nil
		}
		summit := SampleVolcano.At
		created := a.Add(-120 * 24 * time.Hour)
		lines := map[string][]Coord{}
		for i, d := range sampleRivers {
			r := River{ID: d.id, VolcanoID: SampleVolcano.ID, DisplayName: d.name, Sector: compass8(d.bearing),
				Catchment: sectorPolygon(summit, d.bearing, d.half, 10), Channel: channelLine(summit, d.bearing, d.bendTo, 26),
				Deposit: Deposit{Source: d.source}, Thresholds: DefaultThresholds(), Warning: WarningSetup{TemplateID: optStr(d.template), GroupIDs: d.groups, Area: d.area},
				CreatedAt: created.Add(time.Duration(i) * time.Minute), UpdatedAt: created}
			if d.volume > 0 {
				r.Deposit.VolumeM3 = ptr(d.volume)
				r.Deposit.AsOf = ptr(a.Add(-time.Duration(d.asOfDays) * 24 * time.Hour))
				r.Deposit.Note = map[string]string{"survey": "Drone survey of the upper channel.", "assessment": "From the latest hazard assessment.", "estimate": "Rough estimate from the last field visit."}[d.source]
			}
			r.Name = nameOf("lahar_river", r.ID)
			lines[r.ID] = r.Channel
			t.put(kRivers, r.ID, &r)
			n++
		}
		for _, d := range samplePoints {
			p := along(lines[d.river], d.km)
			pt := Point{ID: d.id, RiverID: d.river, DisplayName: d.name, Kind: d.kind, DistanceKm: d.km, Lon: p[0], Lat: p[1], Population: optNum(d.population)}
			pt.Name = nameOf("lahar_point", pt.ID)
			t.put(kPoints, pt.ID, &pt)
			n++
		}
		for _, d := range sampleGauges(summit) {
			g := Gauge{ID: d.id, DisplayName: d.name, SiteID: optStr(d.site), InstrumentID: optStr(d.instrument), Lon: round6(d.at[0]), Lat: round6(d.at[1]),
				ElevationM: ptr(d.elev), RiverIDs: d.rivers, Active: true}
			g.Name = nameOf("rain_gauge", g.ID)
			t.put(kGauges, g.ID, &g)
			n++
		}
		for _, d := range sampleDetectors {
			p := along(lines[d.river], d.km)
			x := Detector{ID: d.id, DisplayName: d.name, RiverID: d.river, Kind: d.kind, SiteID: optStr(d.site), Station: optStr(d.station), Channel: optStr(d.channel),
				DistanceKm: d.km, Lon: p[0], Lat: p[1], CCTVURL: optStr(d.cctv), Active: true}
			x.Name = nameOf("flow_detector", x.ID)
			t.put(kDetectors, x.ID, &x)
			n++
		}
		for _, e := range sampleFlowEvents(a) {
			e.Name = nameOf("flow_event", e.ID)
			e.Arrivals = []Arrival{}
			t.put(kFlowEvents, e.ID, &e)
			n++
		}
		for _, l := range sampleLahars(a) {
			l.Name = nameOf("lahar_event", l.ID)
			t.put(kLahars, l.ID, &l)
			n++
		}
		t.put(kSettings, "settings", &Settings{SampleSeededAt: &a})
		return nil
	})
	if err != nil {
		return 0, err
	}
	return n, s.simulateOnce(ctx)
}
