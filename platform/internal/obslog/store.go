package obslog

import (
	"fmt"
	"slices"
	"sort"

	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

type (
	tx = docstore.Tx
	// Store keeps the service's documents.
	Store = docstore.Store
)

func NewMemoryStore() Store { return docstore.NewMemory() }

func str(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

var (
	kPosts = docstore.Kind{Table: "obslog_posts", Cols: []string{"volcano"}, Index: func(v any) map[string]string {
		return map[string]string{"volcano": v.(*Post).Volcano}
	}}
	kShifts = docstore.Kind{Table: "obslog_shifts", Cols: []string{"post_id", "volcano", "status", "sort_at"}, Order: "sort_at",
		Index: func(v any) map[string]string {
			s := v.(*Shift)
			return map[string]string{"post_id": s.PostID, "volcano": s.Volcano, "status": s.Status, "sort_at": docstore.Stamp(s.Start) + " " + s.ID}
		},
		Frozen: func(idx map[string]string) bool { return idx["status"] == "signed" }}
	kEntries = docstore.Kind{Table: "obslog_entries", Cols: []string{"post_id", "shift_id", "volcano", "signed", "sort_at"}, Order: "sort_at",
		Index: func(v any) map[string]string {
			e := v.(*Entry)
			return map[string]string{"post_id": e.PostID, "shift_id": e.ShiftID, "volcano": e.Volcano, "signed": boolText(e.Signed), "sort_at": docstore.Stamp(e.ObservedAt) + " " + e.ID}
		},
		Frozen: func(idx map[string]string) bool { return idx["signed"] == "true" }}
	kReports = docstore.Kind{Table: "obslog_reports", Cols: []string{"volcano", "kind", "status", "period_key", "corrects", "sort_at"}, Order: "sort_at",
		Index: func(v any) map[string]string {
			r := v.(*Report)
			return map[string]string{"volcano": r.Volcano, "kind": r.Kind, "status": r.Status, "period_key": periodKey(r), "corrects": str(r.Corrects),
				"sort_at": fmt.Sprintf("%s %04d %s", docstore.Stamp(r.PeriodStart), r.Version, r.ID)}
		},
		Frozen: func(idx map[string]string) bool { return idx["status"] == "signed" }}
	kHistory = docstore.Kind{Table: "obslog_report_history", Cols: []string{"report_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		h := v.(*historyDoc)
		return map[string]string{"report_id": h.ReportID, "sort_at": fmt.Sprintf("%s %019d", docstore.Stamp(h.At), h.Seq)}
	}, Frozen: func(map[string]string) bool { return true }}
	kPublications = docstore.Kind{Table: "obslog_publications"}
	kSettings     = docstore.Kind{Table: "obslog_settings"}
	kTemplates    = docstore.Kind{Table: "obslog_report_templates"}
	kBoards       = docstore.Kind{Table: "obslog_boards", Cols: []string{"volcano", "kind", "sort_at"}, Order: "sort_at", Index: boardIndex}
	kPictures     = docstore.Kind{Table: "obslog_report_pictures", Frozen: func(map[string]string) bool { return true }}
)

func boolText(b bool) string {
	if b {
		return "true"
	}
	return ""
}

// periodKey makes the first version of a report unique per volcano, kind and period; corrections share the period.
func periodKey(r *Report) string {
	if r.Corrects != nil {
		return ""
	}
	return r.Volcano + "|" + r.Kind + "|" + docstore.Stamp(r.PeriodStart)
}

// Typed access over a transaction.

func getPost(t tx, id string) (*Post, bool) { return docstore.Get[Post](t, kPosts, id) }

func allPosts(t tx, volcano string) []*Post {
	var out []*Post
	where := map[string]string{}
	if volcano != "" {
		where["volcano"] = volcano
	}
	t.List(kPosts, docstore.Query{Where: where}, &out)
	sort.SliceStable(out, func(i, j int) bool { return out[i].DisplayName < out[j].DisplayName })
	return out
}

func getShift(t tx, id string) (*Shift, bool) { return docstore.Get[Shift](t, kShifts, id) }

func shiftsWhere(t tx, where map[string]string, limit int) []*Shift {
	var out []*Shift
	t.List(kShifts, docstore.Query{Where: where, Limit: limit}, &out)
	return out
}

func getEntry(t tx, id string) (*Entry, bool) { return docstore.Get[Entry](t, kEntries, id) }

func entriesWhere(t tx, where map[string]string, before string, limit int) []*Entry {
	var out []*Entry
	t.List(kEntries, docstore.Query{Where: where, Before: before, Limit: limit}, &out)
	return out
}

func getReport(t tx, id string) (*Report, bool) { return docstore.Get[Report](t, kReports, id) }

func reportsWhere(t tx, where map[string]string) []*Report {
	var out []*Report
	t.List(kReports, docstore.Query{Where: where}, &out)
	return out
}

func historyOf(t tx, reportID string) []HistoryEntry {
	var docs []historyDoc
	t.List(kHistory, docstore.Query{Where: map[string]string{"report_id": reportID}}, &docs)
	slices.Reverse(docs)
	out := make([]HistoryEntry, len(docs))
	for i, d := range docs {
		out[i] = HistoryEntry{At: d.At, By: d.By, Action: d.Action, Comment: d.Comment}
	}
	return out
}

func getPublication(t tx, reportID string) (*Publication, bool) {
	var x Publication
	if !t.Get(kPublications, reportID, &x) {
		return nil, false
	}
	return &x, true
}

func getSettings(t tx) *Settings {
	s := defaultSettings()
	t.Get(kSettings, "settings", s)
	if s.BroadcastGroups == nil {
		s.BroadcastGroups = []string{}
	}
	return s
}
