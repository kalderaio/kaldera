package assistant

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
)

// ownBlock is a view block of the caller's conversation, and its turn.
func (c *call) ownBlock() (TurnRow, viewBlock) {
	v := c.ownConversation(c.path("id"))
	id := c.path("block")
	for _, t := range must(c.s.Store.Turns(c.ctx(), v.ID)) {
		var blocks []json.RawMessage
		_ = json.Unmarshal(t.Blocks, &blocks)
		for _, raw := range blocks {
			var head struct{ Kind, ID string }
			if json.Unmarshal(raw, &head) != nil || head.ID != id {
				continue
			}
			var b viewBlock
			if !isViewKind(head.Kind) || json.Unmarshal(raw, &b) != nil {
				notFound("the block's data")
			}
			return t, b
		}
	}
	notFound("the block")
	panic("unreachable")
}

// viewSlots are the block's sources as its turn stored them, with their answer-time results when still kept.
func (c *call) viewSlots(t TurnRow, b viewBlock) ([]viewSlot, map[string]any) {
	recs, err := c.s.Store.ToolResults(c.ctx(), t.ID)
	if err != nil && !errors.Is(err, ErrNotFound) {
		storeFailed(err)
	}
	var view viewRecord
	byCall := map[string]toolRecord{}
	for _, r := range recs {
		byCall[r.Call] = r
		if r.Route == viewRoute(b.ID) {
			_ = json.Unmarshal(r.Data, &view)
		}
	}
	if len(view.Slots) == 0 {
		notFound("the block's query")
	}
	stored := map[string]any{}
	for _, s := range view.Slots {
		raw := s.Result
		if len(raw) == 0 {
			raw = byCall[s.Call].Data
		}
		v, err := decodeJSON(raw)
		if len(raw) == 0 || err != nil {
			return view.Slots, nil
		}
		stored[s.Slot] = v
	}
	return view.Slots, stored
}

// rerun reads the block's sources again with the caller's delegated token: their rights now, coordinates as their
// rights give them, deny-listed fields dropped.
func (c *call) rerun(slots []viewSlot) map[string]any {
	if c.s.Delegator == nil {
		fail(http.StatusBadGateway, "", "the assistant cannot read the platform here")
	}
	token := c.delegate(time.Minute)
	ex := c.s.Executor
	if t, ok := ex.(*Tools); ok {
		ex = t.turn(egressPolicy{Decimals: -1}, newID("k"), nil)
	}
	if ex == nil {
		ex = NoTools{}
	}
	out := map[string]any{}
	for _, s := range slots {
		res := ex.Execute(c.ctx(), token, Call{ID: newID("r"), Tool: ToolDef{Name: s.Tool, Stage: "read"}, Input: marshal(s.Input)})
		if !res.OK {
			switch res.Status {
			case http.StatusUnauthorized, http.StatusForbidden:
				fail(http.StatusForbidden, "", "you may no longer read this view's data")
			case http.StatusNotFound:
				notFound("the view's data")
			}
			fail(http.StatusBadGateway, "", "a service the view reads did not answer")
		}
		v, err := decodeJSON(res.Data)
		if err != nil {
			fail(http.StatusBadGateway, "", "a service the view reads did not answer")
		}
		out[s.Slot] = v
	}
	return out
}

type blockDataOut struct {
	blockRows
	Hash         string     `json:"hash"`
	ChangedSince *time.Time `json:"changed_since"`
	Stored       *blockRows `json:"stored"`
}

func (c *call) blockData() {
	t, b := c.ownBlock()
	slots, stored := c.viewSlots(t, b)
	now := c.rerun(slots)
	decimals := c.s.settings().Egress.CoordinateDecimals
	cur, err := b.build(c.s.Catalogue, now, viewLimits)
	if err != nil {
		fail(http.StatusBadGateway, "", "the view's data no longer has the shape it was answered with")
	}
	out := blockDataOut{blockRows: cur, Hash: rowsHash(cur, decimals)}
	if out.Hash != b.Hash {
		at := t.CreatedAt
		if t.FinishedAt != nil {
			at = *t.FinishedAt
		}
		out.ChangedSince = &at
		if stored != nil {
			if then, err := b.build(c.s.Catalogue, stored, viewLimits); err == nil {
				out.Stored = &then
			}
		}
	}
	c.reply(http.StatusOK, out)
}

func (c *call) exportBlock() {
	t, b := c.ownBlock()
	slots, _ := c.viewSlots(t, b)
	rows, err := b.build(c.s.Catalogue, c.rerun(slots), csvLimits)
	if err != nil {
		fail(http.StatusBadGateway, "", "the view's data no longer has the shape it was answered with")
	}
	body, n := blockCSV(b, rows, c.s.Catalogue.Deny)
	c.audit("export block", conversationName(t.Conversation), "block", b.ID, "rows", n)
	c.w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	c.w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s.csv"`, fileName(b.Title)))
	c.w.WriteHeader(http.StatusOK)
	_, _ = c.w.Write(body)
}

var unsafeName = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

func fileName(title string) string {
	s := strings.Trim(unsafeName.ReplaceAllString(title, "-"), "-.")
	if len(s) > 80 {
		s = s[:80]
	}
	if s == "" {
		return "view"
	}
	return s
}

type csvColumn struct{ key, head string }

// blockCSV writes the view's rows with the view's own headings; a deny-listed key never becomes a column, and a cell
// a spreadsheet would run as a formula is quoted as text.
func blockCSV(b viewBlock, r blockRows, deny []string) ([]byte, int) {
	head := func(label, unit string) string {
		if unit != "" {
			return label + " (" + unit + ")"
		}
		return label
	}
	var cols []csvColumn
	var rows []map[string]any
	switch b.Kind {
	case "table":
		for _, c := range b.Columns {
			cols = append(cols, csvColumn{c.Key, head(c.Label, c.Unit)})
		}
		rows = r.Data
	case "chart":
		cols = append(cols, csvColumn{b.X, b.X})
		for _, s := range b.Series {
			cols = append(cols, csvColumn{s.Key, head(s.Label, s.Unit)})
		}
		rows = r.Data
	case "event_list":
		rows = r.Data
		cols = keyColumns(rows, []string{"id", "time"})
	case "map":
		for i, l := range r.Layers {
			name := b.Layers[i].Label
			if name == "" {
				name = b.Layers[i].Layer
			}
			for _, row := range l {
				m := map[string]any{"layer": name}
				for k, v := range row {
					m[k] = v
				}
				rows = append(rows, m)
			}
		}
		cols = keyColumns(rows, []string{"layer", "lat", "lon"})
	}
	cols = slices.DeleteFunc(cols, func(c csvColumn) bool { return denied(c.key[strings.LastIndexByte(c.key, '.')+1:], deny) })
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	line := make([]string, len(cols))
	for i, c := range cols {
		line[i] = safeCell(c.head)
	}
	_ = w.Write(line)
	for _, row := range rows {
		for i, c := range cols {
			line[i] = cellText(row[c.key])
		}
		_ = w.Write(line)
	}
	w.Flush()
	return buf.Bytes(), len(rows)
}

func keyColumns(rows []map[string]any, first []string) []csvColumn {
	seen := map[string]bool{}
	var rest []string
	for _, r := range rows {
		for k := range r {
			if !seen[k] && !slices.Contains(first, k) {
				seen[k] = true
				rest = append(rest, k)
			}
		}
	}
	slices.Sort(rest)
	var out []csvColumn
	for _, k := range append(slices.Clone(first), rest...) {
		out = append(out, csvColumn{k, k})
	}
	return out
}

func cellText(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return safeCell(x)
	case json.Number:
		return x.String()
	default:
		return fmt.Sprint(x)
	}
}

func safeCell(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}
