package assistant

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"sync"
	"time"
)

// derivedDef is a tool the assistant builds from allowlisted routes only, to save the model turns.
type derivedDef struct {
	name        string
	contract    string
	description string
	// needs is the read tool the person must be offered; parts are read when offered too.
	needs  string
	parts  []string
	schema string
}

var derivedDefs = []derivedDef{
	{
		name:     "series_stats",
		contract: "fdsnws",
		description: "Statistics of up to 8 derived or waveform streams (RSAM, SSAM bands, FI, DSAR) over a window: min, max, " +
			"mean, median, p95, slope, largest step and gaps, per stream. Use it instead of reading the series when the numbers suffice.",
		needs: "fdsnws_get_series",
		parts: []string{"fdsnws_get_series"},
		schema: `{"type":"object","additionalProperties":false,"required":["sids","start","end"],"properties":{` +
			`"sids":{"type":"array","items":{"type":"string"},"minItems":1,"maxItems":8,"description":"FDSN source identifiers, for example FDSN:XX_ST01__H_H_Z."},` +
			`"start":{"type":"string","format":"date-time"},"end":{"type":"string","format":"date-time"}}}`,
	},
	{
		name:     "period_digest",
		contract: "events",
		description: "What happened at a volcano over a period, in one call: event counts per type, activity level changes, " +
			"alarms raised and closed, platform incidents, and observation log entries.",
		needs: "events_get_seismicity",
		parts: []string{"events_get_seismicity", "events_get_activity_levels", "alarms_list_alarms", "health_list_incident_history", "obslog_list_entries"},
		schema: `{"type":"object","additionalProperties":false,"required":["start","end"],"properties":{` +
			`"volcano":{"type":"string","description":"Volcano ID. May be omitted when the deployment serves a single volcano."},` +
			`"start":{"type":"string","format":"date-time"},"end":{"type":"string","format":"date-time"}}}`,
	},
	classificationEvidenceDef,
}

func derivedTool(name string) (derivedDef, bool) {
	for _, d := range derivedDefs {
		if d.name == name {
			return d, true
		}
	}
	return derivedDef{}, false
}

// withDerived adds the derived tools whose underlying read tool is offered, after the read tools.
func withDerived(read []ToolDef) []ToolDef {
	for _, d := range derivedDefs {
		if slices.ContainsFunc(read, func(t ToolDef) bool { return t.Name == d.needs }) {
			read = append(read, ToolDef{Name: d.name, Stage: "read", Description: d.description, InputSchema: json.RawMessage(d.schema)})
		}
	}
	return read
}

const seriesStatsMax = 8

func (tt *turnTools) derived(ctx context.Context, token string, c Call, d derivedDef, input map[string]any) Result {
	if d.name == evidenceTool {
		return tt.classificationEvidence(ctx, token, c, input)
	}
	start, okS := parseTime(input["start"])
	end, okE := parseTime(input["end"])
	if !okS || !okE || !end.After(start) {
		return Result{Content: errorContent("start and end must be RFC 3339 times, start before end")}
	}
	switch d.name {
	case "series_stats":
		return tt.seriesStats(ctx, token, c, input)
	default:
		return tt.periodDigest(ctx, token, c, input, start, end)
	}
}

func (tt *turnTools) seriesStats(ctx context.Context, token string, c Call, input map[string]any) Result {
	raw, _ := input["sids"].([]any)
	var sids []string
	for _, e := range raw {
		s, ok := e.(string)
		if !ok || s == "" {
			return Result{Content: errorContent("sids must be stream identifiers")}
		}
		if !slices.Contains(sids, s) {
			sids = append(sids, s)
		}
	}
	if len(sids) == 0 || len(sids) > seriesStatsMax {
		return Result{Content: errorContent(fmt.Sprintf("sids holds 1 to %d streams", seriesStatsMax))}
	}
	t, ok := tt.tools.Catalogue.tool("fdsnws_get_series")
	if !ok {
		return Result{Content: errorContent("this tool is not available")}
	}
	type got struct {
		in  map[string]any
		v   any
		res Result
		err error
	}
	out := make([]got, len(sids))
	var wg sync.WaitGroup
	for i, sid := range sids {
		in := map[string]any{"sid": sid, "start": input["start"], "end": input["end"], "max_points": json.Number("500")}
		wg.Go(func() {
			v, res, err := tt.fetch(ctx, token, t, in)
			out[i] = got{in, v, res, err}
		})
	}
	wg.Wait()
	var content, data, failed []any
	status := 0
	for _, g := range out {
		sid := g.in["sid"].(string)
		if g.err != nil {
			tt.logFailure(c, t, g.res.Status, g.err)
			var e map[string]string
			_ = json.Unmarshal([]byte(tt.errorText(g.err)), &e)
			failed = append(failed, map[string]any{"sid": sid, "error": e["error"]})
			continue
		}
		status = g.res.Status
		data = append(data, map[string]any{"sid": sid, "result": g.v})
		e := map[string]any{"sid": sid}
		if href, ok := fillCite(t.Cite, g.in, nil); ok {
			e["cite"] = tt.cites.add(resultLabel(t, g.in), href)
		}
		found, _ := findSeries(g.v)
		for _, s := range found {
			switch s.Name {
			case "points.max":
				e["stats"] = s.stats()
				e["stats_of"] = "bucket maxima"
			case "points.min":
				if st := s.stats(); st["min"] != nil {
					e["lowest"] = st["min"]
				}
			}
		}
		if gaps, ok := g.v.(map[string]any)["gaps"].([]any); ok {
			e["gaps"] = gapSummary(gaps)
		}
		content = append(content, e)
	}
	res := Result{Route: t.Method + " " + t.Path, Status: status, OK: len(content) > 0,
		Data: marshal(map[string]any{"series": orNone(data), "failed": orNone(failed)})}
	res.Content = tt.model(c.Tool.Name, map[string]any{"series": orNone(content), "failed": orNone(failed)})
	return res
}

func orNone(a []any) []any {
	if a == nil {
		return []any{}
	}
	return a
}

func gapSummary(gaps []any) map[string]any {
	total := 0.0
	var first []any
	for _, g := range gaps {
		m, ok := g.(map[string]any)
		if !ok {
			continue
		}
		s, okS := parseTime(m["start"])
		e, okE := parseTime(m["end"])
		if okS && okE {
			total += e.Sub(s).Seconds()
		}
		if len(first) < 5 {
			first = append(first, m)
		}
	}
	return map[string]any{"count": len(gaps), "seconds": num(total), "first": orNone(first)}
}

// digestPart is one read of period_digest and how it is summarised for the window.
type digestPart struct {
	key   string
	tool  string
	input func(in map[string]any) map[string]any
	sum   func(tt *turnTools, t *Tool, v any, start, end time.Time) map[string]any
}

var digestParts = []digestPart{
	{"seismicity", "events_get_seismicity", func(in map[string]any) map[string]any {
		return pick(in, "volcano", "start", "end")
	}, digestSeismicity},
	{"levels", "events_get_activity_levels", func(in map[string]any) map[string]any {
		return pick(in, "volcano")
	}, digestLevels},
	{"alarms", "alarms_list_alarms", func(map[string]any) map[string]any {
		return map[string]any{"state": "all", "limit": json.Number("1000")}
	}, digestAlarms},
	{"incidents", "health_list_incident_history", func(map[string]any) map[string]any {
		return map[string]any{}
	}, digestIncidents},
	{"obslog", "obslog_list_entries", func(in map[string]any) map[string]any {
		out := pick(in, "volcano")
		out["from"], out["to"], out["limit"] = in["start"], in["end"], json.Number("200")
		return out
	}, digestEntries},
}

func pick(in map[string]any, keys ...string) map[string]any {
	out := map[string]any{}
	for _, k := range keys {
		if v, ok := in[k]; ok {
			out[k] = v
		}
	}
	return out
}

func (tt *turnTools) periodDigest(ctx context.Context, token string, c Call, input map[string]any, start, end time.Time) Result {
	type got struct {
		part digestPart
		t    *Tool
		in   map[string]any
		v    any
		res  Result
		err  error
	}
	var runs []*got
	for _, p := range digestParts {
		t, ok := tt.tools.Catalogue.tool(p.tool)
		if !ok || !tt.offered[p.tool] {
			continue
		}
		runs = append(runs, &got{part: p, t: t, in: p.input(input)})
	}
	var wg sync.WaitGroup
	for _, g := range runs {
		wg.Go(func() { g.v, g.res, g.err = tt.fetch(ctx, token, g.t, g.in) })
	}
	wg.Wait()
	content := map[string]any{"start": stamp(start), "end": stamp(end)}
	if v, ok := input["volcano"]; ok {
		content["volcano"] = v
	}
	data := map[string]any{}
	var unavailable []any
	ok := false
	for _, g := range runs {
		if g.err != nil {
			tt.logFailure(c, g.t, g.res.Status, g.err)
			var e map[string]string
			_ = json.Unmarshal([]byte(tt.errorText(g.err)), &e)
			unavailable = append(unavailable, map[string]any{"part": g.part.key, "error": e["error"]})
			continue
		}
		ok = true
		data[g.part.key] = g.v
		s := g.part.sum(tt, g.t, tt.forModel(g.t, g.v), start, end)
		if href, has := fillCite(g.t.Cite, g.in, nil); has {
			s["cite"] = tt.cites.add(resultLabel(g.t, g.in), href)
		}
		content[g.part.key] = s
	}
	if len(unavailable) > 0 {
		content["unavailable"] = unavailable
	}
	res := Result{Route: "derived period_digest", OK: ok, Data: marshal(data)}
	if ok {
		res.Status = 200
	}
	res.Content = tt.model(c.Tool.Name, content)
	return res
}

func within(v any, start, end time.Time) bool {
	t, ok := parseTime(v)
	return ok && !t.Before(start) && t.Before(end)
}

func digestSeismicity(_ *turnTools, _ *Tool, v any, _, _ time.Time) map[string]any {
	m, _ := v.(map[string]any)
	out := map[string]any{}
	byType := map[string]any{}
	all := 0.0
	if counts, ok := m["counts"].(map[string]any); ok {
		for typ, arr := range counts {
			a, _ := arr.([]any)
			s := 0.0
			for _, e := range a {
				if n, ok := number(e); ok {
					s += n
				}
			}
			byType[typ] = num(s)
			all += s
		}
	}
	out["events_by_type"] = byType
	out["events"] = num(all)
	for _, k := range []string{"largest", "awaiting_review", "bin", "timezone"} {
		if x, ok := m[k]; ok && x != nil {
			out[k] = x
		}
	}
	return out
}

func digestLevels(_ *turnTools, _ *Tool, v any, start, end time.Time) map[string]any {
	m, _ := v.(map[string]any)
	out := map[string]any{"current": m["current"]}
	changes := []any{}
	if h, ok := m["history"].([]any); ok {
		for _, e := range h {
			if c, ok := e.(map[string]any); ok && within(c["at"], start, end) {
				changes = append(changes, pick(c, "level", "previous", "at", "by"))
			}
		}
	}
	out["changes"] = changes
	return out
}

func digestAlarms(tt *turnTools, t *Tool, v any, start, end time.Time) map[string]any {
	items, _ := at(v, t.Items)
	arr, _ := items.([]any)
	raised, closed, open := 0, 0, 0
	bySeverity := map[string]int{}
	var first []any
	for _, e := range arr {
		a, ok := e.(map[string]any)
		if !ok {
			continue
		}
		if within(a["closed_at"], start, end) {
			closed++
		}
		if !within(a["raised_at"], start, end) {
			continue
		}
		raised++
		if s, ok := a["severity"].(string); ok {
			bySeverity[s]++
		}
		if active, _ := a["active"].(bool); active {
			open++
		}
		if len(first) < 8 {
			item := pick(a, "id", "title", "severity", "source", "state", "raised_at", "closed_at")
			if href, ok := fillCite(t.ItemCite, nil, a); ok {
				item["cite"] = tt.cites.add(itemLabel(a), href)
			}
			first = append(first, item)
		}
	}
	return map[string]any{"raised": raised, "closed": closed, "raised_still_open": open, "raised_by_severity": bySeverity,
		"first_raised": orNone(first), "note": "every volcano's alarms"}
}

func digestIncidents(_ *turnTools, t *Tool, v any, start, end time.Time) map[string]any {
	items, _ := at(v, t.Items)
	arr, _ := items.([]any)
	opened, resolved := 0, 0
	var first []any
	for _, e := range arr {
		in, ok := e.(map[string]any)
		if !ok {
			continue
		}
		o, r := within(in["opened_at"], start, end), within(in["resolved_at"], start, end)
		if r {
			resolved++
		}
		if o {
			opened++
		}
		if (o || r) && len(first) < 8 {
			first = append(first, pick(in, "root", "reason", "opened_at", "resolved_at"))
		}
	}
	return map[string]any{"opened": opened, "resolved": resolved, "first": orNone(first)}
}

func digestEntries(tt *turnTools, t *Tool, v any, _, _ time.Time) map[string]any {
	items, _ := at(v, t.Items)
	arr, _ := items.([]any)
	var first []any
	for _, e := range arr {
		en, ok := e.(map[string]any)
		if !ok || len(first) >= 10 {
			continue
		}
		item := pick(en, "id", "observed_at", "post_id", "weather", "visibility", "summit", "incandescence", "notes")
		if act, ok := en["activity"].([]any); ok {
			item["activity"] = compactor{2, 5, 120}.value(act, 0)
		}
		if href, ok := fillCite(t.ItemCite, nil, en); ok {
			item["cite"] = tt.cites.add(itemLabel(en), href)
		}
		first = append(first, item)
	}
	return map[string]any{"entries": len(arr), "first": orNone(first)}
}
