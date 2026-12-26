package planner

import (
	"net/http"
	"slices"
	"strconv"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

// maxRevisions is how many earlier versions of a page are kept.
const maxRevisions = 30

func (s *Service) docRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/plans/{plan}/docs", "planner.plans.list", s.listDocs)
	s.handle(mux, "POST /v1/plans/{plan}/docs", "planner.docs.update", s.createDoc)
	s.handle(mux, "GET /v1/plans/{plan}/docs/{id}", "planner.plans.list", s.getDocRoute)
	s.handle(mux, "PATCH /v1/plans/{plan}/docs/{id}", "planner.docs.update", s.patchDoc)
	s.handle(mux, "DELETE /v1/plans/{plan}/docs/{id}", "planner.plans.update", s.deleteDoc)
}

func (c *call) mustDoc(t tx) *Doc {
	mustPlan(t, c.Path("plan"))
	d, ok := getDoc(t, c.Path("id"))
	if !ok || d.PlanID != c.Path("plan") {
		api.NotFound("page")
	}
	return d
}

// listDocs serves a plan's pages, pinned first, without their earlier versions.
func (s *Service) listDocs(c *call) {
	var out []*Doc
	c.read(func(t tx) {
		mustPlan(t, c.Path("plan"))
		t.List(kDocs, docstore.Query{Where: map[string]string{"plan_id": c.Path("plan")}}, &out)
	})
	slices.SortFunc(out, func(a, b *Doc) int {
		if a.Pinned != b.Pinned {
			if a.Pinned {
				return -1
			}
			return 1
		}
		return a.CreatedAt.Compare(b.CreatedAt)
	})
	for _, d := range out {
		d.Revisions = []DocRevision{}
	}
	if out == nil {
		out = []*Doc{}
	}
	c.Reply(http.StatusOK, map[string]any{"docs": out})
}

func (s *Service) getDocRoute(c *call) {
	var d *Doc
	c.read(func(t tx) { d = c.mustDoc(t) })
	c.Reply(http.StatusOK, d)
}

func (c *call) docFields(b map[string]any, d *Doc, isNew bool) {
	onlyFields(b, "title", "body", "pinned", "version")
	if v, ok := text(b, "title", isNew, 200); ok {
		if v == "" {
			api.Required("title")
		}
		d.Title = v
	}
	if v, ok := b["body"]; ok {
		s, isStr := v.(string)
		if !isStr {
			api.BadField("body", "body must be a string")
		}
		if len(s) > 200_000 {
			api.BadField("body", "body is longer than 200000 characters")
		}
		d.Body = s
	}
	if v, ok := boolean(b, "pinned"); ok {
		d.Pinned = v
	}
}

func (s *Service) createDoc(c *call) {
	b := c.Object(false)
	d := &Doc{ID: api.NewID("doc"), PlanID: c.Path("plan"), Version: 1, Revisions: []DocRevision{}, CreatedAt: c.Now, CreatedBy: c.Actor,
		UpdatedAt: c.Now, UpdatedBy: c.Actor}
	c.docFields(b, d, true)
	c.write(func(t tx) {
		p := mustPlan(t, d.PlanID)
		var docs []*Doc
		t.List(kDocs, docstore.Query{Where: map[string]string{"plan_id": p.ID}}, &docs)
		if len(docs) >= 100 {
			api.Bad("a plan has at most 100 pages")
		}
		t.Put(kDocs, d.ID, d)
		c.mentionInDoc(t, p, d, "")
		c.feed(t, FeedEntry{Kind: "doc_created", ObjectType: "doc", ObjectID: d.ID, PlanID: p.ID, Title: d.Title})
	})
	c.Audit("page created", nameOf("plan_doc", d.PlanID, d.ID), "title", d.Title)
	c.Reply(http.StatusCreated, d)
}

// patchDoc saves a new version of a page. The body names the version it was edited from; when someone saved
// another version since, the save is refused (409) so neither edit is lost.
func (s *Service) patchDoc(c *call) {
	b := c.Object(false)
	var d *Doc
	c.write(func(t tx) {
		d = c.mustDoc(t)
		if v, ok := number(b, "version", 1, 1e9); ok && int(v) != d.Version {
			api.Refuse(apierr.EditConflict, "someone saved this page since you opened it: reload it to see their changes")
		}
		before := *d
		c.docFields(b, d, false)
		if d.Title == before.Title && d.Body == before.Body {
			return
		}
		d.Revisions = append([]DocRevision{{Version: before.Version, At: before.UpdatedAt, By: before.UpdatedBy, Title: before.Title,
			Body: before.Body}}, d.Revisions...)
		if len(d.Revisions) > maxRevisions {
			d.Revisions = d.Revisions[:maxRevisions]
		}
		d.Version++
		d.UpdatedAt, d.UpdatedBy = c.Now, c.Actor
		t.Put(kDocs, d.ID, d)
		c.mentionInDoc(t, mustPlan(t, d.PlanID), d, before.Body)
		c.feed(t, FeedEntry{Kind: "doc_updated", ObjectType: "doc", ObjectID: d.ID, PlanID: d.PlanID, Title: d.Title,
			To: "v" + strconv.Itoa(d.Version)})
	})
	c.Audit("page updated", nameOf("plan_doc", d.PlanID, d.ID), "version", d.Version)
	c.Reply(http.StatusOK, d)
}

// mentionInDoc tells the people a page newly mentions.
func (c *call) mentionInDoc(t tx, p *Plan, d *Doc, before string) {
	people := allPeople(t)
	old := mentionsIn(before, people)
	var fresh []string
	for _, e := range mentionsIn(d.Body, people) {
		if !slices.Contains(old, e) {
			fresh = append(fresh, e)
		}
	}
	c.notify(t, fresh, Notification{Kind: "doc_mention", PlanID: p.ID, DocID: d.ID, Title: d.Title})
}

func (s *Service) deleteDoc(c *call) {
	var d *Doc
	c.write(func(t tx) {
		d = c.mustDoc(t)
		t.Del(kDocs, d.ID)
		c.feed(t, FeedEntry{Kind: "doc_deleted", ObjectType: "doc", ObjectID: d.ID, PlanID: d.PlanID, Title: d.Title})
	})
	c.Audit("page deleted", nameOf("plan_doc", d.PlanID, d.ID))
	c.Reply(http.StatusNoContent, nil)
}
