package obslog

import (
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/audittrail"
)

var reportStatuses = []string{"draft", "submitted", "signed"}

func (s *Service) reportRoutes(mux *http.ServeMux) {
	const (
		read    = "obslog.reports.read"
		write   = "obslog.reports.write"
		sign    = "obslog.reports.sign"
		publish = "obslog.reports.publish"
	)
	s.handle(mux, "GET /v1/reports", read, listReports)
	s.handle(mux, "POST /v1/reports", write, s.createReport)
	s.handle(mux, "GET /v1/reports/{id}", read, func(c *call) {
		c.read(func(t tx) { c.Reply(200, reportView(t, mustReport(t, c.Path("id")), true)) })
	})
	s.handle(mux, "PUT /v1/reports/{id}", write, func(c *call) {
		b := c.Object(false)
		var r *Report
		c.write(func(t tx) {
			r = mustReport(t, c.Path("id"))
			if r.Status != "draft" {
				api.Refuse(apierr.ObslogNotDraft, "only a draft can be edited: this report is %s", r.Status)
			}
			if v, ok := b["revision"].(float64); ok && int(v) != r.Revision {
				api.Refuse(apierr.EditConflict, "the report changed since you opened it (revision %d)", r.Revision)
			}
			optString(b, "narrative", &r.Narrative, nil)
			optString(b, "recommendations", &r.Recommendations, nil)
			if v, ok := b["document"]; ok {
				if r.Document == nil {
					api.BadField("document", "this report has no template: write its narrative instead")
				}
				editDocument(t, r.Document, v)
			}
			if v, ok := b["texts"]; ok {
				writeTexts(r.Document, v)
			}
			if r.Corrects != nil {
				optString(b, "correction_note", &r.CorrectionNote, nil)
			}
			if utf8Len(r.Narrative) > 20000 || utf8Len(r.Recommendations) > 20000 {
				api.Bad("narrative and recommendations are limited to 20000 characters")
			}
			r.UpdatedAt = c.Now
			r.Revision++
			t.Put(kReports, r.ID, r)
		})
		if s.edits.first(r.ID+" "+c.Actor, c.Now) {
			c.Audit("update report", nameOf("periodic_report", r.ID))
		} else {
			audittrail.Unchanged(c.Ctx())
		}
		c.read(func(t tx) { c.Reply(200, reportView(t, r, true)) })
	})
	s.handle(mux, "DELETE /v1/reports/{id}", write, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			if mustReport(t, id).Status != "draft" {
				api.Refuse(apierr.ObslogNotDraft, "only a draft can be deleted: submitted and signed reports are kept")
			}
			t.Del(kReports, id)
			c.history(t, id, "deleted", "")
		})
		c.Audit("delete report", nameOf("periodic_report", id))
		c.Reply(204, nil)
	})
	s.handle(mux, "POST /v1/reports/{id}/refresh", write, s.refreshReport)
	s.handle(mux, "POST /v1/reports/{id}/submit", write, func(c *call) {
		c.step(func(t tx, r *Report, _ string) {
			if r.Status != "draft" {
				api.Refuse(apierr.ObslogNotDraft, "only a draft can be submitted")
			}
			if r.Document != nil {
				if loc, err := time.LoadLocation(r.Timezone); err == nil {
					r.Document.Values["report_date"] = dateText(c.Now.In(loc), r.Document.Language)
				}
				if why := r.Document.unready(); why != "" {
					api.Refuse(apierr.ObslogReportIncomplete, "%s", why)
				}
			} else if strings.TrimSpace(r.Narrative) == "" {
				api.Refuse(apierr.ObslogReportIncomplete, "write the narrative before submitting")
			}
			if r.Corrects != nil && strings.TrimSpace(r.CorrectionNote) == "" {
				api.Refuse(apierr.ObslogReportIncomplete, "say what the correction changes before submitting")
			}
			at := c.Now
			r.Status, r.SubmittedBy, r.SubmittedAt, r.ReturnComment = "submitted", c.Actor, &at, ""
			c.history(t, r.ID, "submitted", "")
		})
	})
	s.handle(mux, "POST /v1/reports/{id}/return", sign, func(c *call) {
		c.step(func(t tx, r *Report, comment string) {
			if r.Status != "submitted" {
				api.Refuse(apierr.ObslogNotSubmitted, "only a submitted report can be returned")
			}
			if comment == "" {
				api.Missing("comment", "say why the report is returned")
			}
			r.Status, r.SubmittedBy, r.SubmittedAt, r.ReturnComment = "draft", "", nil, comment
			c.history(t, r.ID, "returned", comment)
		})
	})
	s.handle(mux, "POST /v1/reports/{id}/sign", sign, func(c *call) {
		c.step(func(t tx, r *Report, comment string) {
			if r.Status != "submitted" {
				api.Refuse(apierr.ObslogNotSubmitted, "only a submitted report can be signed")
			}
			if r.CreatedBy == c.Actor || r.SubmittedBy == c.Actor {
				api.Refuse(apierr.ObslogTwoPersonRule, "two-person rule: the report's author cannot sign it")
			}
			if c.Now.Before(r.PeriodEnd) {
				api.Refuse(apierr.ObslogPeriodNotEnded, "the period has not ended")
			}
			at := c.Now
			r.Status, r.SignedBy, r.SignedAt = "signed", c.Actor, &at
			c.history(t, r.ID, "signed", comment)
		})
	})
	s.handle(mux, "POST /v1/reports/{id}/correct", write, s.correctReport)
	s.handle(mux, "POST /v1/reports/{id}/publish", publish, s.publishReport)
	s.handle(mux, "POST /v1/reports/{id}/deliveries/retry", publish, s.retryPublication)
	s.handle(mux, "GET /v1/reports/{id}/deliveries", read, s.deliveries)
}

func mustReport(t tx, id string) *Report {
	r, ok := getReport(t, id)
	if !ok {
		api.NotFound("report", id)
	}
	return r
}

func correctedBy(t tx, id string) *string {
	for _, x := range reportsWhere(t, map[string]string{"corrects": id}) {
		v := x.ID
		return &v
	}
	return nil
}

func reportView(t tx, r *Report, full bool) reportOut {
	out := reportOut{Report: r, CorrectedBy: correctedBy(t, r.ID)}
	if p, ok := getPublication(t, r.ID); ok {
		out.Publication = p
	}
	if full {
		out.History = historyOf(t, r.ID)
		if out.History == nil {
			out.History = []HistoryEntry{}
		}
	} else {
		cp := *r
		cp.Data, cp.Document = nil, nil
		out.Report = &cp
	}
	return out
}

// step runs a transition on a report and answers with the report.
func (c *call) step(fn func(t tx, r *Report, comment string)) {
	b := c.Object(true)
	comment, _ := b["comment"].(string)
	comment = strings.TrimSpace(comment)
	if utf8Len(comment) > 2000 {
		api.BadField("comment", "comment is limited to 2000 characters")
	}
	var r *Report
	c.write(func(t tx) {
		r = mustReport(t, c.Path("id"))
		before := r.Status
		fn(t, r, comment)
		r.UpdatedAt = c.Now
		r.Revision++
		t.Put(kReports, r.ID, r)
		c.Audit("report "+before+" to "+r.Status, nameOf("periodic_report", r.ID))
	})
	c.read(func(t tx) { c.Reply(200, reportView(t, r, true)) })
}

func listReports(c *call) {
	q := c.R.URL.Query()
	from, to := queryTime(q.Get("from"), "from"), queryTime(q.Get("to"), "to")
	limit := queryInt(q.Get("limit"), "limit", 50, 1, 200)
	offset := queryInt(q.Get("offset"), "offset", 0, 0, 1_000_000)
	where := map[string]string{}
	if v := q.Get("volcano"); v != "" {
		where["volcano"] = v
	}
	if v := q.Get("kind"); v != "" {
		if !slices.Contains(reportKinds, v) {
			api.BadField("kind", "kind must be one of %s", strings.Join(reportKinds, ", "))
		}
		where["kind"] = v
	}
	var statuses []string
	if v := q.Get("status"); v != "" {
		for _, s := range strings.Split(v, ",") {
			if !slices.Contains(reportStatuses, s) {
				api.BadField("status", "status must be among %s", strings.Join(reportStatuses, ", "))
			}
			statuses = append(statuses, s)
		}
	}
	out := []reportOut{}
	total := 0
	c.read(func(t tx) {
		for _, r := range reportsWhere(t, where) {
			if (statuses != nil && !slices.Contains(statuses, r.Status)) || (from != nil && !r.PeriodEnd.After(*from)) || (to != nil && !r.PeriodStart.Before(*to)) {
				continue
			}
			total++
			if total > offset && len(out) < limit {
				out = append(out, reportView(t, r, false))
			}
		}
	})
	c.Reply(200, map[string]any{"reports": out, "total": total})
}

func (s *Service) createReport(c *call) {
	b := c.Object(false)
	volcano, _ := b["volcano"].(string)
	kind, _ := b["kind"].(string)
	date, _ := b["period_start"].(string)
	slot := 0
	if v, ok := b["slot"]; ok {
		f, isNum := v.(float64)
		if !isNum {
			api.BadField("slot", "slot must be 0, 1, 2 or 3")
		}
		slot = int(f)
	}
	if volcano == "" {
		api.Required("volcano")
	}
	if !slices.Contains(reportKinds, kind) {
		api.BadField("kind", "kind must be one of %s", strings.Join(reportKinds, ", "))
	}
	loc, name := s.volcanoZone(c.Ctx(), volcano)
	p, err := reportPeriod(kind, date, slot, loc)
	if err != nil {
		api.BadField("period_start", "%s", err.Error())
	}
	if p.start.After(c.Now) {
		api.BadField("period_start", "the period has not started")
	}
	r := &Report{ID: api.NewID("rpt"), Volcano: volcano, VolcanoName: name, Kind: kind, PeriodStart: p.start.UTC(), PeriodEnd: p.end.UTC(), Timezone: loc.String(),
		Version: 1, Status: "draft", CreatedBy: c.Actor, CreatedAt: c.Now, UpdatedAt: c.Now}
	c.read(func(t tx) {
		c.refuseDuplicate(t, r)
		layOut(t, r)
	})
	r.Data = s.compute(c.Ctx(), volcano, p, loc, c.read)
	s.fillDocument(c.Ctx(), r, p, loc)
	c.write(func(t tx) {
		c.refuseDuplicate(t, r)
		t.Put(kReports, r.ID, r)
		c.history(t, r.ID, "created", "")
	})
	c.Audit("create report", nameOf("periodic_report", r.ID), "kind", kind, "period_start", r.PeriodStart)
	c.read(func(t tx) { c.Reply(201, reportView(t, r, true)) })
}

func (c *call) refuseDuplicate(t tx, r *Report) {
	for _, x := range reportsWhere(t, map[string]string{"period_key": periodKey(r)}) {
		api.RefuseWith(apierr.ObslogReportExists, map[string]any{"existing_id": x.ID}, "a report for this period exists")
	}
}

func (s *Service) refreshReport(c *call) {
	var r *Report
	c.read(func(t tx) {
		r = mustReport(t, c.Path("id"))
		if r.Status != "draft" {
			api.Refuse(apierr.ObslogNotDraft, "only a draft's data can be refreshed")
		}
	})
	loc, err := time.LoadLocation(r.Timezone)
	if err != nil {
		loc = time.UTC
	}
	bin := "hour"
	if r.Kind == "weekly" || r.Kind == "monthly" {
		bin = "day"
	}
	p := period{r.PeriodStart, r.PeriodEnd, bin}
	data := s.compute(c.Ctx(), r.Volcano, p, loc, c.read)
	fresh := *r
	fresh.Data, fresh.Document = data, clone(r.Document)
	s.fillDocument(c.Ctx(), &fresh, p, loc)
	c.write(func(t tx) {
		r = mustReport(t, r.ID)
		if r.Status != "draft" {
			api.Refuse(apierr.ObslogNotDraft, "only a draft's data can be refreshed")
		}
		r.Data, r.UpdatedAt = data, c.Now
		r.Revision++
		if d, f := r.Document, fresh.Document; d != nil && f != nil {
			d.Trend, d.Lines, d.Previous, d.TypeNames = f.Trend, f.Lines, f.Previous, f.TypeNames
			d.refill(f.Values)
		}
		t.Put(kReports, r.ID, r)
		c.history(t, r.ID, "refreshed", "")
	})
	c.read(func(t tx) { c.Reply(200, reportView(t, r, true)) })
}

func (s *Service) correctReport(c *call) {
	b := c.Object(false)
	note, _ := b["note"].(string)
	note = strings.TrimSpace(note)
	if note == "" || utf8Len(note) > 2000 {
		api.Missing("note", "say what the correction changes (note, at most 2000 characters)")
	}
	var old *Report
	c.read(func(t tx) {
		old = mustReport(t, c.Path("id"))
		if old.Status != "signed" {
			api.Refuse(apierr.ObslogNotSigned, "only a signed report is corrected: edit the draft instead")
		}
		if id := correctedBy(t, old.ID); id != nil {
			api.RefuseWith(apierr.ObslogAlreadyCorrected, map[string]any{"existing_id": *id}, "the report already has a correction")
		}
	})
	loc, err := time.LoadLocation(old.Timezone)
	if err != nil {
		loc = time.UTC
	}
	bin := "hour"
	if old.Kind == "weekly" || old.Kind == "monthly" {
		bin = "day"
	}
	id := old.ID
	r := &Report{ID: api.NewID("rpt"), Volcano: old.Volcano, VolcanoName: old.VolcanoName, Kind: old.Kind, PeriodStart: old.PeriodStart, PeriodEnd: old.PeriodEnd,
		Timezone: old.Timezone, Version: old.Version + 1, Corrects: &id, CorrectionNote: note, Status: "draft", Narrative: old.Narrative,
		Recommendations: old.Recommendations, Document: clone(old.Document), CreatedBy: c.Actor, CreatedAt: c.Now, UpdatedAt: c.Now}
	p := period{r.PeriodStart, r.PeriodEnd, bin}
	r.Data = s.compute(c.Ctx(), r.Volcano, p, loc, c.read)
	s.fillDocument(c.Ctx(), r, p, loc)
	c.write(func(t tx) {
		if x := correctedBy(t, id); x != nil {
			api.Refuse(apierr.ObslogAlreadyCorrected, "the report already has a correction")
		}
		t.Put(kReports, r.ID, r)
		c.history(t, r.ID, "created", "corrects "+id+": "+note)
		c.history(t, id, "correction_started", r.ID)
	})
	c.Audit("correct report", nameOf("periodic_report", r.ID), "corrects", id)
	c.read(func(t tx) { c.Reply(201, reportView(t, r, true)) })
}

// editLog keeps an editor's automatic saves from filling the audit trail: one entry per person and report in ten minutes.
type editLog struct {
	mu   sync.Mutex
	last map[string]time.Time
}

func (e *editLog) first(key string, now time.Time) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	for k, at := range e.last {
		if now.Sub(at) >= 10*time.Minute {
			delete(e.last, k)
		}
	}
	if _, ok := e.last[key]; ok {
		return false
	}
	if e.last == nil {
		e.last = map[string]time.Time{}
	}
	e.last[key] = now
	return true
}
