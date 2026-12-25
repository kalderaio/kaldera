package assistant

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

// View blocks: tables, charts, event lists and maps whose every value comes from a tool result of the turn or from
// an allowlisted query, never from the model.

const (
	maxViewBlocks  = 6
	maxTableRows   = 200
	maxMapRows     = 500
	maxMarkers     = 200
	maxChartPoints = 2000
	maxCSVRows     = 5000
	maxBlockBytes  = 1 << 20
)

// blockLimits are how many rows a view keeps: the answer's and the data route's, or the CSV's.
type blockLimits struct {
	Rows   int
	Map    int
	Points int
}

var (
	viewLimits = blockLimits{Rows: maxTableRows, Map: maxMapRows, Points: maxChartPoints}
	csvLimits  = blockLimits{Rows: maxCSVRows, Map: maxCSVRows, Points: maxCSVRows}
)

type blockRows struct {
	Data      []map[string]any   `json:"data"`
	Markers   []map[string]any   `json:"markers,omitempty"`
	Layers    [][]map[string]any `json:"layers,omitempty"`
	Total     int                `json:"total"`
	Truncated bool               `json:"truncated"`
}

type blockSource struct {
	From *struct {
		ToolCall string   `json:"tool_call"`
		Select   []string `json:"select"`
	} `json:"from,omitempty"`
	Query *struct {
		Op     string `json:"op"`
		Params []struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		} `json:"params"`
		Select []string `json:"select,omitempty"`
	} `json:"query,omitempty"`
}

type viewColumn struct {
	Key    string `json:"key"`
	Label  string `json:"label"`
	Unit   string `json:"unit,omitempty"`
	Format string `json:"format,omitempty"`
}

type viewSeries struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Unit  string `json:"unit,omitempty"`
	Axis  string `json:"axis,omitempty"`
}

type viewLayer struct {
	Layer string       `json:"layer"`
	Label string       `json:"label,omitempty"`
	Data  *blockSource `json:"data"`
}

// viewBlock is a table, chart, event list or map block as stored.
type viewBlock struct {
	Kind    string       `json:"kind"`
	ID      string       `json:"id"`
	Title   string       `json:"title"`
	Columns []viewColumn `json:"columns,omitempty"`
	Chart   string       `json:"chart,omitempty"`
	X       string       `json:"x,omitempty"`
	Series  []viewSeries `json:"series,omitempty"`
	Data    *blockSource `json:"data,omitempty"`
	Markers *blockSource `json:"markers,omitempty"`
	Layers  []viewLayer  `json:"layers,omitempty"`
	Summary string       `json:"summary,omitempty"`
	Hash    string       `json:"hash,omitempty"`
	Open    string       `json:"open,omitempty"`
}

var viewKinds = map[string]string{"TableBlock": "table", "ChartBlock": "chart", "EventListBlock": "event_list", "MapBlock": "map"}

func isViewKind(k string) bool {
	for _, v := range viewKinds {
		if v == k {
			return true
		}
	}
	return false
}

// viewSlot is one data source of a block, as kept with the turn: the read it re-runs, and where its answer-time
// result is (a call of the turn, or the query's own result).
type viewSlot struct {
	Slot   string          `json:"slot"`
	Tool   string          `json:"tool"`
	Input  map[string]any  `json:"input"`
	Select []string        `json:"select,omitempty"`
	Call   string          `json:"call,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
}

// viewRecord is what a view call stores as its result.
type viewRecord struct {
	Block string     `json:"block"`
	Slots []viewSlot `json:"slots"`
}

func viewRoute(block string) string { return "block " + block }

// viewError is told to the model so it can correct the view.
type viewError struct{ msg string }

func (e *viewError) Error() string { return e.msg }

func refuseView(format string, a ...any) error { return &viewError{fmt.Sprintf(format, a...)} }

// seenResult is a read of the turn as the views may select from it, with the input that re-runs it.
type seenResult struct {
	tool  string
	input map[string]any
	data  any
}

// viewPlacer answers the show_* tools in a turn and hands every other call on, remembering each result for the views.
type viewPlacer struct {
	next     Executor
	tl       *turnTools
	s        *Service
	turn     TurnRow
	emit     emitter
	offered  map[string]ToolDef
	decimals int
	others   func() int

	mu      sync.Mutex
	seen    map[string]seenResult
	numbers []float64
	made    []json.RawMessage
}

func (s *Service) views(next Executor, tl *turnTools, turn TurnRow, tools []ToolDef, set Settings, emit emitter) *viewPlacer {
	v := &viewPlacer{next: next, tl: tl, s: s, turn: turn, emit: emit, offered: map[string]ToolDef{}, decimals: set.Egress.CoordinateDecimals,
		seen: map[string]seenResult{}}
	for _, t := range tools {
		v.offered[t.Name] = t
	}
	return v
}

func (v *viewPlacer) Execute(ctx context.Context, token string, c Call) Result {
	if c.Tool.Stage == "view" {
		return v.place(ctx, token, c)
	}
	res := v.next.Execute(ctx, token, c)
	if !res.OK || len(res.Data) == 0 {
		return res
	}
	data, err := decodeJSON(res.Data)
	if err != nil {
		return res
	}
	input := map[string]any{}
	if d, err := decodeJSON(c.Input); err == nil {
		if m, ok := d.(map[string]any); ok {
			input = m
		}
	}
	if v.tl != nil && v.tl.names != nil {
		v.tl.names.revealValue(input)
	}
	var nums []float64
	collectNumbers(data, &nums)
	if content, err := decodeJSON([]byte(res.Content)); err == nil {
		collectNumbers(content, &nums)
	}
	v.mu.Lock()
	v.seen[c.ID] = seenResult{tool: c.Tool.Name, input: input, data: data}
	v.numbers = append(v.numbers, nums...)
	v.mu.Unlock()
	return res
}

// count is how many views the turn placed.
func (v *viewPlacer) count() int {
	v.mu.Lock()
	defer v.mu.Unlock()
	return len(v.made)
}

// blocks adds the turn's views after the answer's text.
func (v *viewPlacer) blocks(blocks json.RawMessage) json.RawMessage {
	v.mu.Lock()
	defer v.mu.Unlock()
	if len(v.made) == 0 {
		return blocks
	}
	var all []any
	_ = json.Unmarshal(blocks, &all)
	for _, b := range v.made {
		all = append(all, b)
	}
	return marshal(all)
}

func (v *viewPlacer) place(ctx context.Context, token string, c Call) Result {
	refuse := func(err error) Result {
		var ve *viewError
		if errors.As(err, &ve) {
			return Result{Content: errorContent(ve.msg)}
		}
		return Result{Content: errorContent("the view could not be made")}
	}
	view, ok := v.s.Catalogue.view(c.Tool.Name)
	if !ok {
		return refuse(refuseView("no such view"))
	}
	var input any
	if err := json.Unmarshal(c.Input, &input); err != nil {
		return refuse(refuseView("the input must be a JSON object"))
	}
	var schema any
	_ = json.Unmarshal(view.InputSchema, &schema)
	if err := checkValue(schema, input, ""); err != nil {
		return refuse(refuseView("%s", strings.ReplaceAll(err.Error(), "of this draft", "of this view")))
	}
	if v.tl != nil && v.tl.names != nil {
		input = v.tl.names.revealValue(input)
	}
	var b viewBlock
	if err := json.Unmarshal(marshal(input), &b); err != nil {
		return refuse(refuseView("the input does not fit the view"))
	}
	b.Kind = viewKinds[view.Block]
	if err := b.checkCounts(); err != nil {
		return refuse(err)
	}
	v.mu.Lock()
	n := len(v.made)
	v.mu.Unlock()
	others := 0
	if v.others != nil {
		others = v.others()
	}
	if n+others >= maxViewBlocks {
		return refuse(refuseView("an answer holds at most %d views and drafts", maxViewBlocks))
	}
	b.ID = newID("b")

	slots, data, err := v.resolve(ctx, token, c.ID, &b)
	if err != nil {
		return refuse(err)
	}
	rows, err := b.build(v.s.Catalogue, data, viewLimits)
	if err != nil {
		return refuse(err)
	}
	if b.Summary != "" {
		v.mu.Lock()
		pool := append([]float64{float64(rows.Total), float64(len(rows.Data))}, v.numbers...)
		v.mu.Unlock()
		if bad := untraced(b.Summary, pool); bad != "" {
			return refuse(refuseView("the summary's %s is not in any tool result of this turn; write numbers only as the tools gave them", bad))
		}
	}
	if len(marshal(rows)) > maxBlockBytes {
		return refuse(refuseView("the view is too large; select fewer fields or a shorter window"))
	}
	b.Hash = rowsHash(rows, v.decimals)
	b.Open = openRoute(v.s.Catalogue, slots)
	block := marshal(b)

	v.mu.Lock()
	if len(v.made)+others >= maxViewBlocks {
		v.mu.Unlock()
		return refuse(refuseView("an answer holds at most %d views and drafts", maxViewBlocks))
	}
	v.made = append(v.made, block)
	v.mu.Unlock()
	v.emit("block", map[string]any{"block": json.RawMessage(block), "rows": rows})
	reply := map[string]any{"block": b.ID, "rows": len(rows.Data), "total": rows.Total,
		"shown": "The person sees this view with the platform's values. Do not repeat its numbers unless a tool gave them."}
	if b.Kind == "map" {
		reply["rows"] = layerCount(rows)
	}
	return Result{OK: true, Route: viewRoute(b.ID), Data: marshal(viewRecord{Block: b.ID, Slots: slots}), Content: string(marshal(reply))}
}

func layerCount(r blockRows) int {
	n := 0
	for _, l := range r.Layers {
		n += len(l)
	}
	return n
}

// checkCounts holds the view to the contract's limits, which the tool schema only describes.
func (b *viewBlock) checkCounts() error {
	switch {
	case strings.TrimSpace(b.Title) == "":
		return refuseView("title is required")
	case b.Kind == "table" && (len(b.Columns) < 1 || len(b.Columns) > 12):
		return refuseView("a table has 1 to 12 columns")
	case b.Kind == "chart" && (len(b.Series) < 1 || len(b.Series) > 8):
		return refuseView("a chart has 1 to 8 series")
	case b.Kind == "chart" && strings.TrimSpace(b.Summary) == "":
		return refuseView("a chart needs a summary for people who cannot see it")
	case b.Kind == "map" && (len(b.Layers) < 1 || len(b.Layers) > 4):
		return refuseView("a map has 1 to 4 layers")
	}
	for _, s := range b.sources() {
		if s.src == nil {
			return refuseView("%s needs data", s.slot)
		}
		sel := []string{}
		if s.src.From != nil {
			sel = s.src.From.Select
			if len(sel) == 0 {
				return refuseView("%s selects nothing", s.slot)
			}
		}
		if s.src.Query != nil {
			sel = s.src.Query.Select
			if len(s.src.Query.Params) > 16 {
				return refuseView("%s has more than 16 parameters", s.slot)
			}
		}
		if len(sel) > 16 {
			return refuseView("%s selects more than 16 pointers", s.slot)
		}
	}
	return nil
}

type namedSource struct {
	slot string
	src  *blockSource
}

func (b *viewBlock) sources() []namedSource {
	if b.Kind == "map" {
		out := make([]namedSource, len(b.Layers))
		for i, l := range b.Layers {
			out[i] = namedSource{fmt.Sprintf("layers/%d", i), l.Data}
		}
		return out
	}
	out := []namedSource{{"data", b.Data}}
	if b.Kind == "chart" && b.Markers != nil {
		out = append(out, namedSource{"markers", b.Markers})
	}
	return out
}

// resolve finds each source's result: a read of this turn, or the allowlisted query run now with the turn's token.
func (v *viewPlacer) resolve(ctx context.Context, token, call string, b *viewBlock) ([]viewSlot, map[string]any, error) {
	var slots []viewSlot
	data := map[string]any{}
	for _, s := range b.sources() {
		slot := viewSlot{Slot: s.slot}
		switch {
		case s.src.From != nil:
			v.mu.Lock()
			r, ok := v.seen[s.src.From.ToolCall]
			v.mu.Unlock()
			if !ok {
				return nil, nil, refuseView("%s: %s is not a finished read of this turn; read the data first, then show it", s.slot, s.src.From.ToolCall)
			}
			slot.Tool, slot.Input, slot.Select, slot.Call = r.tool, r.input, s.src.From.Select, s.src.From.ToolCall
			data[s.slot] = r.data
		case s.src.Query != nil:
			q := s.src.Query
			t, ok := v.s.Catalogue.toolByOp(q.Op)
			if !ok {
				return nil, nil, refuseView("%s: %s is not an allowlisted read", s.slot, q.Op)
			}
			if _, ok := v.offered[t.Name]; !ok {
				return nil, nil, refuseView("%s: %s is not available to this person here", s.slot, q.Op)
			}
			input, err := queryInput(t, q.Params)
			if err != nil {
				return nil, nil, refuseView("%s: %s", s.slot, err.Error())
			}
			if v.tl != nil && v.tl.names != nil {
				v.tl.names.revealValue(input)
			}
			res := v.next.Execute(ctx, token, Call{ID: call + "/" + s.slot, Tool: ToolDef{Name: t.Name, Stage: "read", InputSchema: t.InputSchema, Op: t.Op},
				Input: marshal(input)})
			if !res.OK {
				var e struct {
					Error string `json:"error"`
				}
				_ = json.Unmarshal([]byte(res.Content), &e)
				return nil, nil, refuseView("%s: the query failed: %s", s.slot, cmpOr(e.Error, "no answer"))
			}
			got, err := decodeJSON(res.Data)
			if err != nil {
				return nil, nil, refuseView("%s: the query gave nothing to show", s.slot)
			}
			var nums []float64
			collectNumbers(got, &nums)
			v.mu.Lock()
			v.numbers = append(v.numbers, nums...)
			v.mu.Unlock()
			slot.Tool, slot.Input, slot.Select, slot.Result = t.Name, input, q.Select, res.Data
			data[s.slot] = got
		default:
			return nil, nil, refuseView("%s needs from or query", s.slot)
		}
		slots = append(slots, slot)
	}
	return slots, data, nil
}

func (c *Catalogue) toolByOp(op string) (*Tool, bool) {
	for i := range c.Tools {
		if c.Tools[i].Op == op {
			return &c.Tools[i], true
		}
	}
	return nil, false
}

// queryInput turns a query's name/value pairs into the tool's input, typed by its schema and checked against it.
func queryInput(t *Tool, params []struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}) (map[string]any, error) {
	var s struct {
		Properties map[string]struct {
			Type any `json:"type"`
		} `json:"properties"`
	}
	_ = json.Unmarshal(t.InputSchema, &s)
	in := map[string]any{}
	for _, p := range params {
		prop, ok := s.Properties[p.Name]
		if !ok {
			return nil, fmt.Errorf("%s is not a parameter of %s", p.Name, t.Op)
		}
		typ, _ := prop.Type.(string)
		switch typ {
		case "integer", "number":
			f, err := strconv.ParseFloat(p.Value, 64)
			if err != nil {
				return nil, fmt.Errorf("%s must be a number", p.Name)
			}
			in[p.Name] = f
		case "boolean":
			bv, err := strconv.ParseBool(p.Value)
			if err != nil {
				return nil, fmt.Errorf("%s must be true or false", p.Name)
			}
			in[p.Name] = bv
		case "array":
			arr, _ := in[p.Name].([]any)
			in[p.Name] = append(arr, p.Value)
		default:
			in[p.Name] = p.Value
		}
	}
	if err := checkInput(t.InputSchema, marshal(in)); err != nil {
		return nil, err
	}
	return in, nil
}

// openRoute is the console route of the block's first source: the page showing the same view.
func openRoute(c *Catalogue, slots []viewSlot) string {
	for _, s := range slots {
		tool, input := s.Tool, s.Input
		switch tool {
		case "series_stats":
			sids, _ := input["sids"].([]any)
			if len(sids) == 0 {
				continue
			}
			tool, input = "fdsnws_get_series", map[string]any{"sid": sids[0], "start": input["start"], "end": input["end"]}
		case "period_digest":
			tool = "events_get_seismicity"
		}
		t, ok := c.tool(tool)
		if !ok {
			continue
		}
		if href, ok := fillCite(t.Cite, input, nil); ok {
			return href
		}
	}
	return ""
}

// The rows: selections expanded, keyed, checked against what the view names, and limited.

type cell struct {
	idx []int
	v   any
}

func expand(v any, parts []string, idx []int, out *[]cell) {
	if len(parts) == 0 {
		*out = append(*out, cell{slices.Clone(idx), v})
		return
	}
	p := parts[0]
	if p == "*" {
		switch x := v.(type) {
		case []any:
			for i, e := range x {
				expand(e, parts[1:], append(idx, i), out)
			}
		case map[string]any:
			for i, k := range slices.Sorted(mapKeys(x)) {
				expand(x[k], parts[1:], append(idx, i), out)
			}
		}
		return
	}
	switch x := v.(type) {
	case map[string]any:
		if e, ok := x[p]; ok {
			expand(e, parts[1:], idx, out)
		}
	case []any:
		if i, err := strconv.Atoi(p); err == nil && i >= 0 && i < len(x) {
			expand(x[i], parts[1:], idx, out)
		}
	}
}

func mapKeys(m map[string]any) func(func(string) bool) {
	return func(yield func(string) bool) {
		for k := range m {
			if !yield(k) {
				return
			}
		}
	}
}

// pointerName is a pointer's last segment that is not *.
func pointerName(p string) string {
	parts := splitPointer(p)
	for i := len(parts) - 1; i >= 0; i-- {
		if parts[i] != "*" {
			return parts[i]
		}
	}
	return ""
}

func idxKey(idx []int) string {
	var b strings.Builder
	for _, i := range idx {
		b.WriteString(strconv.Itoa(i))
		b.WriteByte('.')
	}
	return b.String()
}

// defaultSelect is what a query without select shows: the op's listed items, a series' points, or the whole result.
func defaultSelect(c *Catalogue, tool string, v any) []string {
	if t, ok := c.tool(tool); ok && t.Items != "" {
		return []string{t.Items + "/*"}
	}
	if _, ok := v.([]any); ok {
		return []string{"/*"}
	}
	if m, ok := v.(map[string]any); ok {
		if _, ok := m["points"].([]any); ok {
			return []string{"/points/*"}
		}
	}
	return []string{""}
}

// selectRows zips the selected pointers into rows by their * positions; a pointer with fewer * repeats across the
// rows below it, and an object selected whole gives its fields. It returns the rows and each pointer's row key.
func selectRows(v any, pointers []string) ([]map[string]any, map[string]string, error) {
	type sel struct {
		cells []cell
		stars int
		key   string
	}
	names := map[string]int{}
	for _, p := range pointers {
		names[pointerName(p)]++
	}
	sels := make([]sel, len(pointers))
	keys := map[string]string{}
	depth := 0
	for i, p := range pointers {
		parts := splitPointer(p)
		stars := 0
		for _, s := range parts {
			if s == "*" {
				stars++
			}
		}
		var cells []cell
		expand(v, parts, nil, &cells)
		if len(cells) == 0 {
			return nil, nil, refuseView("%q selects nothing in the result", p)
		}
		key := pointerName(p)
		if names[key] > 1 {
			key = p
		}
		sels[i] = sel{cells, stars, key}
		keys[p] = key
		depth = max(depth, stars)
	}
	type row struct {
		idx []int
		m   map[string]any
	}
	byKey := map[string]*row{}
	var order []*row
	for _, s := range sels {
		if s.stars != depth {
			continue
		}
		for _, c := range s.cells {
			k := idxKey(c.idx)
			if byKey[k] == nil {
				r := &row{idx: c.idx, m: map[string]any{}}
				byKey[k] = r
				order = append(order, r)
			}
		}
	}
	sort.SliceStable(order, func(i, j int) bool { return slices.Compare(order[i].idx, order[j].idx) < 0 })
	for _, s := range sels {
		at := map[string]any{}
		for _, c := range s.cells {
			at[idxKey(c.idx)] = c.v
		}
		for _, r := range order {
			val, ok := at[idxKey(r.idx[:s.stars])]
			if !ok {
				continue
			}
			if obj, isObj := val.(map[string]any); isObj {
				flatten(r.m, "", obj, 0)
				continue
			}
			if _, isArr := val.([]any); isArr {
				continue
			}
			r.m[s.key] = val
		}
	}
	rows := make([]map[string]any, len(order))
	for i, r := range order {
		rows[i] = r.m
	}
	return rows, keys, nil
}

// flatten puts an object's scalar fields in a row, nested ones as a.b, two levels deep; arrays are left out.
func flatten(row map[string]any, prefix string, obj map[string]any, depth int) {
	for k, e := range obj {
		switch x := e.(type) {
		case map[string]any:
			if depth < 1 {
				flatten(row, prefix+k+".", x, depth+1)
			}
		case []any:
		default:
			row[prefix+k] = x
		}
	}
}

// build turns the sources' results into the view's rows. Every key the view names must be in the rows, which hold
// only platform values; the view's keys are rewritten to the rows' keys.
func (b *viewBlock) build(c *Catalogue, data map[string]any, lim blockLimits) (blockRows, error) {
	out := blockRows{Data: []map[string]any{}}
	rowsOf := func(slot string, sel []string, tool string) ([]map[string]any, map[string]string, error) {
		v := data[slot]
		if len(sel) == 0 {
			sel = defaultSelect(c, tool, v)
		}
		rows, keys, err := selectRows(v, sel)
		if err != nil {
			return nil, nil, refuseView("%s: %s", slot, err.Error())
		}
		return rows, keys, nil
	}
	switch b.Kind {
	case "map":
		for i, l := range b.Layers {
			rows, _, err := rowsOf(fmt.Sprintf("layers/%d", i), sourceSelect(l.Data), sourceTool(c, l.Data))
			if err != nil {
				return out, err
			}
			placed := positions(rows)
			if len(placed) == 0 {
				return out, refuseView("layers/%d: no row has a latitude and longitude", i)
			}
			out.Total += len(placed)
			if len(placed) > lim.Map {
				placed, out.Truncated = placed[:lim.Map], true
			}
			out.Layers = append(out.Layers, placed)
		}
		return out, nil
	}
	rows, keys, err := rowsOf("data", sourceSelect(b.Data), sourceTool(c, b.Data))
	if err != nil {
		return out, err
	}
	out.Total = len(rows)
	switch b.Kind {
	case "table":
		var want []string
		for i := range b.Columns {
			k, err := rowKey(b.Columns[i].Key, rows, keys)
			if err != nil {
				return out, err
			}
			b.Columns[i].Key = k
			want = append(want, k)
			if err := checkFormat(rows, k, b.Columns[i].Format); err != nil {
				return out, err
			}
		}
		rows = keep(rows, want)
		if len(rows) > lim.Rows {
			rows, out.Truncated = rows[:lim.Rows], true
		}
	case "event_list":
		for _, k := range []string{"id", "time"} {
			if _, err := rowKey(k, rows, keys); err != nil {
				return out, refuseView("an event list's rows need id and time: select the events whole, such as /events/*")
			}
		}
		if len(rows) > lim.Rows {
			rows, out.Truncated = rows[:lim.Rows], true
		}
	case "chart":
		rows, err = b.chartRows(rows, keys, data)
		if err != nil {
			return out, err
		}
		if b.Chart == "bar" {
			if len(rows) > lim.Rows {
				rows, out.Truncated = rows[:lim.Rows], true
			}
		} else if len(rows) > lim.Points {
			rows, out.Truncated = decimate(rows, b.seriesKeys(), lim.Points, b.Chart == "spectrogram"), true
		}
		if b.Markers != nil {
			m, _, err := rowsOf("markers", sourceSelect(b.Markers), sourceTool(c, b.Markers))
			if err != nil {
				return out, err
			}
			out.Markers = markerRows(m)
			if len(out.Markers) == 0 {
				return out, refuseView("markers: no row has a time")
			}
			if len(out.Markers) > maxMarkers {
				out.Markers, out.Truncated = out.Markers[:maxMarkers], true
			}
		}
	}
	out.Data = rows
	return out, nil
}

func sourceSelect(s *blockSource) []string {
	switch {
	case s == nil:
		return nil
	case s.From != nil:
		return s.From.Select
	case s.Query != nil:
		return s.Query.Select
	}
	return nil
}

func sourceTool(c *Catalogue, s *blockSource) string {
	if s != nil && s.Query != nil {
		if t, ok := c.toolByOp(s.Query.Op); ok {
			return t.Name
		}
	}
	return ""
}

// rowKey is the rows' key for what the view names: a row key, or a selected pointer.
func rowKey(name string, rows []map[string]any, keys map[string]string) (string, error) {
	if k, ok := keys[name]; ok {
		name = k
	} else {
		for p, k := range keys {
			if pointerName(p) == name {
				name = k
				break
			}
		}
	}
	for _, r := range rows {
		if r[name] != nil {
			return name, nil
		}
	}
	return "", refuseView("%q has no values in the selected result; name only keys the selection gives", name)
}

func keep(rows []map[string]any, keys []string) []map[string]any {
	out := make([]map[string]any, len(rows))
	for i, r := range rows {
		m := make(map[string]any, len(keys))
		for _, k := range keys {
			if v, ok := r[k]; ok {
				m[k] = v
			}
		}
		out[i] = m
	}
	return out
}

func checkFormat(rows []map[string]any, key, format string) error {
	for _, r := range rows {
		v := r[key]
		if v == nil {
			continue
		}
		switch format {
		case "number":
			if _, ok := number(v); !ok {
				return refuseView("%q is not numeric in the result", key)
			}
		case "time":
			if _, ok := timeOf(v); !ok {
				return refuseView("%q is not a time in the result", key)
			}
		}
	}
	return nil
}

func timeOf(v any) (time.Time, bool) {
	s, ok := v.(string)
	if !ok {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	return t, err == nil
}

func (b *viewBlock) seriesKeys() []string {
	out := make([]string, len(b.Series))
	for i, s := range b.Series {
		out[i] = s.Key
	}
	return out
}

// chartRows checks the chart's x and series against the rows and keeps only them. An envelope without x gets its
// bucket times from the result's start and bucket_ms.
func (b *viewBlock) chartRows(rows []map[string]any, keys map[string]string, data map[string]any) ([]map[string]any, error) {
	if b.Chart == "envelope" && b.X == "" {
		env, _ := data["data"].(map[string]any)
		start, okS := parseTime(env["start"])
		bucket, okB := number(env["bucket_ms"])
		if !okS || !okB || bucket <= 0 {
			return nil, refuseView("an envelope chart without x selects from an envelope result (start and bucket_ms)")
		}
		for i, r := range rows {
			r["t"] = start.Add(time.Duration(float64(i)*bucket) * time.Millisecond).UTC().Format(time.RFC3339Nano)
		}
		b.X = "t"
	}
	if b.X == "" {
		return nil, refuseView("x is required: the key of the x values")
	}
	x, err := rowKey(b.X, rows, keys)
	if err != nil {
		return nil, err
	}
	b.X = x
	want := []string{x}
	for i := range b.Series {
		k, err := rowKey(b.Series[i].Key, rows, keys)
		if err != nil {
			return nil, err
		}
		if err := checkFormat(rows, k, "number"); err != nil {
			return nil, err
		}
		b.Series[i].Key = k
		want = append(want, k)
	}
	switch b.Chart {
	case "time_series", "envelope", "spectrogram":
		if err := checkFormat(rows, x, "time"); err != nil {
			return nil, err
		}
	case "scatter":
		if err := checkFormat(rows, x, "number"); err != nil {
			return nil, err
		}
	}
	rows = keep(rows, want)
	if b.Chart != "bar" {
		sort.SliceStable(rows, func(i, j int) bool { return lessX(rows[i][x], rows[j][x]) })
	}
	return rows, nil
}

func lessX(a, b any) bool {
	if ta, ok := timeOf(a); ok {
		if tb, ok := timeOf(b); ok {
			return ta.Before(tb)
		}
	}
	fa, okA := number(a)
	fb, okB := number(b)
	if okA && okB {
		return fa < fb
	}
	return okA && !okB
}

// decimate keeps at most n rows: in each bucket the rows holding a series' least and greatest value, so peaks stay;
// a spectrogram keeps every k-th row.
func decimate(rows []map[string]any, series []string, n int, stride bool) []map[string]any {
	if len(rows) <= n {
		return rows
	}
	if stride || len(series) == 0 {
		k := int(math.Ceil(float64(len(rows)) / float64(n)))
		var out []map[string]any
		for i := 0; i < len(rows); i += k {
			out = append(out, rows[i])
		}
		return out
	}
	buckets := max(n/(2*len(series)), 1)
	size := int(math.Ceil(float64(len(rows)) / float64(buckets)))
	var out []map[string]any
	for lo := 0; lo < len(rows); lo += size {
		hi := min(lo+size, len(rows))
		pick := map[int]bool{}
		for _, s := range series {
			minI, maxI := -1, -1
			var minV, maxV float64
			for i := lo; i < hi; i++ {
				f, ok := number(rows[i][s])
				if !ok {
					continue
				}
				if minI < 0 || f < minV {
					minI, minV = i, f
				}
				if maxI < 0 || f > maxV {
					maxI, maxV = i, f
				}
			}
			if minI >= 0 {
				pick[minI], pick[maxI] = true, true
			}
		}
		for _, i := range slices.Sorted(intKeys(pick)) {
			if len(out) < n {
				out = append(out, rows[i])
			}
		}
	}
	return out
}

func intKeys(m map[int]bool) func(func(int) bool) {
	return func(yield func(int) bool) {
		for k := range m {
			if !yield(k) {
				return
			}
		}
	}
}

var (
	latKeys = []string{"lat", "latitude", "origin.latitude", "location.lat", "location.latitude"}
	lonKeys = []string{"lon", "lng", "longitude", "origin.longitude", "location.lon", "location.lng", "location.longitude"}
)

// positions keeps the rows with a position, as lat and lon.
func positions(rows []map[string]any) []map[string]any {
	var out []map[string]any
	for _, r := range rows {
		lat, okLat := firstNumber(r, latKeys)
		lon, okLon := firstNumber(r, lonKeys)
		if !okLat || !okLon || math.Abs(lat) > 90 || math.Abs(lon) > 180 {
			continue
		}
		m := map[string]any{}
		for k, v := range r {
			if !slices.Contains(latKeys, k) && !slices.Contains(lonKeys, k) {
				m[k] = v
			}
		}
		m["lat"], m["lon"] = r[firstKey(r, latKeys)], r[firstKey(r, lonKeys)]
		out = append(out, m)
	}
	return out
}

func firstKey(r map[string]any, keys []string) string {
	for _, k := range keys {
		if _, ok := number(r[k]); ok {
			return k
		}
	}
	return ""
}

func firstNumber(r map[string]any, keys []string) (float64, bool) {
	if k := firstKey(r, keys); k != "" {
		return number(r[k])
	}
	return 0, false
}

// markerRows are a chart's markers: a time as t and a label when the row has one.
func markerRows(rows []map[string]any) []map[string]any {
	var out []map[string]any
	for _, r := range rows {
		var t any
		for _, k := range []string{"t", "time", "origin_time", "start"} {
			if _, ok := timeOf(r[k]); ok {
				t = r[k]
				break
			}
		}
		if t == nil {
			continue
		}
		m := map[string]any{"t": t}
		for _, k := range []string{"label", "type", "code", "name"} {
			if s, ok := r[k].(string); ok && s != "" {
				m["label"] = s
				break
			}
		}
		if id, ok := r["id"].(string); ok {
			m["id"] = id
		}
		out = append(out, m)
	}
	return out
}

// rowsHash is the rows' digest, with coordinates rounded as the site rounds them for a model, so a re-run with the
// person's precise rights matches an answer made with rounded ones.
func rowsHash(r blockRows, decimals int) string {
	v, _ := decodeJSON(marshal(r))
	if m, ok := v.(map[string]any); ok {
		delete(m, "truncated")
	}
	roundCoordinates(v, decimals)
	sum := sha256.Sum256(marshal(v))
	return hex.EncodeToString(sum[:])
}

func roundCoordinates(v any, decimals int) {
	if decimals < 0 {
		return
	}
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			last := k[strings.LastIndexByte(k, '.')+1:]
			if coordinateKey(last) {
				x[k] = roundNumber(e, decimals)
				continue
			}
			roundCoordinates(e, decimals)
		}
	case []any:
		for _, e := range x {
			roundCoordinates(e, decimals)
		}
	}
}

// Number tracing for what the model writes in a view: each number must be one a tool gave, within the rounding it
// is written with. Times, dates and codes (ST01, VTB2) are not numbers here.

func collectNumbers(v any, out *[]float64) {
	switch x := v.(type) {
	case map[string]any:
		for _, e := range x {
			collectNumbers(e, out)
		}
	case []any:
		*out = append(*out, float64(len(x)))
		for _, e := range x {
			collectNumbers(e, out)
		}
	case string:
		if f, err := strconv.ParseFloat(x, 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
			*out = append(*out, f)
		}
	default:
		if f, ok := number(x); ok {
			*out = append(*out, f)
		}
	}
}

type writtenNumber struct {
	text     string
	value    float64
	decimals int
	percent  bool
}

// numbersIn finds the numbers a text states.
func numbersIn(s string) []writtenNumber {
	var out []writtenNumber
	r := []rune(s)
	isLetter := func(c rune) bool { return c == '_' || unicode.IsLetter(c) }
	isDigit := func(c rune) bool { return c >= '0' && c <= '9' }
	for i := 0; i < len(r); {
		if !isDigit(r[i]) {
			i++
			continue
		}
		start := i
		for i < len(r) && (isDigit(r[i]) || ((r[i] == '.' || r[i] == ',') && i+1 < len(r) && isDigit(r[i+1]))) {
			i++
		}
		text := string(r[start:i])
		before := rune(0)
		if start > 0 {
			before = r[start-1]
		}
		after := rune(0)
		if i < len(r) {
			after = r[i]
		}
		switch {
		case before != 0 && isLetter(before) && !(before == 'M' && (start < 2 || !isLetter(r[start-2]))):
			continue
		case before == ':' || before == '/' || after == ':' || after == '/':
			continue
		case before == '-' && start >= 2 && isDigit(r[start-2]), after == '-' && i+1 < len(r) && isDigit(r[i+1]):
			continue
		case after != 0 && isLetter(after) && !unitStart(r[i:]):
			continue
		}
		f, dec, ok := parseWritten(text)
		if !ok {
			continue
		}
		if dec == 0 && f >= 1900 && f <= 2100 && len(text) == 4 {
			continue
		}
		if before == '-' || before == '−' {
			f = -f
		}
		out = append(out, writtenNumber{text: text, value: f, decimals: dec, percent: after == '%'})
	}
	return out
}

// unitStart is a unit written against a number, such as 6.1Hz, 3km or 40nm.
func unitStart(r []rune) bool {
	for _, u := range []string{"Hz", "km", "m", "s", "ms", "nm", "t", "kt", "mm", "cm", "µ", "M", "J"} {
		if strings.HasPrefix(string(r), u) {
			rest := []rune(strings.TrimPrefix(string(r), u))
			if len(rest) == 0 || !(rest[0] >= 'a' && rest[0] <= 'z' || rest[0] >= 'A' && rest[0] <= 'Z') {
				return true
			}
		}
	}
	return false
}

// parseWritten reads 1,234.5 and 1.234,5 and 0,38 and 0.38, and how many decimals it shows.
func parseWritten(t string) (float64, int, bool) {
	dots, commas := strings.Count(t, "."), strings.Count(t, ",")
	switch {
	case dots > 0 && commas > 0:
		if strings.LastIndex(t, ".") > strings.LastIndex(t, ",") {
			t = strings.ReplaceAll(t, ",", "")
		} else {
			t = strings.ReplaceAll(strings.ReplaceAll(t, ".", ""), ",", ".")
		}
	case commas > 1 || (commas == 1 && len(t)-strings.Index(t, ",") == 4 && !strings.HasPrefix(t, "0,")):
		t = strings.ReplaceAll(t, ",", "")
	case commas == 1:
		t = strings.ReplaceAll(t, ",", ".")
	case dots > 1:
		t = strings.ReplaceAll(t, ".", "")
	}
	f, err := strconv.ParseFloat(t, 64)
	if err != nil {
		return 0, 0, false
	}
	dec := 0
	if i := strings.IndexByte(t, '.'); i >= 0 {
		dec = len(t) - i - 1
	}
	return f, dec, true
}

// untraced is the first number of the text that no value of the pool rounds to, or "".
func untraced(text string, pool []float64) string {
	sorted := slices.Clone(pool)
	for _, f := range pool {
		sorted = append(sorted, -f)
	}
	slices.Sort(sorted)
	found := func(v, tol float64) bool {
		i, _ := slices.BinarySearch(sorted, v-tol)
		return i < len(sorted) && sorted[i] <= v+tol
	}
	for _, n := range numbersIn(text) {
		tol := 0.5*math.Pow10(-n.decimals) + 1e-9*math.Max(1, math.Abs(n.value))
		if found(n.value, tol) || (n.percent && found(n.value/100, tol/100)) {
			continue
		}
		return n.text
	}
	return ""
}

// count is how many drafts the turn proposed, which share the answer's blocks with the views.
func (d *drafter) count() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.made)
}
