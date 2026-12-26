package alarms

import (
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

// The inbox is each person's record of what the console notified them about: every alarm of the last inboxKeep, for
// people who may read alarms, and the messages apps showed them. Alarms are read where they are kept, not copied, so an
// item always shows how the condition ended. What a person has read follows them across browsers.

const (
	inboxKeep = 90 * 24 * time.Hour
	// inboxFresh: until a person first marks something, items older than this count as read, so a new account does not
	// start with three months of unread ones.
	inboxFresh = 24 * time.Hour
	// inboxMessages is how many app messages are kept per person.
	inboxMessages = 500
	inboxBatch    = 200
	// inboxScan bounds the rows one request looks at; a filtered list then continues from its cursor.
	inboxScan = 4000
	// inboxCount: the unread count stops here, and the console shows it as 99+.
	inboxCount     = 100
	inboxCountScan = 1000
)

var (
	messageTypes = []string{"info", "success", "warning", "error"}
	messageID    = regexp.MustCompile(`^m-[a-z0-9-]{8,64}$`)
)

// Message is one an app showed a person through the console.
type Message struct {
	ID     string    `json:"id"`
	Owner  string    `json:"owner"`
	Type   string    `json:"type"`
	Title  string    `json:"title"`
	Detail string    `json:"detail"`
	App    string    `json:"app"`
	Href   string    `json:"href"`
	At     time.Time `json:"at"`
}

// InboxState is what a person has read: everything up to ReadBefore, except Unread, and Read after it. The maps hold
// each item's own time, so entries leave once ReadBefore or the retention passes them.
type InboxState struct {
	ReadBefore time.Time            `json:"read_before"`
	Read       map[string]time.Time `json:"read"`
	Unread     map[string]time.Time `json:"unread"`
}

func (st *InboxState) isRead(id string, at time.Time) bool {
	if _, ok := st.Unread[id]; ok {
		return false
	}
	if _, ok := st.Read[id]; ok {
		return true
	}
	return !at.After(st.ReadBefore)
}

func (st *InboxState) mark(id string, at time.Time, read bool) {
	delete(st.Read, id)
	delete(st.Unread, id)
	switch covered := !at.After(st.ReadBefore); {
	case read && !covered:
		st.Read[id] = at
	case !read && covered:
		st.Unread[id] = at
	}
}

// markAll reads everything up to a time.
func (st *InboxState) markAll(upTo time.Time) {
	if upTo.After(st.ReadBefore) {
		st.ReadBefore = upTo
	}
	for _, m := range []map[string]time.Time{st.Read, st.Unread} {
		for id, at := range m {
			if !at.After(upTo) {
				delete(m, id)
			}
		}
	}
}

func inboxState(t tx, person string, now time.Time) *InboxState {
	st := &InboxState{}
	if !t.Get(kInbox, person, st) {
		st.ReadBefore = now.Add(-inboxFresh)
	}
	if st.Read == nil {
		st.Read = map[string]time.Time{}
	}
	if st.Unread == nil {
		st.Unread = map[string]time.Time{}
	}
	for _, m := range []map[string]time.Time{st.Read, st.Unread} {
		for id, at := range m {
			if now.Sub(at) > inboxKeep {
				delete(m, id)
			}
		}
	}
	return st
}

type InboxItem struct {
	ID   string `json:"id"`
	Kind string `json:"kind"` // alarm, message
	// Keys name the item in the console's bell, which builds its list from the owning services.
	Keys     []string   `json:"keys"`
	Source   string     `json:"source"`
	Severity string     `json:"severity"`
	Title    string     `json:"title"`
	Detail   string     `json:"detail"`
	State    string     `json:"state"`
	At       time.Time  `json:"at"`
	ClosedAt *time.Time `json:"closed_at"`
	ForMe    bool       `json:"for_me"`
	Href     string     `json:"href"`
	Read     bool       `json:"read"`

	sortKey string
	drill   bool
}

func alarmItem(a *Alarm, person string) InboxItem {
	it := InboxItem{ID: a.ID, Kind: "alarm", Keys: []string{"alarm:" + a.ID}, Source: a.Source, Severity: a.Severity, Title: a.Title,
		Detail: a.Detail, State: a.State, At: a.RaisedAt, ClosedAt: a.ClosedAt, ForMe: concerns(a, person),
		Href: "/alarms/a/" + a.ID, sortKey: kAlarms.Index(a)["sort_at"], drill: a.Drill != nil}
	for prefix, bell := range bellKeys {
		if ref, ok := strings.CutPrefix(a.Key, prefix); ok {
			it.Keys = append(it.Keys, bell+ref)
		}
	}
	return it
}

// bellKeys: how the bell names the conditions it reads from the owning service, by the alarm's dedup key prefix.
var bellKeys = map[string]string{"events:": "alert:", "health:": "incident:"}

func messageItem(m *Message) InboxItem {
	return InboxItem{ID: m.ID, Kind: "message", Keys: []string{"app:" + m.ID}, Source: m.App, Severity: m.Type, Title: m.Title,
		Detail: m.Detail, At: m.At, ForMe: true, Href: m.Href, sortKey: kMessages.Index(m)["sort_at"]}
}

// feed reads one of the inbox's two ordered collections in batches.
type feed struct {
	load func(before string) []InboxItem
	buf  []InboxItem
	at   string
	done bool
}

func (f *feed) head() *InboxItem {
	if len(f.buf) == 0 && !f.done {
		f.buf = f.load(f.at)
		f.done = len(f.buf) < inboxBatch
		if n := len(f.buf); n > 0 {
			f.at = f.buf[n-1].sortKey
		}
	}
	if len(f.buf) == 0 {
		return nil
	}
	return &f.buf[0]
}

// eachItem walks a person's inbox newest first, from a cursor ("" for the newest) back to the retention limit, until fn
// returns false.
func eachItem(t tx, person string, alarms, messages bool, before string, now time.Time, fn func(it InboxItem) bool) {
	var feeds []*feed
	if alarms {
		feeds = append(feeds, &feed{at: before, load: func(b string) []InboxItem {
			var list []Alarm
			t.List(kAlarms, docstore.Query{Before: b, Limit: inboxBatch}, &list)
			out := make([]InboxItem, len(list))
			for i := range list {
				out[i] = alarmItem(&list[i], person)
			}
			return out
		}})
	}
	if messages {
		feeds = append(feeds, &feed{at: before, load: func(b string) []InboxItem {
			var list []Message
			t.List(kMessages, docstore.Query{Where: map[string]string{"owner": person}, Before: b, Limit: inboxBatch}, &list)
			out := make([]InboxItem, len(list))
			for i := range list {
				out[i] = messageItem(&list[i])
			}
			return out
		}})
	}
	for {
		var next *feed
		for _, f := range feeds {
			if h := f.head(); h != nil && (next == nil || h.sortKey > next.head().sortKey) {
				next = f
			}
		}
		if next == nil {
			return
		}
		it := next.buf[0]
		next.buf = next.buf[1:]
		if it.drill && !it.ForMe {
			continue
		}
		if now.Sub(it.At) > inboxKeep || !fn(it) {
			return
		}
	}
}

// unread counts a person's unread items, up to inboxCount.
func unread(t tx, person string, st *InboxState, alarms bool, now time.Time) int {
	n, seen := 0, 0
	for _, at := range st.Unread {
		if !at.After(st.ReadBefore) {
			n++
		}
	}
	eachItem(t, person, alarms, true, "", now, func(it InboxItem) bool {
		if seen++; !it.At.After(st.ReadBefore) || seen > inboxCountScan || n >= inboxCount {
			return false
		}
		if !st.isRead(it.ID, it.At) {
			n++
		}
		return true
	})
	return min(n, inboxCount)
}

// person is the caller's email. Only people have an inbox.
func (c *call) person() string {
	if !strings.HasPrefix(c.Token.Principal, "user:") {
		api.Refuse(apierr.AlarmsNotAPerson, "only a person has an inbox")
	}
	return c.Actor
}

// may reports whether the caller holds a permission their inbox's contents depend on.
func (c *call) may(permission string) bool {
	ok, err := c.s.Authz.CheckToken(c.Ctx(), c.Token, permission, api.Platform)
	if errors.Is(err, authz.ErrUnavailable) {
		api.Refuse(apierr.AuthorizationUnavailable, "authorization unavailable")
	}
	if err != nil {
		slog.Error("alarms: bad check", "permission", permission, "err", err)
	}
	return ok && err == nil
}

func (s *Service) inboxRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/inbox", pInbox, func(c *call) {
		who, alarms := c.person(), c.may(pRead)
		kind, source, q := c.Query("kind"), c.Query("source"), strings.ToLower(c.Query("q"))
		onlyUnread, mine := c.Query("unread") == "true", c.Query("mine") == "true"
		if kind != "" && kind != "alarm" && kind != "message" {
			api.BadField("kind", "kind must be alarm or message")
		}
		if len(q) > 200 {
			api.BadField("q", "q must be at most 200 characters")
		}
		limit := 50
		if v := c.Query("limit"); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 1 || n > 100 {
				api.BadField("limit", "limit must be between 1 and 100")
			}
			limit = n
		}
		items, next, count := []InboxItem{}, "", 0
		c.read(func(t tx) {
			st := inboxState(t, who, c.Now)
			count = unread(t, who, st, alarms, c.Now)
			last, seen := "", 0
			eachItem(t, who, alarms && kind != "message", kind != "alarm", c.Query("before"), c.Now, func(it InboxItem) bool {
				if len(items) == limit || seen == inboxScan {
					next = last
					return false
				}
				seen, last = seen+1, it.sortKey
				it.Read = st.isRead(it.ID, it.At)
				if (onlyUnread && it.Read) || (mine && !it.ForMe) || (source != "" && it.Source != source) ||
					(q != "" && !strings.Contains(strings.ToLower(it.Title+"\n"+it.Detail), q)) {
					return true
				}
				items = append(items, it)
				return true
			})
		})
		c.Reply(200, map[string]any{"items": items, "next": next, "unread": count, "keep_days": int(inboxKeep / (24 * time.Hour))})
	})
	s.handle(mux, "POST /v1/inbox/read", pInbox, func(c *call) {
		who, alarms := c.person(), c.may(pRead)
		b := c.Object(false)
		read, all, ids := b.Bool("read", true), b.Bool("all", false), b.IDs("ids", 500)
		if all && !read {
			api.BadField("all", "all only marks as read")
		}
		if !all && len(ids) == 0 {
			api.Missing("ids", "ids or all is required")
		}
		upTo := c.Now
		if v := c.PastTime(b, "before", false); v != nil && v.Before(upTo) {
			upTo = *v
		}
		count := 0
		c.write(func(t tx) {
			st := inboxState(t, who, c.Now)
			if all {
				st.markAll(upTo)
			}
			for _, id := range ids {
				// An id that names nothing of the caller's is skipped: the item may have passed its retention.
				if at, item, ok := inboxFind(t, who, alarms, id); ok {
					st.mark(item, at, read)
				}
			}
			t.Put(kInbox, who, st)
			count = unread(t, who, st, alarms, c.Now)
		})
		c.Reply(200, map[string]any{"unread": count})
	})
	s.handle(mux, "POST /v1/inbox/messages", pInbox, func(c *call) {
		b := c.Object(false)
		m := Message{ID: *b.Text("id", 66, true), Owner: c.person(), Type: *b.OneOf("type", messageTypes, true), Title: *b.Text("title", 300, true),
			Detail: deref(b.Text("detail", 2000, false)), App: deref(b.Text("app", 63, false)), Href: deref(b.Text("href", 500, false)), At: c.Now}
		if !messageID.MatchString(m.ID) {
			api.BadField("id", "id must be m- and 8 to 64 lower-case letters, digits or dashes")
		}
		// Only a console path: "//host" and "/\host" are addresses of other sites to a browser.
		if m.Href != "" && (!strings.HasPrefix(m.Href, "/") || strings.HasPrefix(m.Href, "//") || strings.Contains(m.Href, `\`)) {
			api.BadField("href", "href must be a console path")
		}
		c.write(func(t tx) {
			var cur Message
			if t.Get(kMessages, m.ID, &cur) {
				if cur.Owner != m.Owner {
					api.Refuse(apierr.AlreadyExists, "the id is taken")
				}
				m = cur // Sent twice: the first one stands.
				return
			}
			t.Put(kMessages, m.ID, &m)
			var list []Message
			t.List(kMessages, docstore.Query{Where: map[string]string{"owner": m.Owner}}, &list)
			var old []string
			for i, x := range list {
				if i >= inboxMessages || c.Now.Sub(x.At) > inboxKeep {
					old = append(old, x.ID)
				}
			}
			t.Del(kMessages, old...)
		})
		c.Reply(201, messageItem(&m))
	})
}

// inboxFind resolves an item's id, or its key in the bell, to the item and its time.
func inboxFind(t tx, who string, alarms bool, id string) (time.Time, string, bool) {
	prefix, ref, keyed := strings.Cut(id, ":")
	if keyed {
		for dedup, bell := range bellKeys {
			if bell != prefix+":" {
				continue
			}
			var list []Alarm
			if !alarms {
				return time.Time{}, "", false
			}
			t.List(kAlarms, docstore.Query{Where: map[string]string{"dedup_key": dedup + ref}, Limit: 1}, &list)
			if len(list) == 0 {
				return time.Time{}, "", false
			}
			return list[0].RaisedAt, list[0].ID, true
		}
		if !slices.Contains([]string{"alarm", "app"}, prefix) {
			return time.Time{}, "", false
		}
		id = ref
	}
	var m Message
	if t.Get(kMessages, id, &m) {
		return m.At, m.ID, m.Owner == who
	}
	var a Alarm
	if alarms && t.Get(kAlarms, id, &a) {
		return a.RaisedAt, a.ID, true
	}
	return time.Time{}, "", false
}
