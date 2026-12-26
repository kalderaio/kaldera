package gas

import (
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

func readingID(instrument string, at time.Time) string {
	return fmt.Sprintf("mg-%s-%d", instrument, at.Unix())
}

// ReadingInput is one MultiGAS window as an instrument or an import gives it.
type ReadingInput struct {
	At                     time.Time
	WindowS                int
	SO2PeakPPM             float64
	CO2SO2, H2SSO2, H2OSO2 *float64
	R2CO2, R2H2S, R2H2O    *float64
	Flags                  []string
	Origin                 string
}

func buildReading(in Instrument, x ReadingInput) Reading {
	r := Reading{ID: readingID(in.ID, x.At), InstrumentID: in.ID, VolcanoID: in.VolcanoID, At: x.At, WindowS: x.WindowS, SO2PeakPPM: x.SO2PeakPPM,
		CO2SO2: x.CO2SO2, H2SSO2: x.H2SSO2, H2OSO2: x.H2OSO2, R2CO2: x.R2CO2, R2H2S: x.R2H2S, R2H2O: x.R2H2O, Flags: x.Flags, Origin: x.Origin}
	if r.Flags == nil {
		r.Flags = []string{}
	}
	r.Name = nameOf("multigas_reading", r.ID)
	readingQuality(&r)
	return r
}

func putReading(t tx, r Reading) Reading {
	var prev Reading
	if t.Get(kReadings, r.ID, &prev) && prev.Review != nil {
		r.Review = prev.Review
		readingQuality(&r)
	}
	t.Put(kReadings, r.ID, &r)
	return r
}

func (c *call) readingInput(o api.Object, origin string) ReadingInput {
	x := ReadingInput{At: *c.PastTime(o, "at", true), Origin: origin}
	x.WindowS = int(deref(o.Number("window_s", 0, 86400, false)))
	x.SO2PeakPPM = *o.Number("so2_peak_ppm", 0, 1e5, true)
	x.CO2SO2, x.H2SSO2, x.H2OSO2 = o.Number("co2_so2", 0, 1e5, false), o.Number("h2s_so2", 0, 1e4, false), o.Number("h2o_so2", 0, 1e6, false)
	if x.CO2SO2 == nil && x.H2SSO2 == nil && x.H2OSO2 == nil {
		api.Bad("a reading needs at least one of co2_so2, h2s_so2, h2o_so2")
	}
	x.R2CO2, x.R2H2S, x.R2H2O = o.Number("r2_co2", 0, 1, false), o.Number("r2_h2s", 0, 1, false), o.Number("r2_h2o", 0, 1, false)
	for _, f := range o.IDs("flags", 10) {
		if !slices.Contains(instrumentFlags, f) {
			api.BadField("flags", "flags: unknown flag %s (one of %v)", f, instrumentFlags)
		}
		x.Flags = append(x.Flags, f)
	}
	return x
}

func (s *Service) multigasRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/multigas", pRead, func(c *call) {
		from, to := c.window(72, 92)
		limit := c.intQuery("limit", 5000, 1, 20000)
		out := []Reading{}
		c.read(func(t tx) {
			t.List(kReadings, docstore.Match("volcano_id", c.Query("volcano"), "instrument_id", c.Query("instrument")).Between(from, to).Top(limit), &out)
		})
		c.Reply(200, map[string]any{"readings": out, "from": from, "to": to})
	})
	s.handle(mux, "POST /v1/multigas", pWrite, func(c *call) {
		b := c.Object(false)
		arr, ok := b["readings"].([]any)
		if !ok || len(arr) == 0 || len(arr) > 1000 {
			api.BadField("readings", "readings must be a list of 1 to 1000 readings")
		}
		out := []Reading{}
		c.write(func(t tx) {
			in := getInstrument(t, *b.Text("instrument_id", 63, true))
			if in.Kind != "multigas" {
				api.BadField("instrument_id", "the instrument is not a MultiGAS station")
			}
			if !in.Active {
				api.Refuse(apierr.GasInstrumentInactive, "the instrument is not active")
			}
			for i, x := range arr {
				out = append(out, putReading(t, buildReading(in, c.readingInput(api.AsObject(x, fmt.Sprintf("readings[%d]", i)), "instrument"))))
			}
		})
		c.Audit("multigas readings recorded", nameOf("gas_instrument", *b.Text("instrument_id", 63, true)), "n", len(out))
		c.Reply(201, map[string]any{"accepted": len(out), "readings": out})
	})
	s.handle(mux, "PUT /v1/multigas/{id}/review", pReview, func(c *call) {
		b := c.Object(false)
		rv := Review{Quality: *b.OneOf("quality", qualities, true), Note: deref(b.Text("note", 500, false)), By: c.Actor, At: c.Now}
		var r Reading
		c.write(func(t tx) {
			if !t.Get(kReadings, c.Path("id"), &r) {
				api.NotFound("reading", c.Path("id"))
			}
			r.Review = &rv
			readingQuality(&r)
			t.Put(kReadings, r.ID, &r)
		})
		c.Audit("multigas reading reviewed", r.Name, "quality", rv.Quality)
		c.Reply(200, r)
	})
}
