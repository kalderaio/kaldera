package gas

import (
	"fmt"
	"net/http"
	"slices"
	"time"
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
	if t.get(kReadings, r.ID, &prev) && prev.Review != nil {
		r.Review = prev.Review
		readingQuality(&r)
	}
	t.put(kReadings, r.ID, &r)
	return r
}

func (c *call) readingInput(o obj, origin string) ReadingInput {
	x := ReadingInput{At: *c.time(o, "at", true), Origin: origin}
	x.WindowS = int(deref(o.number("window_s", 0, 86400, false)))
	x.SO2PeakPPM = *o.number("so2_peak_ppm", 0, 1e5, true)
	x.CO2SO2, x.H2SSO2, x.H2OSO2 = o.number("co2_so2", 0, 1e5, false), o.number("h2s_so2", 0, 1e4, false), o.number("h2o_so2", 0, 1e6, false)
	if x.CO2SO2 == nil && x.H2SSO2 == nil && x.H2OSO2 == nil {
		bad("a reading needs at least one of co2_so2, h2s_so2, h2o_so2")
	}
	x.R2CO2, x.R2H2S, x.R2H2O = o.number("r2_co2", 0, 1, false), o.number("r2_h2s", 0, 1, false), o.number("r2_h2o", 0, 1, false)
	for _, f := range o.strings("flags", 10) {
		if !slices.Contains(instrumentFlags, f) {
			bad("flags: unknown flag %s (one of %v)", f, instrumentFlags)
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
			t.list(kReadings, eq("volcano_id", c.query("volcano"), "instrument_id", c.query("instrument")).between(from, to).top(limit), &out)
		})
		c.reply(200, map[string]any{"readings": out, "from": from, "to": to})
	})
	s.handle(mux, "POST /v1/multigas", pWrite, func(c *call) {
		b := c.body(false)
		arr, ok := b["readings"].([]any)
		if !ok || len(arr) == 0 || len(arr) > 1000 {
			bad("readings must be a list of 1 to 1000 readings")
		}
		out := []Reading{}
		c.write(func(t tx) {
			in := getInstrument(t, *b.text("instrument_id", 63, true))
			if in.Kind != "multigas" {
				bad("the instrument is not a MultiGAS station")
			}
			if !in.Active {
				conflict("the instrument is not active")
			}
			for _, x := range arr {
				out = append(out, putReading(t, buildReading(in, c.readingInput(asObj(x, "a reading"), "instrument"))))
			}
		})
		c.audit("multigas readings recorded", nameOf("gas_instrument", *b.text("instrument_id", 63, true)), "n", len(out))
		c.reply(201, map[string]any{"accepted": len(out), "readings": out})
	})
	s.handle(mux, "PUT /v1/multigas/{id}/review", pReview, func(c *call) {
		b := c.body(false)
		rv := Review{Quality: *b.oneOf("quality", qualities, true), Note: deref(b.text("note", 500, false)), By: c.actor, At: c.now}
		var r Reading
		c.write(func(t tx) {
			if !t.get(kReadings, c.path("id"), &r) {
				notFound("reading", c.path("id"))
			}
			r.Review = &rv
			readingQuality(&r)
			t.put(kReadings, r.ID, &r)
		})
		c.audit("multigas reading reviewed", r.Name, "quality", rv.Quality)
		c.reply(200, r)
	})
}
