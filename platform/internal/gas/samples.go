package gas

import (
	"net/http"
	"slices"
	"strings"
	"time"
)

func getCampaign(t tx, id string) Campaign {
	var x Campaign
	if !t.get(kCampaigns, id, &x) {
		notFound("campaign", id)
	}
	return x
}

func getSample(t tx, id string) Sample {
	var x Sample
	if !t.get(kSamples, id, &x) {
		notFound("sample", id)
	}
	return x
}

func samplesOf(t tx, campaign, fumarole string) []Sample {
	out := []Sample{}
	t.list(kSamples, eq("campaign_id", campaign, "fumarole_id", fumarole), &out)
	return out
}

type CampaignStats struct {
	Samples  int      `json:"samples"`
	Analysed int      `json:"analysed"`
	Pending  int      `json:"pending"`
	MaxTempC *float64 `json:"max_temperature_c"`
}

type CampaignView struct {
	Campaign
	Stats CampaignStats `json:"stats"`
}

func statsOf(samples []Sample) CampaignStats {
	st := CampaignStats{Samples: len(samples)}
	for _, s := range samples {
		switch s.Status {
		case "analysed":
			st.Analysed++
		case "discarded":
		default:
			st.Pending++
		}
		if s.TemperatureC != nil && (st.MaxTempC == nil || *s.TemperatureC > *st.MaxTempC) {
			st.MaxTempC = ptr(*s.TemperatureC)
		}
	}
	return st
}

func (b obj) date(key string, required bool) *string {
	v := b.text(key, 10, required)
	if v == nil || *v == "" {
		return nil
	}
	if _, err := time.Parse("2006-01-02", *v); err != nil {
		bad("%s must be a date (YYYY-MM-DD)", key)
	}
	return v
}

func (s *Service) sampleRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/campaigns", pRead, func(c *call) {
		out := []CampaignView{}
		c.read(func(t tx) {
			var list []Campaign
			t.list(kCampaigns, eq("volcano_id", c.query("volcano")), &list)
			for _, x := range list {
				out = append(out, CampaignView{x, statsOf(samplesOf(t, x.ID, ""))})
			}
		})
		c.reply(200, map[string]any{"campaigns": out})
	})
	s.handle(mux, "GET /v1/campaigns/{id}", pRead, func(c *call) {
		var x Campaign
		var samples []Sample
		c.read(func(t tx) {
			x = getCampaign(t, c.path("id"))
			samples = samplesOf(t, x.ID, "")
		})
		c.reply(200, map[string]any{"campaign": CampaignView{x, statsOf(samples)}, "samples": samples})
	})
	s.handle(mux, "POST /v1/campaigns", pSamples, func(c *call) {
		b := c.body(false)
		x := c.campaignInput(b, nil)
		c.write(func(t tx) { t.put(kCampaigns, x.ID, &x) })
		c.audit("campaign created", x.Name)
		c.reply(201, CampaignView{x, statsOf(nil)})
	})
	s.handle(mux, "PATCH /v1/campaigns/{id}", pSamples, func(c *call) {
		b := c.body(false)
		var out CampaignView
		c.write(func(t tx) {
			cur := getCampaign(t, c.path("id"))
			x := c.campaignInput(b, &cur)
			t.put(kCampaigns, x.ID, &x)
			out = CampaignView{x, statsOf(samplesOf(t, x.ID, ""))}
		})
		c.audit("campaign updated", out.Name)
		c.reply(200, out)
	})
	s.handle(mux, "DELETE /v1/campaigns/{id}", pSamples, func(c *call) {
		var x Campaign
		c.write(func(t tx) {
			x = getCampaign(t, c.path("id"))
			if len(samplesOf(t, x.ID, "")) > 0 {
				conflict("the campaign has samples; delete them first")
			}
			t.del(kCampaigns, x.ID)
		})
		c.audit("campaign deleted", x.Name)
		c.reply(204, nil)
	})

	s.handle(mux, "GET /v1/samples", pRead, func(c *call) {
		st := c.query("status")
		if st != "" && !slices.Contains(sampleStates, st) {
			bad("status must be one of %s", strings.Join(sampleStates, ", "))
		}
		var out []Sample
		c.read(func(t tx) {
			out = samplesOf(t, c.query("campaign"), c.query("fumarole"))
			if v := c.query("volcano"); v != "" {
				camps := map[string]bool{}
				var list []Campaign
				t.list(kCampaigns, eq("volcano_id", v), &list)
				for _, x := range list {
					camps[x.ID] = true
				}
				out = slices.DeleteFunc(out, func(x Sample) bool { return !camps[x.CampaignID] })
			}
		})
		if st != "" {
			out = slices.DeleteFunc(out, func(x Sample) bool { return x.Status != st })
		}
		c.reply(200, map[string]any{"samples": out})
	})
	s.handle(mux, "GET /v1/samples/{id}", pRead, func(c *call) {
		var x Sample
		c.read(func(t tx) { x = getSample(t, c.path("id")) })
		c.reply(200, x)
	})
	s.handle(mux, "POST /v1/samples", pSamples, func(c *call) {
		b := c.body(false)
		var x Sample
		c.write(func(t tx) {
			x = c.sampleInput(t, b, nil)
			t.put(kSamples, x.ID, &x)
		})
		c.audit("sample recorded", x.Name, "code", x.Code)
		c.reply(201, x)
	})
	s.handle(mux, "PATCH /v1/samples/{id}", pSamples, func(c *call) {
		b := c.body(false)
		var x Sample
		c.write(func(t tx) {
			cur := getSample(t, c.path("id"))
			x = c.sampleInput(t, b, &cur)
			t.put(kSamples, x.ID, &x)
		})
		c.audit("sample updated", x.Name)
		c.reply(200, x)
	})
	s.handle(mux, "DELETE /v1/samples/{id}", pSamples, func(c *call) {
		var x Sample
		c.write(func(t tx) {
			x = getSample(t, c.path("id"))
			if x.Status == "analysed" {
				conflict("an analysed sample stays on record")
			}
			t.del(kSamples, x.ID)
		})
		c.audit("sample deleted", x.Name, "code", x.Code)
		c.reply(204, nil)
	})
	s.handle(mux, "POST /v1/samples/{id}/custody", pSamples, func(c *call) {
		b := c.body(false)
		action := *b.oneOf("action", custodyAction, true)
		holder := deref(b.text("holder", 120, false))
		note := deref(b.text("note", 500, false))
		at := c.now
		if v := c.time(b, "at", false); v != nil {
			at = *v
		}
		var x Sample
		c.write(func(t tx) {
			x = getSample(t, c.path("id"))
			if at.Before(x.CollectedAt) {
				bad("at must not be before the sample was collected")
			}
			if action != "note" {
				next, ok := custodyNext[x.Status][action]
				if !ok {
					conflict("a sample that is %s cannot be %s", strings.ReplaceAll(x.Status, "_", " "), action)
				}
				if (action == "shipped" || action == "received") && holder == "" {
					bad("holder is required: who has the sample now")
				}
				if action == "discarded" && note == "" {
					bad("note is required: why the sample was discarded")
				}
				x.Status = next
				if holder != "" {
					x.Holder = holder
				}
			} else if note == "" {
				bad("note is required")
			}
			x.Custody = append(x.Custody, Custody{At: at, Action: action, Holder: holder, Note: note, By: c.actor})
			x.UpdatedAt = c.now
			t.put(kSamples, x.ID, &x)
		})
		c.audit("sample custody", x.Name, "action", action, "holder", holder)
		c.reply(200, x)
	})
	s.handle(mux, "PUT /v1/samples/{id}/results", pSamples, func(c *call) {
		b := c.body(false)
		res := c.resultsInput(b)
		var x Sample
		c.write(func(t tx) {
			x = getSample(t, c.path("id"))
			x = applyResults(x, res, c.actor, c.now, deref(b.text("correction", 500, false)))
			t.put(kSamples, x.ID, &x)
		})
		c.audit("sample results entered", x.Name, "lab", res.Lab, "total", res.Total)
		c.reply(200, x)
	})
}

// applyResults enters a lab's analysis: only for a sample at the lab, or one analysed already with a reason for the
// correction.
func applyResults(x Sample, res Results, by string, now time.Time, correction string) Sample {
	switch x.Status {
	case "at_lab":
	case "analysed":
		if correction == "" {
			conflict("the sample has results; give a correction to replace them")
		}
	default:
		conflict("results can be entered once the lab has received the sample (it is %s)", strings.ReplaceAll(x.Status, "_", " "))
	}
	res.EnteredBy, res.EnteredAt = by, now
	action, note := "analysed", "results from "+res.Lab
	if x.Status == "analysed" {
		action, note = "note", "results corrected: "+correction
	}
	x.Results = &res
	x.Ratios = sampleRatios(res.MolPct)
	x.Status = "analysed"
	x.Custody = append(x.Custody, Custody{At: now, Action: action, Holder: x.Holder, Note: note, By: by})
	x.UpdatedAt = now
	return x
}

func (c *call) resultsInput(b obj) Results {
	r := Results{Lab: *b.text("lab", 120, true), AnalysedOn: *b.date("analysed_on", true), Analyst: deref(b.text("analyst", 120, false)), Notes: deref(b.text("notes", 2000, false))}
	m := b.sub("mol_pct")
	r.MolPct = map[string]float64{}
	for k := range m {
		if !slices.Contains(species, k) {
			bad("mol_pct: unknown species %s (one of %s)", k, strings.Join(species, ", "))
		}
		if v := m.number(k, 0, 100, false); v != nil {
			r.MolPct[k] = *v
			r.Total += *v
		}
	}
	if len(r.MolPct) < 2 {
		bad("mol_pct needs at least two species")
	}
	r.Total = round(r.Total, 3)
	if r.Total < 90 || r.Total > 110 {
		bad("the species add up to %s mol%%; a full analysis is 90 to 110 mol%%", fnum(r.Total))
	}
	return r
}

func (c *call) campaignInput(b obj, cur *Campaign) Campaign {
	isNew := cur == nil
	x := Campaign{Team: []string{}, Origin: "manual"}
	if cur != nil {
		x = *cur
	} else {
		x.ID, x.CreatedBy, x.CreatedAt = newID("cp"), c.actor, c.now
	}
	x.VolcanoID = b.volcano(isNew, x.VolcanoID)
	if v := b.text("title", 160, isNew); v != nil {
		x.Title = *v
	}
	if v := b.date("started_on", isNew); v != nil {
		x.StartedOn = *v
	}
	if b.has("ended_on") {
		x.EndedOn = b.date("ended_on", false)
	}
	if x.EndedOn != nil && *x.EndedOn < x.StartedOn {
		bad("ended_on must not be before started_on")
	}
	if b.has("team") {
		x.Team = b.strings("team", 30)
		for _, m := range x.Team {
			if strings.TrimSpace(m) == "" || len(m) > 120 {
				bad("team must be names of at most 120 characters")
			}
		}
	}
	if v := b.text("notes", 4000, false); v != nil {
		x.Notes = *v
	}
	x.Name = nameOf("gas_campaign", x.ID)
	x.UpdatedAt = c.now
	return x
}

func (c *call) sampleInput(t tx, b obj, cur *Sample) Sample {
	isNew := cur == nil
	x := Sample{Status: "collected", Custody: []Custody{}, Ratios: map[string]float64{}, Origin: "manual"}
	if cur != nil {
		x = *cur
	} else {
		x.ID = newID("gs")
		x.CampaignID = getCampaign(t, *b.text("campaign_id", 63, true)).ID
	}
	if v := b.text("fumarole_id", 63, isNew); v != nil {
		f := getFumarole(t, *v)
		camp := getCampaign(t, x.CampaignID)
		if f.VolcanoID != camp.VolcanoID {
			bad("the fumarole is on another volcano than the campaign")
		}
		x.FumaroleID = f.ID
	}
	if v := b.text("code", 40, isNew); v != nil {
		var all []Sample
		t.list(kSamples, filter{}, &all)
		for _, o := range all {
			if strings.EqualFold(o.Code, *v) && o.ID != x.ID {
				conflict("another sample has the code %s", *v)
			}
		}
		x.Code = *v
	}
	if v := c.time(b, "collected_at", isNew); v != nil {
		x.CollectedAt = *v
	}
	if v := b.text("collected_by", 120, isNew); v != nil {
		x.CollectedBy = *v
	}
	x.TemperatureC = b.optNumber("temperature_c", -20, 1500, x.TemperatureC)
	if v := b.oneOf("method", sampleMethods, isNew); v != nil {
		x.Method = *v
	}
	if v := b.text("notes", 2000, false); v != nil {
		x.Notes = *v
	}
	if isNew {
		x.Holder = x.CollectedBy
		x.Custody = append(x.Custody, Custody{At: x.CollectedAt, Action: "collected", Holder: x.CollectedBy, By: c.actor})
	}
	x.Name = nameOf("gas_sample", x.ID)
	x.UpdatedAt = c.now
	return x
}
