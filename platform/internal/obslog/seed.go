package obslog

import (
	"context"
	"fmt"
	"math"
	"math/rand/v2"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
)

// SeedVolcano is the volcano the sample posts are placed around: the registry's first placed volcano.
type SeedVolcano struct {
	ID         string
	Name       string
	Lat, Lon   float64
	ElevationM float64
}

const (
	sampleObserver = "sample.observer@example.org"
	sampleAnalyst  = "sample.analyst@example.org"
	sampleReviewer = "sample.reviewer@example.org"
)

// Seed writes clearly marked sample posts around the volcano, three days of sample observations from them with the
// past shifts signed, and a signed and a draft daily report. It does nothing when any post exists.
func (s *Service) Seed(ctx context.Context, v SeedVolcano) (int, error) {
	if v.ID == "" {
		return 0, nil
	}
	n := 0
	exists := false
	err := s.Store.Read(ctx, func(t tx) error {
		exists = len(allPosts(t, "")) > 0
		return nil
	})
	if err != nil || exists {
		return 0, err
	}
	now := s.now()
	loc, name := s.volcanoZone(ctx, v.ID)
	if name == v.ID && v.Name != "" {
		name = v.Name
	}
	set := defaultSettings()
	posts := []*Post{
		samplePost(v, "Sample post S (example)", 180, 8.5, now),
		samplePost(v, "Sample post W (example)", 270, 9.5, now),
		samplePost(v, "Sample post N (example)", 0, 7, now),
	}
	rng := rand.New(rand.NewPCG(7, 11))
	err = s.Store.Write(ctx, func(t tx) error {
		for _, p := range posts {
			t.Put(kPosts, p.ID, p)
			n++
		}
		shifts := map[string]*Shift{}
		start := now.Add(-72 * time.Hour).Truncate(time.Hour)
		for at := start; at.Before(now.Add(-20 * time.Minute)); at = at.Add(90 * time.Minute) {
			for _, p := range posts {
				if rng.IntN(3) == 0 {
					continue
				}
				e := sampleEntry(rng, p, at.Add(time.Duration(rng.IntN(40))*time.Minute), loc)
				if e.ObservedAt.After(now) {
					continue
				}
				sh := shiftAt(p, e.ObservedAt, loc, set)
				if cur, ok := shifts[sh.ID]; ok {
					sh = cur
				} else {
					sh.OpenedAt, sh.Observers = e.ObservedAt, []string{sampleObserver}
					shifts[sh.ID] = sh
				}
				sh.EntryCount++
				e.ShiftID = sh.ID
				e.Signed = !sh.End.After(now)
				t.Put(kEntries, e.ID, e)
				n++
			}
		}
		for _, sh := range shifts {
			if !sh.End.After(now) {
				at := sh.End.Add(5 * time.Minute)
				sh.Status, sh.SignedBy, sh.SignedAt, sh.SignComment = "signed", sampleObserver, &at, "Sample shift handover."
			}
			t.Put(kShifts, sh.ID, sh)
		}
		return nil
	})
	if err != nil {
		return n, err
	}
	today := now.In(loc)
	for i, day := range []time.Time{today.AddDate(0, 0, -1), today} {
		p, _ := reportPeriod("daily", day.Format("2006-01-02"), 0, loc)
		r := &Report{ID: api.NewID("rpt"), Volcano: v.ID, VolcanoName: name, Kind: "daily", PeriodStart: p.start.UTC(), PeriodEnd: p.end.UTC(), Timezone: loc.String(),
			Version: 1, Status: "draft", CreatedBy: sampleAnalyst, CreatedAt: now, UpdatedAt: now}
		r.Data = s.compute(ctx, v.ID, p, loc, func(fn func(t tx)) {
			_ = s.Store.Read(ctx, func(t tx) error { fn(t); return nil })
		})
		if i == 0 {
			r.Narrative = "Sample report. The summit was mostly clear in the morning; a white plume of low to moderate intensity rose up to a few hundred metres and drifted with the wind. Avalanches were seen on the south-west and west flanks."
			r.Recommendations = "Sample text. Keep the activity level unchanged; keep away from the active flanks within the hazard radius."
			sub, signed := now.Add(-2*time.Hour), now.Add(-time.Hour)
			r.Status, r.SubmittedBy, r.SubmittedAt, r.SignedBy, r.SignedAt = "signed", sampleAnalyst, &sub, sampleReviewer, &signed
			r.CreatedAt = now.Add(-3 * time.Hour)
		}
		err := s.Store.Write(ctx, func(t tx) error {
			if len(reportsWhere(t, map[string]string{"period_key": periodKey(r)})) > 0 {
				return nil
			}
			t.Put(kReports, r.ID, r)
			for _, h := range []struct {
				by, action string
				at         time.Time
			}{{sampleAnalyst, "created", r.CreatedAt}, {sampleAnalyst, "submitted", now.Add(-2 * time.Hour)}, {sampleReviewer, "signed", now.Add(-time.Hour)}} {
				if r.Status != "signed" && h.action != "created" {
					continue
				}
				id := api.NewID("h")
				t.Put(kHistory, id, &historyDoc{ID: id, ReportID: r.ID, At: h.at, By: h.by, Action: h.action, Seq: time.Now().UnixNano()})
			}
			n++
			return nil
		})
		if err != nil {
			return n, err
		}
	}
	return n, nil
}

// samplePost stands distanceKm from the summit on the given side and looks back at it.
func samplePost(v SeedVolcano, name string, side, distanceKm float64, now time.Time) *Post {
	rad := side * math.Pi / 180
	lat := v.Lat + distanceKm/111.0*math.Cos(rad)
	lon := v.Lon + distanceKm/(111.0*math.Cos(v.Lat*math.Pi/180))*math.Sin(rad)
	elev := math.Round(v.ElevationM * 0.4)
	lat, lon = math.Round(lat*1e4)/1e4, math.Round(lon*1e4)/1e4
	d := distanceKm
	return &Post{ID: api.NewID("post"), Volcano: v.ID, DisplayName: name, Lat: &lat, Lon: &lon, ElevationM: &elev, ViewAzimuthDeg: math.Mod(side+180, 360),
		DistanceKm: &d, Active: true, Notes: "Sample post for the demo: not a real observation post.", CreatedAt: now, UpdatedAt: now, UpdatedBy: sampleObserver, Sample: true}
}

func sampleEntry(rng *rand.Rand, p *Post, at time.Time, loc *time.Location) *Entry {
	hour := at.In(loc).Hour()
	night := hour < 6 || hour >= 18
	weather := []string{"clear", "clear", "partly_cloudy", "overcast", "fog", "rain"}[rng.IntN(6)]
	summit := "clear"
	switch weather {
	case "overcast", "rain":
		summit = []string{"partly_covered", "covered"}[rng.IntN(2)]
	case "fog":
		summit = "covered"
	case "partly_cloudy":
		summit = []string{"clear", "partly_covered"}[rng.IntN(2)]
	}
	e := &Entry{ID: api.NewID("obs"), PostID: p.ID, Volcano: p.Volcano, ObservedAt: at.UTC(), Weather: weather, Summit: summit, Incandescence: "none",
		Visibility: map[string]string{"clear": "good", "partly_cloudy": "good", "overcast": "moderate", "fog": "nil", "rain": "poor"}[weather],
		Activity:   []Activity{}, Sounds: []string{}, Frames: []Frame{}, CreatedBy: sampleObserver, CreatedAt: at.UTC(), UpdatedBy: sampleObserver, UpdatedAt: at.UTC()}
	if summit != "covered" {
		h := float64(50 * (1 + rng.IntN(8)))
		e.Plume = Plume{Observed: true, Colour: []string{"white", "white", "grey"}[rng.IntN(3)], Intensity: []string{"thin", "moderate", "thick"}[rng.IntN(3)],
			HeightM: &h, Drift: []string{"W", "SW", "NW", "vertical", "E"}[rng.IntN(5)]}
		for k := rng.IntN(3); k > 0; k-- {
			r := float64(500 + 100*rng.IntN(16))
			e.Activity = append(e.Activity, Activity{Kind: []string{"avalanche", "avalanche", "rockfall"}[rng.IntN(3)], Direction: []string{"SW", "W", "SE", "S"}[rng.IntN(4)],
				RunoutM: &r, Count: 1 + rng.IntN(4)})
		}
		if night && rng.IntN(2) == 0 {
			e.Incandescence = []string{"weak", "moderate"}[rng.IntN(2)]
		}
		if rng.IntN(5) == 0 {
			e.Sounds = []string{"rumble"}
		}
	}
	e.Notes = fmt.Sprintf("Sample observation from %s.", p.DisplayName)
	return e
}
