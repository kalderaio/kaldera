package assistant

import (
	"context"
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
)

// The picker's question "what event type is this?": classification_evidence gathers what the platform knows about an
// event or a window, and show_classification places the suggestion block. Neither writes; the analyst saves the type.

const (
	evidenceTool       = "classification_evidence"
	classificationView = "show_classification"
	maxEvidenceItems   = 8
	maxCandidates      = 5
	maxSeriesStations  = 2
	maxSSAMBands       = 8
	defaultEventSpan   = 30 * time.Second
	recentDays         = 7
)

var classificationEvidenceDef = derivedDef{
	name:     evidenceTool,
	contract: "events",
	description: "Evidence for an event's type, for the picker's event or a selected window, in one call: the site's active " +
		"event types and the volcano's classification mapping, the classifier's stored suggestion and measures, ML pick " +
		"probabilities, similar past events with their analysts' types and a vote weighted by correlation, the Frequency " +
		"Index and SSAM bands around it, window measures and band energies, recent seismicity per type, and how far the " +
		"sources agree (the most confidence the evidence allows). Call it before show_classification.",
	needs: "events_list_event_types",
	parts: []string{"events_list_event_types", "events_list_volcanoes", "events_get_event", "events_list_events", "similarity_get_event",
		"fdsnws_list_streams", "fdsnws_get_series", "classifier_measure", "events_get_seismicity"},
	schema: `{"type":"object","additionalProperties":false,"properties":{` +
		`"volcano":{"type":"string","description":"Volcano ID; default the event's, or the only one."},` +
		`"event":{"type":"string","description":"Catalogue event ID. Give it, or start and end of a window."},` +
		`"start":{"type":"string","format":"date-time","description":"The window's onset, when there is no event."},` +
		`"end":{"type":"string","format":"date-time","description":"The window's end."},` +
		`"channels":{"type":"array","items":{"type":"string"},"description":"FDSN source identifiers to measure the window on (maxItems 12)."}}}`,
}

// evidenceSummary is what show_classification checks a suggestion against, kept with the evidence's full result.
type evidenceSummary struct {
	Volcano string          `json:"volcano"`
	Event   string          `json:"event,omitempty"`
	Start   string          `json:"start,omitempty"`
	End     string          `json:"end,omitempty"`
	Types   []evidenceType  `json:"types"`
	Ceiling string          `json:"ceiling"`
	Reasons []string        `json:"reasons,omitempty"`
	Vote    []neighbourVote `json:"vote,omitempty"`
	Sugg    string          `json:"classifier,omitempty"`
}

type evidenceType struct {
	Code   string `json:"code"`
	NameEn string `json:"name_en,omitempty"`
	NameID string `json:"name_id,omitempty"`
}

type neighbourVote struct {
	Code   string  `json:"code"`
	Events int     `json:"events"`
	Share  float64 `json:"share"`
}

// evidenceRun is one classification_evidence call: its reads, what the model gets and what is kept.
type evidenceRun struct {
	tt      *turnTools
	ctx     context.Context
	token   string
	call    Call
	mu      sync.Mutex
	content map[string]any
	data    map[string]any
	missing []any
	ok      bool
}

func (e *evidenceRun) read(part, tool string, in map[string]any) (*Tool, any, bool) {
	t, ok := e.tt.tools.Catalogue.tool(tool)
	if !ok || !e.tt.offered[tool] || !e.tt.tools.Serves(t.Contract) {
		return nil, nil, false
	}
	v, res, err := e.tt.fetch(e.ctx, e.token, t, in)
	e.mu.Lock()
	defer e.mu.Unlock()
	if err != nil {
		e.tt.logFailure(e.call, t, res.Status, err)
		var msg map[string]string
		_ = json.Unmarshal([]byte(e.tt.errorText(err)), &msg)
		e.missing = append(e.missing, map[string]any{"part": part, "error": msg["error"]})
		return t, nil, false
	}
	e.ok = true
	e.data[part] = v
	return t, v, true
}

func (e *evidenceRun) cite(t *Tool, in map[string]any) string {
	if href, ok := fillCite(t.Cite, in, nil); ok {
		return e.tt.cites.add(resultLabel(t, in), href)
	}
	return ""
}

func (e *evidenceRun) itemCite(t *Tool, item map[string]any) string {
	if href, ok := fillCite(t.ItemCite, nil, item); ok {
		return e.tt.cites.add(itemLabel(item), href)
	}
	return ""
}

func (e *evidenceRun) set(key string, v map[string]any) {
	e.mu.Lock()
	e.content[key] = v
	e.mu.Unlock()
}

func parallel(fns ...func()) {
	var wg sync.WaitGroup
	for _, f := range fns {
		wg.Go(f)
	}
	wg.Wait()
}

func (tt *turnTools) classificationEvidence(ctx context.Context, token string, c Call, input map[string]any) Result {
	eventID, _ := input["event"].(string)
	start, okS := parseTime(input["start"])
	end, okE := parseTime(input["end"])
	window := okS && okE
	if (okS || okE) && (!window || !end.After(start)) {
		return Result{Content: errorContent("start and end must both be RFC 3339 times, start before end")}
	}
	if eventID == "" && !window {
		return Result{Content: errorContent("give the event, or the start and end of a window")}
	}
	var channels []any
	if raw, ok := input["channels"].([]any); ok {
		for _, ch := range raw {
			if s, ok := ch.(string); ok && s != "" && !slices.Contains(channels, any(s)) {
				channels = append(channels, s)
			}
		}
		if len(channels) > 12 {
			return Result{Content: errorContent("channels holds at most 12 streams")}
		}
	}
	e := &evidenceRun{tt: tt, ctx: ctx, token: token, call: c, content: map[string]any{}, data: map[string]any{}}

	var typesV, volcanoesV, eventV, similarV any
	var typesT, volcanoesT, eventT, similarT *Tool
	parallel(
		func() { typesT, typesV, _ = e.read("types", "events_list_event_types", map[string]any{}) },
		func() { volcanoesT, volcanoesV, _ = e.read("volcanoes", "events_list_volcanoes", map[string]any{}) },
		func() {
			if eventID != "" {
				eventT, eventV, _ = e.read("event", "events_get_event", map[string]any{"id": eventID})
			}
		},
		func() {
			if eventID != "" {
				similarT, similarV, _ = e.read("similar", "similarity_get_event", map[string]any{"id": eventID})
			}
		},
	)
	if eventID != "" && eventV == nil {
		return Result{Content: errorContent("the event could not be read: " + missingError(e.missing, "event"))}
	}
	ev, _ := eventV.(map[string]any)

	volcano, _ := input["volcano"].(string)
	if volcano == "" {
		volcano, _ = ev["volcano"].(string)
	}
	vols := listAt(volcanoesV, volcanoesT)
	if volcano == "" && len(vols) == 1 {
		volcano, _ = vols[0]["id"].(string)
	}
	if volcano == "" {
		return Result{Content: errorContent("give the volcano")}
	}
	if !window {
		t0, ok := parseTime(ev["time"])
		if !ok {
			return Result{Content: errorContent("the event has no time")}
		}
		span := defaultEventSpan
		if d, ok := number(ev["duration_s"]); ok && d > 0 {
			span = time.Duration(d * float64(time.Second))
		}
		start, end = t0, t0.Add(span)
	}

	sum := evidenceSummary{Volcano: volcano, Event: eventID, Start: stampString(start), End: stampString(end), Types: []evidenceType{}}
	e.content["volcano"] = volcano
	if eventID != "" {
		e.content["event"] = eventID
	} else {
		e.content["window"] = map[string]any{"start": sum.Start, "end": sum.End}
	}

	if typesT != nil && typesV != nil {
		var list []any
		for _, it := range listAt(typesV, typesT) {
			if active, ok := it["active"].(bool); ok && !active {
				continue
			}
			code, _ := it["code"].(string)
			if code == "" {
				continue
			}
			et := evidenceType{Code: code}
			et.NameEn, _ = it["name_en"].(string)
			et.NameID, _ = it["name_id"].(string)
			sum.Types = append(sum.Types, et)
			list = append(list, pick(it, "code", "name_en", "name_id"))
		}
		e.content["types"] = map[string]any{"active": orNone(list), "cite": e.cite(typesT, map[string]any{}),
			"note": "Candidates are only these codes."}
	}
	for _, v := range vols {
		if v["id"] == volcano {
			if cl, ok := v["classification"].(map[string]any); ok {
				e.content["volcano_classification"] = map[string]any{"mapping": cl["mapping"], "thresholds": cl["thresholds"],
					"mode": cl["mode"], "cite": e.cite(volcanoesT, map[string]any{})}
			}
		}
	}

	var in agreementIn
	if ev != nil {
		evIn := map[string]any{"id": eventID}
		cite := e.cite(eventT, evIn)
		if cl, ok := ev["classification"].(map[string]any); ok {
			out := pick(cl, "suggested_type", "confidence", "probabilities", "signal_class", "method", "features", "at")
			out["cite"] = cite
			e.content["classifier"] = out
			in.classifier, _ = cl["suggested_type"].(string)
			in.classifierP, _ = number(cl["confidence"])
			in.probs = probabilities(cl["probabilities"])
			if f, ok := cl["features"].(map[string]any); ok {
				in.snr, _ = number(f["snr"])
			}
		}
		e.content["event_record"] = map[string]any{"type": ev["type"], "evaluation_status": ev["evaluation_status"], "time": ev["time"],
			"duration_s": ev["duration_s"], "magnitude": ev["magnitude"], "cite": cite}
		e.content["picks"] = eventPicks(ev, cite)
	}

	t0 := start
	var ids []string
	var family any
	similar := map[string]float64{}
	if s, ok := similarV.(map[string]any); ok {
		family = s["family"]
		if arr, ok := s["similar"].([]any); ok {
			for _, x := range arr {
				m, _ := x.(map[string]any)
				id, _ := m["event"].(string)
				cc, okCC := number(m["cc"])
				if id != "" && okCC && len(ids) < maxNeighbours {
					ids = append(ids, id)
					similar[id] = cc
				}
			}
		}
	}

	var stations []string
	stations = stationsOf(ev, channels)
	parallel(
		func() {
			if len(ids) == 0 {
				if similarT != nil && similarV != nil {
					e.set("neighbours", map[string]any{"similar": 0, "family": family, "cite": e.cite(similarT, map[string]any{"id": eventID})})
				}
				return
			}
			listIn := map[string]any{"volcano": volcano, "ids": strings.Join(ids, ","), "status": "reviewed,final", "limit": json.Number("50")}
			lt, lv, ok := e.read("neighbours", "events_list_events", listIn)
			nb := map[string]any{"similar": len(ids), "family": family, "cite": e.cite(similarT, map[string]any{"id": eventID})}
			if ok {
				votes, best, reviewed := neighbourVotes(listAt(lv, lt), similar)
				nb["reviewed"], nb["vote"], nb["best"] = reviewed, votes, best
				for i, b := range best {
					if item, ok := b.(map[string]any); ok {
						if h := e.itemCite(lt, item); h != "" {
							item["cite"] = h
						}
						best[i] = item
					}
				}
				nb["types_cite"] = e.cite(lt, listIn)
				e.mu.Lock()
				sum.Vote = votes
				in.reviewed, in.votes = reviewed, votes
				if len(votes) > 0 {
					in.vote, in.voteShare = votes[0].Code, votes[0].Share
				}
				e.mu.Unlock()
			}
			e.set("neighbours", nb)
		},
		func() { e.spectral(stations, t0) },
		func() {
			if eventID != "" && len(channels) == 0 {
				return
			}
			mIn := map[string]any{"volcano": volcano, "start": sum.Start, "end": sum.End}
			if len(channels) > 0 {
				mIn["channels"] = channels
			}
			mt, mv, ok := e.read("measures", "classifier_measure", mIn)
			if !ok {
				return
			}
			m, _ := mv.(map[string]any)
			out := pick(m, "features", "bands", "suggestion", "channels", "missing")
			out["cite"] = e.cite(mt, mIn)
			e.set("window_measures", out)
			if eventID == "" {
				if sg, ok := m["suggestion"].(map[string]any); ok {
					e.mu.Lock()
					in.classifier, _ = sg["suggested_type"].(string)
					in.classifierP, _ = number(sg["confidence"])
					in.probs = probabilities(sg["probabilities"])
					if f, ok := m["features"].(map[string]any); ok {
						in.snr, _ = number(f["snr"])
					}
					e.mu.Unlock()
				}
			}
		},
		func() {
			sIn := map[string]any{"volcano": volcano, "start": stampString(t0.AddDate(0, 0, -recentDays)), "end": stampString(t0)}
			st, sv, ok := e.read("recent", "events_get_seismicity", sIn)
			if !ok {
				return
			}
			out := digestSeismicity(tt, st, sv, time.Time{}, time.Time{})
			out["days"] = recentDays
			out["cite"] = e.cite(st, sIn)
			e.set("recent_seismicity", out)
		},
	)

	sum.Sugg = in.classifier
	sum.Ceiling, sum.Reasons = ceiling(in)
	e.content["agreement"] = map[string]any{"classifier": in.classifier, "neighbours": in.vote, "reviewed_neighbours": in.reviewed,
		"ranked":          orNone(anySlice(rankCandidates(in))),
		"most_confidence": sum.Ceiling, "reasons": orNone(anySlice(sum.Reasons)),
		"note": "show_classification's confidence may not exceed most_confidence."}
	if len(e.missing) > 0 {
		e.content["unavailable"] = e.missing
	}
	e.data["summary"] = sum
	res := Result{Route: "derived " + evidenceTool, OK: e.ok, Data: marshal(e.data)}
	if e.ok {
		res.Status = 200
	}
	res.Content = tt.model(c.Tool.Name, e.content)
	return res
}

const maxNeighbours = 20

func missingError(missing []any, part string) string {
	for _, m := range missing {
		if mm, ok := m.(map[string]any); ok && mm["part"] == part {
			if s, ok := mm["error"].(string); ok && s != "" {
				return s
			}
		}
	}
	return "not available"
}

func stampString(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

func anySlice(s []string) []any {
	out := make([]any, len(s))
	for i, x := range s {
		out[i] = x
	}
	return out
}

func listAt(v any, t *Tool) []map[string]any {
	if t == nil || v == nil {
		return nil
	}
	items, _ := at(v, t.Items)
	arr, _ := items.([]any)
	out := make([]map[string]any, 0, len(arr))
	for _, x := range arr {
		if m, ok := x.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

// eventPicks is the event's picks without their arrays: counts per phase and the ML probabilities of the
// automatic ones.
func eventPicks(ev map[string]any, cite string) map[string]any {
	arr, _ := ev["picks"].([]any)
	phases := map[string]int{}
	var probs []float64
	for _, x := range arr {
		p, _ := x.(map[string]any)
		if ph, ok := p["phase"].(string); ok {
			phases[ph]++
		}
		if mode, _ := p["mode"].(string); mode == "automatic" {
			if pr, ok := number(p["probability"]); ok {
				probs = append(probs, pr)
			}
		}
	}
	out := map[string]any{"count": len(arr), "by_phase": phases, "cite": cite}
	if len(probs) > 0 {
		lo, hi := slices.Min(probs), slices.Max(probs)
		out["ml_probability"] = map[string]any{"picks": len(probs), "mean": num(mean(probs)), "min": num(lo), "max": num(hi)}
	}
	return out
}

// neighbourVotes counts the reviewed and final neighbours' types, weighted by their correlation.
func neighbourVotes(items []map[string]any, cc map[string]float64) ([]neighbourVote, []any, int) {
	weight := map[string]float64{}
	count := map[string]int{}
	total := 0.0
	type hit struct {
		item map[string]any
		cc   float64
	}
	var hits []hit
	for _, it := range items {
		id, _ := it["id"].(string)
		typ, _ := it["type"].(string)
		c, ok := cc[id]
		if !ok || typ == "" {
			continue
		}
		w := math.Max(c, 0)
		weight[typ] += w
		count[typ]++
		total += w
		hits = append(hits, hit{it, c})
	}
	votes := []neighbourVote{}
	for typ, w := range weight {
		share := 0.0
		if total > 0 {
			share = math.Round(w/total*100) / 100
		}
		votes = append(votes, neighbourVote{Code: typ, Events: count[typ], Share: share})
	}
	sort.Slice(votes, func(i, j int) bool {
		if votes[i].Share != votes[j].Share {
			return votes[i].Share > votes[j].Share
		}
		return votes[i].Code < votes[j].Code
	})
	sort.SliceStable(hits, func(i, j int) bool { return hits[i].cc > hits[j].cc })
	var best []any
	for _, h := range hits {
		if len(best) == 5 {
			break
		}
		item := pick(h.item, "id", "type", "time", "evaluation_status")
		item["cc"] = num(h.cc)
		best = append(best, item)
	}
	return votes, orNone(best), len(hits)
}

// stationsOf are the stations to read FI and SSAM at: the event's first station and picked stations, or the
// window's channels.
func stationsOf(ev map[string]any, channels []any) []string {
	var out []string
	add := func(sid string) {
		net, sta, ok := sidStation(sid)
		if ok && !slices.Contains(out, net+"_"+sta) && len(out) < maxSeriesStations {
			out = append(out, net+"_"+sta)
		}
	}
	for _, ch := range channels {
		if s, ok := ch.(string); ok {
			add(s)
		}
	}
	if arr, ok := ev["picks"].([]any); ok {
		arr = slices.Clone(arr)
		first, _ := ev["first_station"].(string)
		sort.SliceStable(arr, func(i, j int) bool {
			a, _ := arr[i].(map[string]any)
			_, sa, _ := sidStation(fmt.Sprint(a["sid"]))
			return sa == first
		})
		for _, x := range arr {
			if p, ok := x.(map[string]any); ok {
				if s, ok := p["sid"].(string); ok {
					add(s)
				}
			}
		}
	}
	return out
}

func sidStation(sid string) (string, string, bool) {
	rest, ok := strings.CutPrefix(sid, "FDSN:")
	if !ok {
		return "", "", false
	}
	parts := strings.Split(rest, "_")
	if len(parts) < 2 || parts[0] == "" || parts[1] == "" {
		return "", "", false
	}
	return parts[0], parts[1], true
}

// spectral reads the Frequency Index and SSAM bands (the spectral service's derived streams) of the stations around
// the event: their background level and trend, not the event itself.
func (e *evidenceRun) spectral(stations []string, t0 time.Time) {
	if len(stations) == 0 {
		return
	}
	lt, lv, ok := e.read("streams", "fdsnws_list_streams", map[string]any{})
	if !ok {
		return
	}
	known := map[string]bool{}
	for _, it := range listAt(lv, lt) {
		if s, ok := it["sid"].(string); ok {
			known[s] = true
		}
	}
	type want struct{ station, kind, sid string }
	var wants []want
	for i, st := range stations {
		fi := "FDSN:" + st + "_FI_U_X_Z"
		if known[fi] {
			wants = append(wants, want{st, "fi", fi})
		}
		if i > 0 {
			continue
		}
		for b := range 16 {
			sid := fmt.Sprintf("FDSN:%s_SS_U_X_%X", st, b)
			if known[sid] && b < maxSSAMBands {
				wants = append(wants, want{st, fmt.Sprintf("ssam_%X", b), sid})
			}
		}
	}
	if len(wants) == 0 {
		return
	}
	in := func(sid string) map[string]any {
		return map[string]any{"sid": sid, "start": stampString(t0.Add(-3 * time.Hour)), "end": stampString(t0.Add(time.Hour)),
			"max_points": json.Number("200")}
	}
	out := make([]map[string]any, len(wants))
	var fns []func()
	for i, w := range wants {
		fns = append(fns, func() {
			q := in(w.sid)
			t, v, ok := e.read("series "+w.sid, "fdsnws_get_series", q)
			if !ok {
				return
			}
			found, _ := findSeries(v)
			for _, s := range found {
				if s.Name == "points.max" {
					st := s.stats()
					out[i] = map[string]any{"station": w.station, "series": w.kind, "sid": w.sid, "stats_of": "bucket maxima",
						"median": st["median"], "last": st["last"], "max": st["max"], "cite": e.cite(t, q)}
				}
			}
		})
	}
	parallel(fns...)
	var list []any
	for _, o := range out {
		if o != nil {
			list = append(list, o)
		}
	}
	if len(list) > 0 {
		e.set("spectral", map[string]any{"window": "3 h before to 1 h after", "series": list})
	}
}

// agreementIn is what the overall confidence rests on.
type agreementIn struct {
	classifier  string
	classifierP float64
	probs       map[string]float64
	votes       []neighbourVote
	vote        string
	voteShare   float64
	reviewed    int
	snr         float64
}

// ceiling is the most confidence the evidence allows: high only when the classifier and enough reviewed neighbours
// agree strongly; low when they disagree or there is too little.
func ceiling(a agreementIn) (string, []string) {
	var why []string
	hasC := a.classifier != ""
	hasV := a.vote != "" && a.reviewed >= 3
	strongC := hasC && a.classifierP >= 0.7
	strongV := hasV && a.voteShare >= 0.6
	if !hasC {
		why = append(why, "no classifier suggestion")
	}
	if a.reviewed < 3 {
		why = append(why, "fewer than 3 reviewed similar events")
	}
	level := "low"
	switch {
	case hasC && hasV && a.classifier != a.vote:
		why = append(why, "the classifier and the reviewed similar events disagree")
	case hasC && hasV && strongC && strongV && a.reviewed >= 5:
		level = "high"
	case hasC && hasV, strongC, strongV:
		level = "medium"
	}
	if a.snr > 0 && a.snr < 5 {
		why = append(why, "low signal-to-noise ratio")
		if level == "high" {
			level = "medium"
		}
	}
	return level, why
}

func probabilities(v any) map[string]float64 {
	out := map[string]float64{}
	if m, ok := v.(map[string]any); ok {
		for k, x := range m {
			if f, ok := number(x); ok {
				out[k] = f
			}
		}
	}
	return out
}

// rankCandidates orders the codes by the classifier's probability plus the reviewed neighbours' weighted share,
// the latter only with at least 3 reviewed neighbours.
func rankCandidates(a agreementIn) []string {
	score := map[string]float64{}
	for k, p := range a.probs {
		score[k] += p
	}
	if a.classifier != "" && len(a.probs) == 0 {
		score[a.classifier] += a.classifierP
	}
	if a.reviewed >= 3 {
		for _, v := range a.votes {
			score[v.Code] += v.Share
		}
	}
	out := make([]string, 0, len(score))
	for k := range score {
		out = append(out, k)
	}
	sort.Slice(out, func(i, j int) bool {
		if score[out[i]] != score[out[j]] {
			return score[out[i]] > score[out[j]]
		}
		return out[i] < out[j]
	})
	return out
}

var confidenceRank = map[string]int{"low": 0, "medium": 1, "high": 2}

// classPlacer answers show_classification in a turn and remembers the turn's classification evidence; every other
// call goes on.
type classPlacer struct {
	next   Executor
	tl     *turnTools
	s      *Service
	views  *viewPlacer
	emit   emitter
	others func() int

	mu       sync.Mutex
	evidence *evidenceSummary
	made     []json.RawMessage
	handles  []string
}

func (s *Service) classifications(views *viewPlacer, tl *turnTools, emit emitter) *classPlacer {
	return &classPlacer{next: views, tl: tl, s: s, views: views, emit: emit}
}

func (p *classPlacer) Execute(ctx context.Context, token string, c Call) Result {
	if c.Tool.Name == classificationView {
		return p.place(c)
	}
	res := p.next.Execute(ctx, token, c)
	if c.Tool.Name == evidenceTool && res.OK {
		var d struct {
			Summary *evidenceSummary `json:"summary"`
		}
		if json.Unmarshal(res.Data, &d) == nil && d.Summary != nil {
			p.mu.Lock()
			p.evidence = d.Summary
			p.mu.Unlock()
		}
	}
	return res
}

func (p *classPlacer) count() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.made)
}

func (p *classPlacer) blocks(blocks json.RawMessage) json.RawMessage {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.made) == 0 {
		return blocks
	}
	var all []any
	_ = json.Unmarshal(blocks, &all)
	for _, b := range p.made {
		all = append(all, b)
	}
	return marshal(all)
}

// cited are the handles the turn's classification blocks cite.
func (p *classPlacer) cited() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return slices.Clone(p.handles)
}

type classificationInput struct {
	Volcano string  `json:"volcano"`
	Event   *string `json:"event"`
	Window  *struct {
		Start string `json:"start"`
		End   string `json:"end"`
	} `json:"window"`
	Candidates []struct {
		Code       string `json:"code"`
		Likelihood string `json:"likelihood"`
	} `json:"candidates"`
	Confidence string `json:"confidence"`
	Evidence   []struct {
		Text string   `json:"text"`
		Cite []string `json:"cite"`
	} `json:"evidence"`
	Caveats []string `json:"caveats"`
	Method  string   `json:"method"`
}

func (p *classPlacer) place(c Call) Result {
	b, err := p.check(c)
	if err != nil {
		var ve *viewError
		if errors.As(err, &ve) {
			return Result{Content: errorContent(ve.msg)}
		}
		return Result{Content: errorContent("the suggestion could not be shown")}
	}
	raw := marshal(b)
	p.mu.Lock()
	if len(p.made)+p.othersCount() >= maxViewBlocks {
		p.mu.Unlock()
		return Result{Content: errorContent(fmt.Sprintf("an answer holds at most %d views and drafts", maxViewBlocks))}
	}
	p.made = append(p.made, raw)
	for _, e := range b["evidence"].([]any) {
		for _, h := range e.(map[string]any)["cite"].([]string) {
			if !slices.Contains(p.handles, h) {
				p.handles = append(p.handles, h)
			}
		}
	}
	p.mu.Unlock()
	p.emit("block", map[string]any{"block": json.RawMessage(raw)})
	reply := map[string]any{"block": b["id"], "shown": "The person sees the suggestion with a Use in picker button that only preselects the type; " +
		"the analyst decides and saves. Do not repeat its candidates at length."}
	return Result{OK: true, Route: viewRoute(fmt.Sprint(b["id"])), Data: raw, Content: string(marshal(reply))}
}

func (p *classPlacer) othersCount() int {
	if p.others == nil {
		return 0
	}
	return p.others()
}

// check holds the suggestion to the turn's evidence: the site's codes, the evidence's confidence, real citations
// and traceable numbers. It returns the block as stored.
func (p *classPlacer) check(c Call) (map[string]any, error) {
	view, ok := p.s.Catalogue.view(c.Tool.Name)
	if !ok {
		return nil, refuseView("no such view")
	}
	var input any
	if err := json.Unmarshal(c.Input, &input); err != nil {
		return nil, refuseView("the input must be a JSON object")
	}
	var schema any
	_ = json.Unmarshal(view.InputSchema, &schema)
	if err := checkValue(schema, input, ""); err != nil {
		return nil, refuseView("%s", strings.ReplaceAll(err.Error(), "of this draft", "of this view"))
	}
	if p.tl != nil && p.tl.names != nil {
		input = p.tl.names.revealValue(input)
	}
	var in classificationInput
	if err := json.Unmarshal(marshal(input), &in); err != nil {
		return nil, refuseView("the input does not fit the view")
	}
	p.mu.Lock()
	ev := p.evidence
	p.mu.Unlock()
	if ev == nil {
		return nil, refuseView("call %s first; a suggestion rests on its evidence", evidenceTool)
	}
	if in.Volcano != ev.Volcano {
		return nil, refuseView("volcano must be the evidence's, %s", ev.Volcano)
	}
	event := ""
	if in.Event != nil {
		event = *in.Event
	}
	if event != ev.Event {
		return nil, refuseView("event must be the evidence's (%q)", ev.Event)
	}
	if len(in.Candidates) == 0 || len(in.Candidates) > maxCandidates {
		return nil, refuseView("give 1 to %d candidates", maxCandidates)
	}
	if len(in.Evidence) == 0 || len(in.Evidence) > maxEvidenceItems {
		return nil, refuseView("give 1 to %d evidence bullets", maxEvidenceItems)
	}
	if confidenceRank[in.Confidence] > confidenceRank[ev.Ceiling] {
		return nil, refuseView("the evidence allows at most %s confidence", ev.Ceiling)
	}
	if in.Method != "explanation" {
		return nil, refuseView("method is explanation")
	}
	types := map[string]evidenceType{}
	for _, t := range ev.Types {
		types[t.Code] = t
	}
	pool := p.views.pool()
	trace := func(where, text string) error {
		if bad := untraced(text, pool); bad != "" {
			return refuseView("%s: %s is not in any tool result of this turn; write numbers only as the tools gave them", where, bad)
		}
		return nil
	}
	route := func(code string) string {
		vals := map[string]any{"volcano": ev.Volcano, "event": ev.Event, "type": code}
		if ev.Event == "" {
			vals["start"], vals["end"] = ev.Start, ev.End
		}
		href, _ := fillCite(view.Use, vals, nil)
		return href
	}
	var candidates []any
	seen := map[string]bool{}
	for i, cd := range in.Candidates {
		t, ok := types[cd.Code]
		if !ok {
			return nil, refuseView("candidates/%d: %s is not one of the site's active event types", i, cd.Code)
		}
		if seen[cd.Code] {
			return nil, refuseView("candidates/%d: %s is listed twice", i, cd.Code)
		}
		seen[cd.Code] = true
		item := map[string]any{"code": cd.Code, "likelihood": cd.Likelihood, "name": map[string]any{"en": t.NameEn, "id": t.NameID}}
		if u := route(cd.Code); u != "" {
			item["use"] = u
		}
		candidates = append(candidates, item)
	}
	var evidence []any
	for i, e := range in.Evidence {
		if strings.TrimSpace(e.Text) == "" || len(e.Cite) == 0 {
			return nil, refuseView("evidence/%d needs text and at least one citation handle", i)
		}
		for _, h := range e.Cite {
			if p.tl == nil || !p.tl.cites.has(h) {
				return nil, refuseView("evidence/%d: %s is not a citation handle of this turn", i, h)
			}
		}
		if err := trace(fmt.Sprintf("evidence/%d", i), e.Text); err != nil {
			return nil, err
		}
		evidence = append(evidence, map[string]any{"text": e.Text, "cite": e.Cite})
	}
	caveats := []any{}
	for i, cv := range in.Caveats {
		if err := trace(fmt.Sprintf("caveats/%d", i), cv); err != nil {
			return nil, err
		}
		caveats = append(caveats, cv)
	}
	b := map[string]any{"kind": "classification", "id": newID("b"), "volcano": ev.Volcano, "event": nil, "candidates": candidates,
		"confidence": in.Confidence, "evidence": evidence, "caveats": caveats, "method": in.Method}
	if ev.Event != "" {
		b["event"] = ev.Event
	} else {
		b["window"] = map[string]any{"start": ev.Start, "end": ev.End}
	}
	if u := route(""); u != "" {
		b["open"] = u
	}
	return b, nil
}

// pool are the numbers the turn's reads gave, for tracing what the model writes.
func (v *viewPlacer) pool() []float64 {
	v.mu.Lock()
	defer v.mu.Unlock()
	return slices.Clone(v.numbers)
}

func (b *citeBook) has(h string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return slices.ContainsFunc(b.list, func(c Citation) bool { return c.Handle == h })
}

// citing adds the citations the classification blocks use to those the answer's text uses.
func (tt *turnTools) citing(used []Citation, handles []string) []Citation {
	if tt == nil || len(handles) == 0 {
		return used
	}
	tt.cites.mu.Lock()
	defer tt.cites.mu.Unlock()
	for _, c := range tt.cites.list {
		if slices.Contains(handles, c.Handle) && !slices.ContainsFunc(used, func(u Citation) bool { return u.Handle == c.Handle }) {
			used = append(used, c)
		}
	}
	sort.SliceStable(used, func(i, j int) bool { return handleNumber(used[i].Handle) < handleNumber(used[j].Handle) })
	return used
}

func handleNumber(h string) int {
	n, _ := strconv.Atoi(strings.TrimPrefix(h, "c"))
	return n
}

// withoutOrphanViews drops show_classification when classification_evidence is not offered.
func withoutOrphanViews(tools []ToolDef) []ToolDef {
	if slices.ContainsFunc(tools, func(t ToolDef) bool { return t.Name == evidenceTool }) {
		return tools
	}
	return slices.DeleteFunc(tools, func(t ToolDef) bool { return t.Name == classificationView })
}
