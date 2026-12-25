package assistant

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
)

// Tools is the tool layer: it calls each allowlisted route on the service that owns it with the person's delegated
// token, and turns the answer into what the model may read (Content) and what blocks may show (Data).
type Tools struct {
	Catalogue *Catalogue
	// Services are the services' base URLs by contract name: events, alarms, platform, …
	Services map[string]string
	HTTP     *http.Client
	// MaxBody is the most a service's answer may be (default 8 MiB).
	MaxBody int64
}

const defaultMaxBody = 8 << 20

// ParseServices reads "contract=url,contract=url"; each URL is the service's root, http(s), without credentials.
func ParseServices(s string) (map[string]string, error) {
	out := map[string]string{}
	for _, pair := range strings.Split(s, ",") {
		pair = strings.TrimSpace(pair)
		if pair == "" {
			continue
		}
		name, raw, ok := strings.Cut(pair, "=")
		if !ok || name == "" {
			return nil, fmt.Errorf("%q is not contract=url", pair)
		}
		u, err := url.Parse(raw)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" {
			return nil, fmt.Errorf("%s: %q is not an http(s) URL without credentials or query", name, raw)
		}
		out[name] = strings.TrimRight(raw, "/")
	}
	return out, nil
}

// Serves tells whether the deployment configured the service behind a contract.
func (t *Tools) Serves(contract string) bool { return t.Services[contract] != "" }

// Execute runs a call outside a turn, under the strictest policy: rounded coordinates, no operator text, stations
// pseudonymised.
func (t *Tools) Execute(ctx context.Context, token string, c Call) Result {
	p := egressPolicy{External: true, Decimals: DefaultSettings().Egress.CoordinateDecimals, StripText: true, Pseudonymise: true}
	return t.turn(p, newID("k"), nil).Execute(ctx, token, c)
}

// turnTools is the tool layer for one turn: its policy, its citations and its station pseudonyms.
type turnTools struct {
	tools   *Tools
	policy  egressPolicy
	cites   *citeBook
	names   *pseudonyms
	offered map[string]bool
}

func (t *Tools) turn(p egressPolicy, key string, offered []ToolDef) *turnTools {
	if p.TextChars == 0 {
		p.TextChars = t.Catalogue.Text["chars"]
	}
	tt := &turnTools{tools: t, policy: p, cites: &citeBook{}, offered: map[string]bool{}}
	if p.Pseudonymise {
		tt.names = newPseudonyms(key)
	}
	for _, d := range offered {
		tt.offered[d.Name] = true
	}
	return tt
}

// toolError is what the model is told when a call fails: plain, without the service's internals.
type toolError struct {
	status int
	msg    string
}

func (e *toolError) Error() string { return e.msg }

func (tt *turnTools) Execute(ctx context.Context, token string, c Call) Result {
	input := map[string]any{}
	if len(bytes.TrimSpace(c.Input)) > 0 {
		d := json.NewDecoder(bytes.NewReader(c.Input))
		d.UseNumber()
		if err := d.Decode(&input); err != nil {
			return Result{Content: errorContent("the input must be a JSON object")}
		}
	}
	if tt.names != nil {
		tt.names.revealValue(input)
	}
	if dt, ok := derivedTool(c.Tool.Name); ok {
		return tt.derived(ctx, token, c, dt, input)
	}
	t, ok := tt.tools.Catalogue.tool(c.Tool.Name)
	if !ok {
		return Result{Content: errorContent("no such tool")}
	}
	v, res, err := tt.fetch(ctx, token, t, input)
	if err != nil {
		tt.logFailure(c, t, res.Status, err)
		res.Content = tt.errorText(err)
		return res
	}
	res.Data = marshal(v)
	res.Content = tt.model(t.Name, tt.shape(t, input, tt.forModel(t, v)))
	res.OK = true
	return res
}

func (tt *turnTools) logFailure(c Call, t *Tool, status int, err error) {
	var te *toolError
	if errors.As(err, &te) {
		slog.Warn("assistant: tool call failed", "call", c.ID, "tool", t.Name, "status", status)
		return
	}
	slog.Warn("assistant: tool call failed", "call", c.ID, "tool", t.Name, "contract", t.Contract, "err", err)
}

func (tt *turnTools) errorText(err error) string {
	var te *toolError
	if errors.As(err, &te) {
		return errorContent(tt.hide(te.msg))
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return errorContent("the tool took too long")
	}
	return errorContent("the service is unavailable right now")
}

// forModel is the redacted result as the model may read it: operator text marked untrusted (or withheld).
func (tt *turnTools) forModel(t *Tool, v any) any {
	m := clone(v)
	return markUntrusted(m, t.Name, t.Untrusted, tt.policy)
}

// model serialises what the model reads, with station codes pseudonymised and a last key sweep.
func (tt *turnTools) model(tool string, v any) string {
	v = sweep(v, tt.tools.Catalogue.Deny, -1)
	if tt.names != nil {
		v = tt.names.hideValue(v)
	}
	return string(marshal(map[string]any{"tool": tool, "result": v}))
}

func (tt *turnTools) hide(s string) string {
	if tt.names == nil {
		return s
	}
	return tt.names.hide(s)
}

func marshal(v any) json.RawMessage {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
	return bytes.TrimRight(buf.Bytes(), "\n")
}

// fetch calls the tool's route and returns its answer decoded and redacted: deny-listed keys and drop pointers gone,
// coordinates rounded by the policy. Station codes it names are learnt for pseudonymising.
func (tt *turnTools) fetch(ctx context.Context, token string, t *Tool, input map[string]any) (any, Result, error) {
	res := Result{Route: t.Method + " " + t.Path}
	base := tt.tools.Services[t.Contract]
	if base == "" {
		return nil, res, &toolError{msg: "this tool is not available at this deployment"}
	}
	if t.Profile == "envelope" {
		sizeEnvelope(input)
	}
	for k, most := range t.Clamp {
		if n, ok := number(input[k]); !ok || n > float64(most) {
			input[k] = json.Number(strconv.Itoa(most))
		}
	}
	var reqBody io.Reader
	query := input
	if t.Body {
		query, reqBody = map[string]any{}, bytes.NewReader(marshal(bodyOf(t, input)))
		for _, p := range t.PathParams {
			query[p] = input[p]
		}
	}
	u, err := routeURL(base, t, query)
	if err != nil {
		return nil, res, &toolError{msg: err.Error()}
	}
	req, err := http.NewRequestWithContext(ctx, t.Method, u, reqBody)
	if err != nil {
		return nil, res, err
	}
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", t.Media)
	client := tt.tools.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	r, err := client.Do(req)
	if err != nil {
		return nil, res, err
	}
	defer r.Body.Close()
	res.Status = r.StatusCode
	limit := tt.tools.MaxBody
	if limit <= 0 {
		limit = defaultMaxBody
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil {
		return nil, res, err
	}
	if int64(len(body)) > limit {
		return nil, res, &toolError{status: r.StatusCode, msg: "the result is too large; narrow the window or the filters"}
	}
	if err := statusError(r.StatusCode, body); err != nil {
		return nil, res, err
	}
	var v any
	switch {
	case r.StatusCode == http.StatusNoContent || len(bytes.TrimSpace(body)) == 0:
		v = map[string]any{}
	case t.Media == "application/x-ndjson":
		v, err = decodeNDJSON(body)
	case t.Media == envelopeMedia:
		v, err = decodeEnvelope(body, input)
	default:
		v, err = decodeJSON(body)
	}
	if err != nil {
		return nil, res, fmt.Errorf("%s answered %s that does not decode: %w", t.Contract, t.Media, err)
	}
	v = dropPointers(v, t.Drop)
	v = sweep(v, tt.tools.Catalogue.Deny, tt.policy.Decimals)
	if tt.names != nil {
		tt.names.learn(v)
	}
	return v, res, nil
}

// bodyOf is the input of an x-read-only POST without its path parameters.
func bodyOf(t *Tool, input map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range input {
		if !slices.Contains(t.PathParams, k) {
			out[k] = v
		}
	}
	return out
}

// statusError maps a service's refusal to what the model may be told. Only a 400's own message passes, cut short:
// it says which parameter to fix.
func statusError(status int, body []byte) error {
	if status >= 200 && status < 300 {
		return nil
	}
	var e struct {
		Error string `json:"error"`
		Code  string `json:"code"`
	}
	_ = json.Unmarshal(body, &e)
	msg := ""
	switch status {
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		msg = "the service refused the parameters"
		if s, _ := cutRunes(strings.TrimSpace(e.Error), 200); s != "" {
			msg += ": " + s
		}
	case http.StatusUnauthorized:
		msg = "the person's session for the assistant has ended; ask them to start the turn again"
	case http.StatusForbidden:
		msg = "the person may not read this"
		if e.Code == "mfa_required" {
			msg = "this needs the person's own recent sign-in and cannot be done by the assistant"
		}
	case http.StatusNotFound:
		msg = "not found"
	case http.StatusRequestEntityTooLarge:
		msg = "the result would be too large; narrow the window or the filters"
	case http.StatusTooManyRequests:
		msg = "the service is busy; try again later with fewer calls"
	case http.StatusConflict, http.StatusPreconditionFailed:
		msg = "the record changed while it was read; try again"
	default:
		msg = "the service is unavailable right now"
	}
	return &toolError{status: status, msg: msg}
}

// routeURL fills the path parameters and puts the rest of the input in the query, in a stable order.
func routeURL(base string, t *Tool, input map[string]any) (string, error) {
	path := t.Path
	inPath := map[string]bool{}
	for _, p := range t.PathParams {
		s, ok := paramString(input[p])
		if !ok {
			return "", fmt.Errorf("%s is required", p)
		}
		path = strings.ReplaceAll(path, "{"+p+"}", url.PathEscape(s))
		inPath[p] = true
	}
	keys := make([]string, 0, len(input))
	for k := range input {
		if !inPath[k] {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	q := url.Values{}
	for _, k := range keys {
		if arr, ok := input[k].([]any); ok {
			for _, e := range arr {
				if s, ok := paramString(e); ok {
					q.Add(k, s)
				}
			}
			continue
		}
		if s, ok := paramString(input[k]); ok {
			q.Set(k, s)
		}
	}
	u := base + path
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	return u, nil
}

func decodeJSON(b []byte) (any, error) {
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	var v any
	if err := d.Decode(&v); err != nil {
		return nil, err
	}
	return v, nil
}

func decodeNDJSON(b []byte) (any, error) {
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	out := []any{}
	for {
		var v any
		err := d.Decode(&v)
		if errors.Is(err, io.EOF) {
			return out, nil
		}
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
}

const envelopeMedia = "application/vnd.kaldera.envelope"

// decodeEnvelope reads fdsnws's envelope: "KALE", version 1, 3 pad bytes, f64 start_ms, u32 bucket_ms, u32 n,
// f32 min[n], f32 max[n], little-endian; an empty bucket is min +Inf, max -Inf (null here).
func decodeEnvelope(b []byte, input map[string]any) (any, error) {
	if len(b) < 24 || string(b[:4]) != "KALE" || b[4] != 1 {
		return nil, errors.New("not an envelope")
	}
	le := binary.LittleEndian
	startMS := math.Float64frombits(le.Uint64(b[8:16]))
	bucket := le.Uint32(b[16:20])
	n := int(le.Uint32(b[20:24]))
	if len(b) != 24+8*n {
		return nil, errors.New("the envelope's length does not match its bucket count")
	}
	lo, hi := make([]any, n), make([]any, n)
	for i := range n {
		a := float64(math.Float32frombits(le.Uint32(b[24+4*i:])))
		z := float64(math.Float32frombits(le.Uint32(b[24+4*n+4*i:])))
		if math.IsInf(a, 0) || math.IsInf(z, 0) || math.IsNaN(a) || math.IsNaN(z) {
			continue
		}
		lo[i], hi[i] = num(a), num(z)
	}
	start := time.UnixMilli(int64(startMS)).UTC().Format(time.RFC3339Nano)
	out := map[string]any{"start": start, "bucket_ms": json.Number(strconv.FormatUint(uint64(bucket), 10)), "min": lo, "max": hi}
	if sid, ok := input["sid"].(string); ok {
		out["sid"] = sid
	}
	return out, nil
}

// envelopeBuckets is the most buckets the assistant asks fdsnws for.
const envelopeBuckets = 500

// sizeEnvelope widens bucket_ms so the window has at most envelopeBuckets buckets, to a round size, and moves start
// back to a multiple of it as fdsnws requires.
func sizeEnvelope(input map[string]any) {
	start, okS := parseTime(input["start"])
	end, okE := parseTime(input["end"])
	if !okS || !okE || !end.After(start) {
		return
	}
	asked, _ := number(input["bucket_ms"])
	span := float64(end.Sub(start).Milliseconds())
	bucket := max(asked, math.Ceil(span/envelopeBuckets), 1)
	if bucket > asked {
		bucket = roundUp(bucket)
	}
	b := int64(bucket)
	ms := start.UnixMilli()
	ms -= ((ms % b) + b) % b
	input["bucket_ms"] = json.Number(strconv.FormatInt(b, 10))
	input["start"] = time.UnixMilli(ms).UTC().Format("2006-01-02T15:04:05.000Z")
}

// roundUp is the next 1, 2 or 5 times a power of ten.
func roundUp(x float64) float64 {
	p := math.Pow10(int(math.Floor(math.Log10(x))))
	for _, m := range []float64{1, 2, 5, 10} {
		if m*p >= x {
			return m * p
		}
	}
	return 10 * p
}

// The turn's side of the tool layer: what the service asks of it while a turn runs.

// toolsFor gives a turn its tool layer. The platform's Tools keep the turn's citations and pseudonyms; any other
// executor runs as it is.
func (s *Service) toolsFor(c *call, set Settings, conversation string, offered []ToolDef, token string) (Executor, *turnTools) {
	t, ok := s.Executor.(*Tools)
	if !ok {
		if s.Executor == nil {
			return NoTools{}, nil
		}
		return s.Executor, nil
	}
	precise := false
	if set.Provider.Kind == "local" {
		yes, err := s.Authz.CheckToken(c.ctx(), c.token, "registry.network.readPreciseLocation", resname.Platform)
		precise = err == nil && yes
	}
	tt := t.turn(policyFor(set, precise, t.Catalogue.Text["chars"]), conversation, offered)
	if tt.names != nil && token != "" && tt.offered["registry_get_network"] {
		tt.learnNetwork(c.ctx(), token)
	}
	return tt, tt
}

// learnNetwork reads the station codes the person may see, so that codes in the question, the page and earlier
// answers are pseudonymised before the first call.
func (tt *turnTools) learnNetwork(ctx context.Context, token string) {
	t, ok := tt.tools.Catalogue.tool("registry_get_network")
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if _, _, err := tt.fetch(ctx, token, t, map[string]any{}); err != nil {
		slog.Warn("assistant: station codes could not be read for pseudonymising", "err", err)
	}
}

// servable drops the tools whose service this deployment does not run.
func (s *Service) servable(tools []ToolDef) []ToolDef {
	t, ok := s.Executor.(*Tools)
	if !ok {
		return withoutOrphanViews(tools)
	}
	out := tools[:0:0]
	for _, d := range tools {
		if c, ok := s.Catalogue.tool(d.Name); ok && !t.Serves(c.Contract) {
			continue
		}
		if dt, ok := derivedTool(d.Name); ok && !t.Serves(dt.contract) {
			continue
		}
		out = append(out, d)
	}
	return withoutOrphanViews(out)
}

// outbound pseudonymises what the turn sends besides tool results: the page context, the question and the history.
func (tt *turnTools) outbound(req Request) Request {
	if tt == nil || tt.names == nil {
		return req
	}
	for _, m := range req.Messages {
		for _, c := range m.Content {
			if c.Type == "text" && strings.HasPrefix(c.Text, `{"page_context":`) {
				if v, err := decodeJSON([]byte(c.Text)); err == nil {
					tt.names.learn(v)
				}
			}
		}
	}
	msgs := make([]Message, len(req.Messages))
	for i, m := range req.Messages {
		content := make([]Content, len(m.Content))
		for j, c := range m.Content {
			if c.Type == "text" {
				c.Text = tt.names.hide(c.Text)
			}
			content[j] = c
		}
		msgs[i] = Message{Role: m.Role, Content: content}
	}
	req.Messages = msgs
	return req
}

// emitter maps placeholders back in the streamed text. A word that may still be growing is held until the next
// delta or the flush.
func (tt *turnTools) emitter(emit emitter) (emitter, func()) {
	if tt == nil || tt.names == nil {
		return emit, func() {}
	}
	var mu sync.Mutex
	held := ""
	send := func(text string) {
		if text != "" {
			emit("text.delta", map[string]string{"text": tt.names.reveal(text)})
		}
	}
	flush := func() {
		mu.Lock()
		defer mu.Unlock()
		send(held)
		held = ""
	}
	wrapped := func(event string, data any) {
		d, ok := data.(map[string]string)
		if event != "text.delta" || !ok {
			flush()
			emit(event, data)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		text := held + d["text"]
		cut := len(text)
		for cut > 0 && isWordByte(text[cut-1]) {
			cut--
		}
		send(text[:cut])
		held = text[cut:]
	}
	return wrapped, flush
}

func isWordByte(c byte) bool {
	return c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9'
}

// finish is the answer as stored, placeholders mapped back, and the citations it uses.
func (tt *turnTools) finish(text string) (string, []Citation) {
	if tt == nil {
		return text, []Citation{}
	}
	if tt.names != nil {
		text = tt.names.reveal(text)
	}
	used, unknown := tt.cites.used(text)
	if unknown > 0 {
		slog.Info("assistant: the answer cites handles the turn never gave", "unknown", unknown)
	}
	return text, used
}
