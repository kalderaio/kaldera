package gas

import (
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

func getCampaign(t tx, id string) Campaign {
	var x Campaign
	if !t.Get(kCampaigns, id, &x) {
		api.NotFound("campaign", id)
	}
	return x
}

func getSample(t tx, id string) Sample {
	var x Sample
	if !t.Get(kSamples, id, &x) {
		api.NotFound("sample", id)
	}
	return x
}

func samplesOf(t tx, campaign, fumarole string) []Sample {
	out := []Sample{}
	t.List(kSamples, docstore.Match("campaign_id", campaign, "fumarole_id", fumarole), &out)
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

func dateField(b api.Object, key string, required bool) *string {
	v := b.Text(key, 10, required)
	if v == nil || *v == "" {
		return nil
	}
	if _, err := time.Parse("2006-01-02", *v); err != nil {
		api.BadField(key, "%s must be a date (YYYY-MM-DD)", key)
	}
	return v
}

func (s *Service) sampleRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/campaigns", pRead, func(c *call) {
		out := []CampaignView{}
		c.read(func(t tx) {
			var list []Campaign
			t.List(kCampaigns, docstore.Match("volcano_id", c.Query("volcano")), &list)
			for _, x := range list {
				out = append(out, CampaignView{x, statsOf(samplesOf(t, x.ID, ""))})
			}
		})
		c.Reply(200, map[string]any{"campaigns": out})
	})
	s.handle(mux, "GET /v1/campaigns/{id}", pRead, func(c *call) {
		var x Campaign
		var samples []Sample
		c.read(func(t tx) {
			x = getCampaign(t, c.Path("id"))
			samples = samplesOf(t, x.ID, "")
		})
		c.Reply(200, map[string]any{"campaign": CampaignView{x, statsOf(samples)}, "samples": samples})
	})
	s.handle(mux, "POST /v1/campaigns", pSamples, func(c *call) {
		b := c.Object(false)
		x := c.campaignInput(b, nil)
		c.write(func(t tx) { t.Put(kCampaigns, x.ID, &x) })
		c.Audit("campaign created", x.Name)
		c.Reply(201, CampaignView{x, statsOf(nil)})
	})
	s.handle(mux, "PATCH /v1/campaigns/{id}", pSamples, func(c *call) {
		b := c.Object(false)
		var out CampaignView
		c.write(func(t tx) {
			cur := getCampaign(t, c.Path("id"))
			x := c.campaignInput(b, &cur)
			t.Put(kCampaigns, x.ID, &x)
			out = CampaignView{x, statsOf(samplesOf(t, x.ID, ""))}
		})
		c.Audit("campaign updated", out.Name)
		c.Reply(200, out)
	})
	s.handle(mux, "DELETE /v1/campaigns/{id}", pSamples, func(c *call) {
		var x Campaign
		c.write(func(t tx) {
			x = getCampaign(t, c.Path("id"))
			if len(samplesOf(t, x.ID, "")) > 0 {
				api.Refuse(apierr.GasHasSamples, "the campaign has samples; delete them first")
			}
			t.Del(kCampaigns, x.ID)
		})
		c.Audit("campaign deleted", x.Name)
		c.Reply(204, nil)
	})

	s.handle(mux, "GET /v1/samples", pRead, func(c *call) {
		st := c.Query("status")
		if st != "" && !slices.Contains(sampleStates, st) {
			api.BadField("status", "status must be one of %s", strings.Join(sampleStates, ", "))
		}
		var out []Sample
		c.read(func(t tx) {
			out = samplesOf(t, c.Query("campaign"), c.Query("fumarole"))
			if v := c.Query("volcano"); v != "" {
				camps := map[string]bool{}
				var list []Campaign
				t.List(kCampaigns, docstore.Match("volcano_id", v), &list)
				for _, x := range list {
					camps[x.ID] = true
				}
				out = slices.DeleteFunc(out, func(x Sample) bool { return !camps[x.CampaignID] })
			}
		})
		if st != "" {
			out = slices.DeleteFunc(out, func(x Sample) bool { return x.Status != st })
		}
		c.Reply(200, map[string]any{"samples": out})
	})
	s.handle(mux, "GET /v1/samples/{id}", pRead, func(c *call) {
		var x Sample
		c.read(func(t tx) { x = getSample(t, c.Path("id")) })
		c.Reply(200, x)
	})
	s.handle(mux, "POST /v1/samples", pSamples, func(c *call) {
		b := c.Object(false)
		var x Sample
		c.write(func(t tx) {
			x = c.sampleInput(t, b, nil)
			t.Put(kSamples, x.ID, &x)
		})
		c.Audit("sample recorded", x.Name, "code", x.Code)
		c.Reply(201, x)
	})
	s.handle(mux, "PATCH /v1/samples/{id}", pSamples, func(c *call) {
		b := c.Object(false)
		var x Sample
		c.write(func(t tx) {
			cur := getSample(t, c.Path("id"))
			x = c.sampleInput(t, b, &cur)
			t.Put(kSamples, x.ID, &x)
		})
		c.Audit("sample updated", x.Name)
		c.Reply(200, x)
	})
	s.handle(mux, "DELETE /v1/samples/{id}", pSamples, func(c *call) {
		var x Sample
		c.write(func(t tx) {
			x = getSample(t, c.Path("id"))
			if x.Status == "analysed" {
				api.Refuse(apierr.GasSampleOnRecord, "an analysed sample stays on record")
			}
			t.Del(kSamples, x.ID)
		})
		c.Audit("sample deleted", x.Name, "code", x.Code)
		c.Reply(204, nil)
	})
	s.handle(mux, "POST /v1/samples/{id}/custody", pSamples, func(c *call) {
		b := c.Object(false)
		action := *b.OneOf("action", custodyAction, true)
		holder := deref(b.Text("holder", 120, false))
		note := deref(b.Text("note", 500, false))
		at := c.Now
		if v := c.PastTime(b, "at", false); v != nil {
			at = *v
		}
		var x Sample
		c.write(func(t tx) {
			x = getSample(t, c.Path("id"))
			if at.Before(x.CollectedAt) {
				api.BadField("at", "at must not be before the sample was collected")
			}
			if action != "note" {
				next, ok := custodyNext[x.Status][action]
				if !ok {
					api.Refuse(apierr.GasSampleWrongState, "a sample that is %s cannot be %s", strings.ReplaceAll(x.Status, "_", " "), action)
				}
				if (action == "shipped" || action == "received") && holder == "" {
					api.Missing("holder", "holder is required: who has the sample now")
				}
				if action == "discarded" && note == "" {
					api.Missing("note", "note is required: why the sample was discarded")
				}
				x.Status = next
				if holder != "" {
					x.Holder = holder
				}
			} else if note == "" {
				api.Required("note")
			}
			x.Custody = append(x.Custody, Custody{At: at, Action: action, Holder: holder, Note: note, By: c.Actor})
			x.UpdatedAt = c.Now
			t.Put(kSamples, x.ID, &x)
		})
		c.Audit("sample custody", x.Name, "action", action, "holder", holder)
		c.Reply(200, x)
	})
	s.handle(mux, "PUT /v1/samples/{id}/results", pSamples, func(c *call) {
		b := c.Object(false)
		res := c.resultsInput(b)
		var x Sample
		c.write(func(t tx) {
			x = getSample(t, c.Path("id"))
			x = applyResults(x, res, c.Actor, c.Now, deref(b.Text("correction", 500, false)))
			t.Put(kSamples, x.ID, &x)
		})
		c.Audit("sample results entered", x.Name, "lab", res.Lab, "total", res.Total)
		c.Reply(200, x)
	})
}

// applyResults enters a lab's analysis: only for a sample at the lab, or one analysed already with a reason for the
// correction.
func applyResults(x Sample, res Results, by string, now time.Time, correction string) Sample {
	switch x.Status {
	case "at_lab":
	case "analysed":
		if correction == "" {
			api.Refuse(apierr.GasResultsExist, "the sample has results; give a correction to replace them")
		}
	default:
		api.Refuse(apierr.GasSampleWrongState, "results can be entered once the lab has received the sample (it is %s)", strings.ReplaceAll(x.Status, "_", " "))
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

func (c *call) resultsInput(b api.Object) Results {
	r := Results{Lab: *b.Text("lab", 120, true), AnalysedOn: *dateField(b, "analysed_on", true), Analyst: deref(b.Text("analyst", 120, false)), Notes: deref(b.Text("notes", 2000, false))}
	m := b.Sub("mol_pct")
	r.MolPct = map[string]float64{}
	for k := range m {
		if !slices.Contains(species, k) {
			api.BadField("mol_pct", "mol_pct: unknown species %s (one of %s)", k, strings.Join(species, ", "))
		}
		if v := m.Number(k, 0, 100, false); v != nil {
			r.MolPct[k] = *v
			r.Total += *v
		}
	}
	if len(r.MolPct) < 2 {
		api.BadField("mol_pct", "mol_pct needs at least two species")
	}
	r.Total = round(r.Total, 3)
	if r.Total < 90 || r.Total > 110 {
		api.BadField("mol_pct", "the species add up to %s mol%%; a full analysis is 90 to 110 mol%%", fnum(r.Total))
	}
	return r
}

func (c *call) campaignInput(b api.Object, cur *Campaign) Campaign {
	isNew := cur == nil
	x := Campaign{Team: []string{}, Origin: "manual"}
	if cur != nil {
		x = *cur
	} else {
		x.ID, x.CreatedBy, x.CreatedAt = api.NewID("cp"), c.Actor, c.Now
	}
	x.VolcanoID = volcanoField(b, isNew, x.VolcanoID)
	if v := b.Text("title", 160, isNew); v != nil {
		x.Title = *v
	}
	if v := dateField(b, "started_on", isNew); v != nil {
		x.StartedOn = *v
	}
	if b.Has("ended_on") {
		x.EndedOn = dateField(b, "ended_on", false)
	}
	if x.EndedOn != nil && *x.EndedOn < x.StartedOn {
		api.BadField("ended_on", "ended_on must not be before started_on")
	}
	if b.Has("team") {
		x.Team = b.IDs("team", 30)
		for _, m := range x.Team {
			if strings.TrimSpace(m) == "" || len(m) > 120 {
				api.BadField("team", "team must be names of at most 120 characters")
			}
		}
	}
	if v := b.Text("notes", 4000, false); v != nil {
		x.Notes = *v
	}
	x.Name = nameOf("gas_campaign", x.ID)
	x.UpdatedAt = c.Now
	return x
}

func (c *call) sampleInput(t tx, b api.Object, cur *Sample) Sample {
	isNew := cur == nil
	x := Sample{Status: "collected", Custody: []Custody{}, Ratios: map[string]float64{}, Origin: "manual"}
	if cur != nil {
		x = *cur
	} else {
		x.ID = api.NewID("gs")
		x.CampaignID = getCampaign(t, *b.Text("campaign_id", 63, true)).ID
	}
	if v := b.Text("fumarole_id", 63, isNew); v != nil {
		f := getFumarole(t, *v)
		camp := getCampaign(t, x.CampaignID)
		if f.VolcanoID != camp.VolcanoID {
			api.BadField("fumarole_id", "the fumarole is on another volcano than the campaign")
		}
		x.FumaroleID = f.ID
	}
	if v := b.Text("code", 40, isNew); v != nil {
		var all []Sample
		t.List(kSamples, docstore.Query{}, &all)
		for _, o := range all {
			if strings.EqualFold(o.Code, *v) && o.ID != x.ID {
				api.Refuse(apierr.AlreadyExists, "another sample has the code %s", *v)
			}
		}
		x.Code = *v
	}
	if v := c.PastTime(b, "collected_at", isNew); v != nil {
		x.CollectedAt = *v
	}
	if v := b.Text("collected_by", 120, isNew); v != nil {
		x.CollectedBy = *v
	}
	x.TemperatureC = b.OptNumber("temperature_c", -20, 1500, x.TemperatureC)
	if v := b.OneOf("method", sampleMethods, isNew); v != nil {
		x.Method = *v
	}
	if v := b.Text("notes", 2000, false); v != nil {
		x.Notes = *v
	}
	if isNew {
		x.Holder = x.CollectedBy
		x.Custody = append(x.Custody, Custody{At: x.CollectedAt, Action: "collected", Holder: x.CollectedBy, By: c.Actor})
	}
	x.Name = nameOf("gas_sample", x.ID)
	x.UpdatedAt = c.Now
	return x
}
