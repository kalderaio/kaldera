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

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

const maxPictureBody = 3 << 20

func (s *Service) templateRoutes(mux *http.ServeMux) {
	const (
		read   = "obslog.reports.read"
		write  = "obslog.reports.write"
		update = "obslog.posts.update"
	)
	s.handle(mux, "GET /v1/report-templates/{volcano}", read, func(c *call) {
		c.read(func(t tx) { c.Reply(200, mustTemplate(t, c.Path("volcano"))) })
	})
	s.handle(mux, "PUT /v1/report-templates/{volcano}", update, func(c *call) {
		tpl := c.templateBody()
		c.write(func(t tx) {
			have := 0
			if old, ok := getTemplate(t, tpl.Volcano); ok {
				have = old.Version
			}
			if tpl.Version != have {
				api.Refuse(apierr.EditConflict, "the template changed since you opened it (version %d)", have)
			}
			if tpl.Letterhead.Logo != "" {
				mustPicture(t, tpl.Letterhead.Logo)
			}
			tpl.Version, tpl.UpdatedAt, tpl.UpdatedBy = have+1, c.Now, c.Actor
			t.Put(kTemplates, tpl.Volcano, tpl)
		})
		c.Audit("update report template", api.Platform, "volcano", tpl.Volcano, "version", tpl.Version)
		c.Reply(200, tpl)
	})
	s.handle(mux, "DELETE /v1/report-templates/{volcano}", update, func(c *call) {
		c.write(func(t tx) {
			mustTemplate(t, c.Path("volcano"))
			t.Del(kTemplates, c.Path("volcano"))
		})
		c.Audit("delete report template", api.Platform, "volcano", c.Path("volcano"))
		c.Reply(204, nil)
	})
	s.handle(mux, "POST /v1/report-templates/{volcano}/preview", update, s.previewTemplate)
	s.handle(mux, "POST /v1/report-pictures", write, func(c *call) {
		var in struct {
			Data []byte `json:"data"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(c.W, c.R.Body, maxPictureBody)).Decode(&in); err != nil {
			api.BadField("data", "send a JPEG or PNG picture of at most 2 MB, base64 in data")
		}
		p := &Picture{Data: in.Data, By: c.Actor, At: c.Now}
		switch {
		case bytes.HasPrefix(in.Data, []byte("\xff\xd8\xff")):
			p.Type = "image/jpeg"
		case bytes.HasPrefix(in.Data, []byte("\x89PNG\r\n\x1a\n")):
			p.Type = "image/png"
		default:
			api.BadField("data", "the picture must be a JPEG or PNG")
		}
		sum := sha256.Sum256(in.Data)
		p.ID = hex.EncodeToString(sum[:])
		c.write(func(t tx) {
			var old Picture
			if !t.Get(kPictures, p.ID, &old) {
				t.Put(kPictures, p.ID, p)
			}
		})
		c.Audit("add report picture", api.Platform, "picture", p.ID)
		c.Reply(201, map[string]string{"id": p.ID})
	})
	s.handle(mux, "GET /v1/report-pictures/{id}", read, func(c *call) {
		c.read(func(t tx) {
			p := mustPicture(t, c.Path("id"))
			c.Reply(200, map[string]any{"id": p.ID, "type": p.Type, "data": p.Data})
		})
	})
}

func mustTemplate(t tx, volcano string) *Template {
	tpl, ok := getTemplate(t, volcano)
	if !ok {
		api.NotFound("a report template for", volcano)
	}
	return tpl
}

func (c *call) templateBody() *Template {
	b, _ := json.Marshal(c.Object(false))
	var tpl Template
	if err := json.Unmarshal(b, &tpl); err != nil {
		api.Bad("the template has a field of the wrong type")
	}
	tpl.Volcano = c.Path("volcano")
	if len(tpl.Volcano) > 100 {
		api.BadField("volcano", "unknown volcano")
	}
	if len(tpl.Kinds) == 0 {
		api.Missing("kinds", "choose at least one kind of report")
	}
	for _, k := range tpl.Kinds {
		if !slices.Contains(reportKinds, k) {
			api.BadField("kinds", "kinds must be among %s", strings.Join(reportKinds, ", "))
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
	loc, name := s.volcanoZone(c.Ctx(), tpl.Volcano)
	today := c.Now.In(loc)
	start := map[string]time.Time{"six_hourly": today.AddDate(0, 0, -1), "daily": today.AddDate(0, 0, -1), "weekly": today.AddDate(0, 0, -7),
		"monthly": time.Date(today.Year(), today.Month(), 1, 0, 0, 0, 0, loc).AddDate(0, -1, 0)}[kind]
	p, err := reportPeriod(kind, start.Format("2006-01-02"), 0, loc)
	if err != nil {
		api.Bad("%s", err.Error())
	}
	r := &Report{Volcano: tpl.Volcano, VolcanoName: name, Kind: kind, PeriodStart: p.start.UTC(), PeriodEnd: p.end.UTC(), Timezone: loc.String(),
		Version: 1, Status: "draft", CreatedBy: c.Actor, CreatedAt: c.Now, UpdatedAt: c.Now, Document: newDocument(tpl, nil)}
	r.Data = s.compute(c.Ctx(), tpl.Volcano, p, loc, c.read)
	s.fillDocument(c.Ctx(), r, p, loc)
	c.Reply(200, reportOut{Report: r, History: []HistoryEntry{}})
}
