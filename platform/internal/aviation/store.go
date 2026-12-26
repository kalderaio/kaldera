package aviation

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
	kNotices = docstore.Kind{Table: "aviation_notices", Cols: []string{"volcano", "status", "number_key", "corrects", "sort_at"}, Order: "sort_at",
		Index: func(v any) map[string]string {
			n := v.(*Notice)
			return map[string]string{"volcano": n.Volcano, "status": n.Status, "number_key": numberKey(n), "corrects": str(n.Corrects), "sort_at": noticeSort(n)}
		},
		Frozen: func(idx map[string]string) bool { return idx["status"] == "sent" }}
	kHistory = docstore.Kind{Table: "aviation_notice_history", Cols: []string{"notice_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		h := v.(*historyDoc)
		return map[string]string{"notice_id": h.NoticeID, "sort_at": fmt.Sprintf("%s %019d", docstore.Stamp(h.At), h.Seq)}
	}, Frozen: func(map[string]string) bool { return true }}
	kDeliveries = docstore.Kind{Table: "aviation_deliveries", Cols: []string{"notice_id"}, Index: func(v any) map[string]string {
		return map[string]string{"notice_id": v.(*Delivery).NoticeID}
	}}
	kObservations = docstore.Kind{Table: "aviation_observations", Cols: []string{"volcano", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		o := v.(*Observation)
		return map[string]string{"volcano": o.Volcano, "sort_at": docstore.Stamp(o.ObservedAt) + " " + o.ID}
	}}
	kRecipients = docstore.Kind{Table: "aviation_recipients"}
	kSettings   = docstore.Kind{Table: "aviation_settings"}
)

// numberKey makes a notice's number unique per volcano and indicator while it holds one.
func numberKey(n *Notice) string {
	if n.Number == nil || n.Status == "draft" {
		return ""
	}
	return n.Volcano + "|" + n.StatusIndicator + "|" + *n.Number
}

func noticeSort(n *Notice) string {
	if n.IssuedAt != nil {
		return docstore.Stamp(*n.IssuedAt) + " " + n.ID
	}
	return docstore.Stamp(n.UpdatedAt) + " " + n.ID
}

// Typed access over a transaction.

func getNotice(t tx, id string) (*Notice, bool) { return docstore.Get[Notice](t, kNotices, id) }

func allNotices(t tx, where map[string]string) []*Notice {
	var out []*Notice
	t.List(kNotices, docstore.Query{Where: where}, &out)
	return out
}

func putNotice(t tx, n *Notice) { t.Put(kNotices, n.ID, n) }

func historyOf(t tx, noticeID string) []HistoryEntry {
	var docs []historyDoc
	t.List(kHistory, docstore.Query{Where: map[string]string{"notice_id": noticeID}}, &docs)
	slices.Reverse(docs)
	out := make([]HistoryEntry, len(docs))
	for i, d := range docs {
		out[i] = HistoryEntry{At: d.At, By: d.By, Action: d.Action, Comment: d.Comment}
	}
	return out
}

func deliveriesOf(t tx, noticeID string) []*Delivery {
	var out []*Delivery
	t.List(kDeliveries, docstore.Query{Where: map[string]string{"notice_id": noticeID}}, &out)
	sort.SliceStable(out, func(i, j int) bool { return out[i].RecipientName < out[j].RecipientName })
	return out
}

func putDelivery(t tx, d *Delivery) { t.Put(kDeliveries, d.NoticeID+"/"+d.RecipientID, d) }

func getObservation(t tx, id string) (*Observation, bool) {
	return docstore.Get[Observation](t, kObservations, id)
}

func allRecipients(t tx) []*Recipient {
	var out []*Recipient
	t.List(kRecipients, docstore.Query{}, &out)
	sort.SliceStable(out, func(i, j int) bool { return out[i].DisplayName < out[j].DisplayName })
	return out
}

func getRecipient(t tx, id string) (*Recipient, bool) {
	return docstore.Get[Recipient](t, kRecipients, id)
}

func getSettings(t tx) *Settings {
	s := defaultSettings()
	t.Get(kSettings, "settings", s)
	if s.EruptionTypes == nil {
		s.EruptionTypes = []string{}
	}
	if s.Numbering.CarryOver == nil {
		s.Numbering.CarryOver = []CarryOver{}
	}
	return s
}
