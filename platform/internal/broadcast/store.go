package broadcast

import "github.com/openkaldera/kaldera/platform/internal/docstore"

type (
	tx = docstore.Tx
	// Store keeps the service's documents.
	Store = docstore.Store
)

func NewMemoryStore() Store { return docstore.NewMemory() }

var (
	kContacts = docstore.Kind{Table: "broadcast_contacts", Cols: []string{"org_id"}, Index: func(v any) map[string]string {
		return map[string]string{"org_id": v.(*Contact).OrganisationID}
	}}
	kOrgs         = docstore.Kind{Table: "broadcast_organisations"}
	kGroups       = docstore.Kind{Table: "broadcast_groups"}
	kSuppressions = docstore.Kind{Table: "broadcast_suppressions"}
	kDismissed    = docstore.Kind{Table: "broadcast_dismissed"}
	kHistory      = docstore.Kind{Table: "broadcast_history", Cols: []string{"contact_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		h := v.(*History)
		return map[string]string{"contact_id": h.ContactID, "sort_at": docstore.Stamp(h.At) + " " + h.ID}
	}}
	kTemplates  = docstore.Kind{Table: "broadcast_templates"}
	kChannels   = docstore.Kind{Table: "broadcast_channels"}
	kSettings   = docstore.Kind{Table: "broadcast_settings"}
	kBroadcasts = docstore.Kind{Table: "broadcast_broadcasts", Cols: []string{"phase", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		b := v.(*Broadcast)
		return map[string]string{"phase": b.Phase, "sort_at": docstore.Stamp(b.CreatedAt) + " " + b.ID}
	}}
	kRecipients = docstore.Kind{Table: "broadcast_recipients", Cols: []string{"broadcast_id", "contact_id", "state", "due", "ref", "addr", "sort_at"}, Order: "sort_at",
		Index: func(v any) map[string]string {
			r := v.(*Recipient)
			due := ""
			if r.X.State != stDone && !r.X.Due.IsZero() {
				due = docstore.Stamp(r.X.Due)
			}
			return map[string]string{"broadcast_id": r.BroadcastID, "contact_id": r.ContactID, "state": r.X.State, "due": due, "ref": r.X.Ref,
				"addr": addrKey(r.Channel, r.Address), "sort_at": docstore.Stamp(r.CreatedAt) + " " + r.ID}
		}}
	kReplies = docstore.Kind{Table: "broadcast_replies", Cols: []string{"broadcast_id", "contact_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		r := v.(*Reply)
		return map[string]string{"broadcast_id": r.BroadcastID, "contact_id": r.ContactID, "sort_at": docstore.Stamp(r.ReceivedAt) + " " + r.ID}
	}}
	kDaily = docstore.Kind{Table: "broadcast_daily"}
)
