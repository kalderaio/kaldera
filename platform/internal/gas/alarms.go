package gas

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"slices"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

func volcanoesOf(t tx) []string {
	var out []string
	for _, in := range allInstruments(t, "") {
		if !slices.Contains(out, in.VolcanoID) {
			out = append(out, in.VolcanoID)
		}
	}
	slices.Sort(out)
	return out
}

func usable(q string) bool { return q == "good" || q == "fair" }

// conditions are a volcano's gas conditions above their thresholds now, without their onset.
func conditions(t tx, volcano string, now time.Time) []Alarm {
	th := thresholdsOf(t, volcano)
	var out []Alarm
	add := func(kind, level, unit, detail string, value, threshold float64, base *float64) {
		id := volcano + "." + kind
		out = append(out, Alarm{Name: nameOf("gas_alarm", id), ID: id, VolcanoID: volcano, Kind: kind, Level: level, Value: round(value, 2),
			Threshold: threshold, Baseline: base, Unit: unit, Detail: detail})
	}

	var scans []Scan
	t.List(kScans, docstore.Match("volcano_id", volcano).Between(now.Add(-time.Duration(th.FluxWindowH)*time.Hour), now.Add(time.Minute)), &scans)
	var flux []float64
	for _, s := range scans {
		if usable(s.Quality) {
			flux = append(flux, s.FluxTD)
		}
	}
	if len(flux) >= th.MinGoodScans {
		m := median(flux)
		detail := fmt.Sprintf("median SO2 flux %.0f t/d over %d h (%d scans)", m, th.FluxWindowH, len(flux))
		switch {
		case m >= th.FluxWarningTD:
			add("so2_flux", "warning", "t/d", detail, m, th.FluxWarningTD, nil)
		case m >= th.FluxWatchTD:
			add("so2_flux", "watch", "t/d", detail, m, th.FluxWatchTD, nil)
		}
	}

	split := now.Add(-time.Duration(th.RatioWindowH) * time.Hour)
	var rs []Reading
	t.List(kReadings, docstore.Match("volcano_id", volcano).Between(split.Add(-time.Duration(th.BaselineDays)*24*time.Hour), now.Add(time.Minute)), &rs)
	ratio := func(kind, label string, get func(Reading) *float64, jump float64, warn *float64) {
		var recent, base []float64
		for _, r := range rs {
			v := get(r)
			if v == nil || !usable(r.Quality) {
				continue
			}
			if r.At.Before(split) {
				base = append(base, *v)
			} else {
				recent = append(recent, *v)
			}
		}
		if len(recent) < 3 {
			return
		}
		m := median(recent)
		if warn != nil && m >= *warn {
			add(kind, "warning", "", fmt.Sprintf("median %s %.2f over %d h (%d readings)", label, m, th.RatioWindowH, len(recent)), m, *warn, nil)
			return
		}
		if len(base) < 3 || jump <= 0 {
			return
		}
		b := median(base)
		if b > 0 && m/b >= jump {
			add(kind, "watch", "", fmt.Sprintf("median %s %.2f over %d h is %.1f× the %d-day baseline of %.2f", label, m, th.RatioWindowH, m/b, th.BaselineDays, b),
				m, round(b*jump, 2), ptr(round(b, 2)))
		}
	}
	ratio("co2_so2", "CO2/SO2", func(r Reading) *float64 { return r.CO2SO2 }, th.CO2SO2Jump, th.CO2SO2Warning)
	if th.H2SSO2Jump != nil {
		ratio("h2s_so2", "H2S/SO2", func(r Reading) *float64 { return r.H2SSO2 }, *th.H2SSO2Jump, nil)
	}
	return out
}

func activeRecords(t tx, volcano string) map[string]AlarmRecord {
	var list []AlarmRecord
	t.List(kAlarms, docstore.Match("volcano_id", volcano).Top(200), &list)
	out := map[string]AlarmRecord{}
	for _, r := range list {
		if r.EndedAt == nil {
			out[r.Key] = r
		}
	}
	return out
}

// currentAlarms gives each condition the onset its record keeps (now when the evaluation has not seen it yet).
func currentAlarms(t tx, volcano string, now time.Time) []Alarm {
	out := []Alarm{}
	vs := []string{volcano}
	if volcano == "" {
		vs = volcanoesOf(t)
	}
	for _, v := range vs {
		recs := activeRecords(t, v)
		for _, a := range conditions(t, v, now) {
			a.Since = now
			if r, ok := recs[a.ID]; ok {
				a.Since = r.Since
			}
			out = append(out, a)
		}
	}
	return out
}

// Evaluate records the onset and end of every volcano's gas conditions.
func (s *Service) Evaluate(ctx context.Context) error {
	now := s.now()
	return s.Store.Write(ctx, func(t tx) error {
		for _, v := range volcanoesOf(t) {
			recs := activeRecords(t, v)
			seen := map[string]bool{}
			for _, a := range conditions(t, v, now) {
				seen[a.ID] = true
				r, ok := recs[a.ID]
				if !ok {
					r = AlarmRecord{ID: api.NewID("ga"), Key: a.ID, VolcanoID: v, Kind: a.Kind, Since: now}
					slog.Info("gas: condition began", "volcano", v, "kind", a.Kind, "level", a.Level, "value", a.Value)
				}
				if r.Level != "warning" {
					r.Level = a.Level
				}
				r.Peak = max(r.Peak, a.Value)
				t.Put(kAlarms, r.ID, &r)
			}
			for key, r := range recs {
				if !seen[key] {
					r.EndedAt = ptr(now)
					t.Put(kAlarms, r.ID, &r)
					slog.Info("gas: condition ended", "volcano", v, "kind", r.Kind)
				}
			}
		}
		return nil
	})
}

// RunJobs evaluates the conditions every interval until ctx ends.
func (s *Service) RunJobs(ctx context.Context, every time.Duration) {
	tk := time.NewTicker(every)
	defer tk.Stop()
	for {
		if err := s.Evaluate(ctx); err != nil && ctx.Err() == nil {
			slog.Error("gas: evaluating alarms", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tk.C:
		}
	}
}

type InstrumentState struct {
	InstrumentID string     `json:"instrument_id"`
	Kind         string     `json:"kind"`
	State        string     `json:"state"`
	LastAt       *time.Time `json:"last_at"`
	Scan         *Scan      `json:"scan,omitempty"`
	Reading      *Reading   `json:"reading,omitempty"`
}

type Plume struct {
	At           time.Time `json:"at"`
	DirectionDeg float64   `json:"direction_deg"`
	SpeedMS      float64   `json:"speed_ms"`
	HeightM      float64   `json:"height_m"`
	FluxTD       float64   `json:"flux_t_d"`
	FluxErrTD    float64   `json:"flux_err_t_d"`
	ScanID       string    `json:"scan_id"`
}

type Overview struct {
	VolcanoID   string            `json:"volcano_id"`
	At          time.Time         `json:"at"`
	Plume       *Plume            `json:"plume"`
	Instruments []InstrumentState `json:"instruments"`
	Today       DailyFlux         `json:"today"`
	Yesterday   DailyFlux         `json:"yesterday"`
	Alarms      []Alarm           `json:"alarms"`
	Thresholds  Thresholds        `json:"thresholds"`
	Pending     int               `json:"samples_pending"`
}

// staleAfter: an instrument silent this long is stale, three times as long offline.
const staleAfter = time.Hour

// daylight: local solar time between 06:00 and 18:00, when a DOAS can measure.
func daylight(lon float64, now time.Time) bool {
	h := math.Mod(float64(now.UTC().Hour())+float64(now.UTC().Minute())/60+lon/15+48, 24)
	return h >= 6 && h < 18
}

func overview(t tx, volcano string, now time.Time) Overview {
	o := Overview{VolcanoID: volcano, At: now, Instruments: []InstrumentState{}, Alarms: currentAlarms(t, volcano, now), Thresholds: thresholdsOf(t, volcano)}
	days := dailyFlux(t, volcano, dayStart(now).Add(-24*time.Hour), 2)
	o.Yesterday, o.Today = days[0], days[1]
	stateOf := func(at *time.Time) string {
		switch {
		case at == nil || now.Sub(*at) > 3*staleAfter:
			return "offline"
		case now.Sub(*at) > staleAfter:
			return "stale"
		}
		return "ok"
	}
	for _, in := range allInstruments(t, volcano) {
		st := InstrumentState{InstrumentID: in.ID, Kind: in.Kind}
		switch in.Kind {
		case "scanning_doas":
			var list []Scan
			t.List(kScans, docstore.Match("instrument_id", in.ID).Between(now.Add(-7*24*time.Hour), now.Add(time.Minute)).Top(1), &list)
			if len(list) > 0 {
				st.Scan, st.LastAt = &list[0], &list[0].StartedAt
			}
		case "multigas":
			var list []Reading
			t.List(kReadings, docstore.Match("instrument_id", in.ID).Between(now.Add(-7*24*time.Hour), now.Add(time.Minute)).Top(1), &list)
			if len(list) > 0 {
				st.Reading, st.LastAt = &list[0], &list[0].At
			}
		}
		st.State = stateOf(st.LastAt)
		if in.Kind == "scanning_doas" && st.State != "ok" && st.LastAt != nil && now.Sub(*st.LastAt) < 18*time.Hour && !daylight(in.Lon, now) {
			st.State = "night"
		}
		if !in.Active {
			st.State = "inactive"
		}
		if in.Kind == "mobile_doas" {
			st.State = "field"
		}
		o.Instruments = append(o.Instruments, st)
	}
	var scans []Scan
	t.List(kScans, docstore.Match("volcano_id", volcano).Between(now.Add(-18*time.Hour), now.Add(time.Minute)).Top(50), &scans)
	for _, s := range scans {
		if s.Quality == "good" {
			o.Plume = &Plume{At: s.StartedAt, DirectionDeg: s.PlumeDirectionDeg, SpeedMS: s.PlumeSpeedMS, HeightM: s.PlumeHeightM, FluxTD: s.FluxTD, FluxErrTD: s.FluxErrTD, ScanID: s.ID}
			break
		}
	}
	var camps []Campaign
	t.List(kCampaigns, docstore.Match("volcano_id", volcano), &camps)
	for _, cp := range camps {
		o.Pending += statsOf(samplesOf(t, cp.ID, "")).Pending
	}
	return o
}

func (s *Service) alarmRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/alarms", pRead, func(c *call) {
		var out []Alarm
		var history []AlarmRecord
		c.read(func(t tx) {
			out = currentAlarms(t, c.Query("volcano"), c.Now)
			history = []AlarmRecord{}
			t.List(kAlarms, docstore.Match("volcano_id", c.Query("volcano")).Top(100), &history)
		})
		c.Reply(200, map[string]any{"alarms": out, "history": history})
	})
	s.handle(mux, "GET /v1/overview", pRead, func(c *call) {
		v := c.Query("volcano")
		if v == "" {
			api.Bad("volcano is required")
		}
		var o Overview
		c.read(func(t tx) { o = overview(t, v, c.Now) })
		c.Reply(200, o)
	})
}
