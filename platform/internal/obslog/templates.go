package obslog

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"
)

const maxPictureBody = 3 << 20

func (s *Service) templateRoutes(mux *http.ServeMux) {
	const (
		read   = "obslog.reports.read"
		write  = "obslog.reports.write"
		update = "obslog.posts.update"
	)
	s.handle(mux, "GET /v1/report-templates/{volcano}", read, func(c *call) {
		c.read(func(t tx) { c.reply(200, mustTemplate(t, c.path("volcano"))) })
	})
	s.handle(mux, "PUT /v1/report-templates/{volcano}", update, func(c *call) {
		tpl := c.templateBody()
		c.write(func(t tx) {
			have := 0
			if old, ok := getTemplate(t, tpl.Volcano); ok {
				have = old.Version
			}
			if tpl.Version != have {
				conflict("the template changed since you opened it (version %d)", have)
			}
			if tpl.Letterhead.Logo != "" {
				mustPicture(t, tpl.Letterhead.Logo)
			}
			tpl.Version, tpl.UpdatedAt, tpl.UpdatedBy = have+1, c.now, c.actor
			t.put(kTemplates, tpl.Volcano, tpl)
		})
		c.audit("update report template", platformName, "volcano", tpl.Volcano, "version", tpl.Version)
		c.reply(200, tpl)
	})
	s.handle(mux, "DELETE /v1/report-templates/{volcano}", update, func(c *call) {
		c.write(func(t tx) {
			mustTemplate(t, c.path("volcano"))
			t.del(kTemplates, c.path("volcano"))
		})
		c.audit("delete report template", platformName, "volcano", c.path("volcano"))
		c.reply(204, nil)
	})
	s.handle(mux, "POST /v1/report-templates/{volcano}/preview", update, s.previewTemplate)
	s.handle(mux, "POST /v1/report-pictures", write, func(c *call) {
		var in struct {
			Data []byte `json:"data"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(c.w, c.r.Body, maxPictureBody)).Decode(&in); err != nil {
			bad("send a JPEG or PNG picture of at most 2 MB, base64 in data")
		}
		p := &Picture{Data: in.Data, By: c.actor, At: c.now}
		switch {
		case bytes.HasPrefix(in.Data, []byte("\xff\xd8\xff")):
			p.Type = "image/jpeg"
		case bytes.HasPrefix(in.Data, []byte("\x89PNG\r\n\x1a\n")):
			p.Type = "image/png"
		default:
			invalid("the picture must be a JPEG or PNG")
		}
		sum := sha256.Sum256(in.Data)
		p.ID = hex.EncodeToString(sum[:])
		c.write(func(t tx) {
			var old Picture
			if !t.get(kPictures, p.ID, &old) {
				t.put(kPictures, p.ID, p)
			}
		})
		c.audit("add report picture", platformName, "picture", p.ID)
		c.reply(201, map[string]string{"id": p.ID})
	})
	s.handle(mux, "GET /v1/report-pictures/{id}", read, func(c *call) {
		c.read(func(t tx) {
			p := mustPicture(t, c.path("id"))
			c.reply(200, map[string]any{"id": p.ID, "type": p.Type, "data": p.Data})
		})
	})
}

func mustTemplate(t tx, volcano string) *Template {
	tpl, ok := getTemplate(t, volcano)
	if !ok {
		notFound("a report template for %s", volcano)
	}
	return tpl
}

func (c *call) templateBody() *Template {
	b, _ := json.Marshal(c.decode(false))
	var tpl Template
	if err := json.Unmarshal(b, &tpl); err != nil {
		invalid("the template has a field of the wrong type")
	}
	tpl.Volcano = c.path("volcano")
	if len(tpl.Volcano) > 100 {
		invalid("unknown volcano")
	}
	if len(tpl.Kinds) == 0 {
		invalid("choose at least one kind of report")
	}
	for _, k := range tpl.Kinds {
		if !slices.Contains(reportKinds, k) {
			invalid("kinds must be among %s", strings.Join(reportKinds, ", "))
		}
	}
	if tpl.Letterhead.Lines == nil {
		tpl.Letterhead.Lines = []string{}
	}
	checkLayout(&tpl.Layout)
	return &tpl
}

// previewTemplate fills a template with the last complete period's data. Nothing is saved.
func (s *Service) previewTemplate(c *call) {
	tpl := c.templateBody()
	kind := tpl.Kinds[0]
	loc, name := s.volcanoZone(c.ctx(), tpl.Volcano)
	today := c.now.In(loc)
	start := map[string]time.Time{"six_hourly": today.AddDate(0, 0, -1), "daily": today.AddDate(0, 0, -1), "weekly": today.AddDate(0, 0, -7),
		"monthly": time.Date(today.Year(), today.Month(), 1, 0, 0, 0, 0, loc).AddDate(0, -1, 0)}[kind]
	p, err := reportPeriod(kind, start.Format("2006-01-02"), 0, loc)
	if err != nil {
		invalid("%s", err.Error())
	}
	r := &Report{Volcano: tpl.Volcano, VolcanoName: name, Kind: kind, PeriodStart: p.start.UTC(), PeriodEnd: p.end.UTC(), Timezone: loc.String(),
		Version: 1, Status: "draft", CreatedBy: c.actor, CreatedAt: c.now, UpdatedAt: c.now, Document: newDocument(tpl, nil)}
	r.Data = s.compute(c.ctx(), tpl.Volcano, p, loc, c.read)
	s.fillDocument(c.ctx(), r, p, loc)
	c.reply(200, reportOut{Report: r, History: []HistoryEntry{}})
}
