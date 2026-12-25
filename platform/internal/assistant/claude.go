package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"github.com/anthropics/anthropic-sdk-go/v2/option"
	"github.com/anthropics/anthropic-sdk-go/v2/packages/param"
	"github.com/anthropics/anthropic-sdk-go/v2/packages/ssestream"
)

// Claude is the Claude API: streamed Messages requests with adaptive thinking, effort per task, strict tools where the
// API's limits allow, prompt-cache breakpoints and server-side refusal fallback.
type Claude struct {
	// BaseURL is empty for the Claude API itself, or a gateway in front of it.
	BaseURL string
	// Key gives the API key; it is read on every request and never kept.
	Key  func() (string, error)
	HTTP *http.Client

	client anthropic.Client
}

// Strict tool use's limits per request.
const (
	strictTools    = 20
	strictOptional = 24
	strictUnions   = 16
)

func NewClaude(baseURL string, key func() (string, error), httpc *http.Client) *Claude {
	opts := []option.RequestOption{option.WithoutEnvironmentDefaults(), option.WithMaxRetries(2)}
	if baseURL != "" {
		opts = append(opts, option.WithBaseURL(baseURL))
	}
	if httpc != nil {
		opts = append(opts, option.WithHTTPClient(httpc))
	}
	return &Claude{BaseURL: baseURL, Key: key, HTTP: httpc, client: anthropic.NewClient(opts...)}
}

func (c *Claude) Name() string { return "claude" }

func (c *Claude) Caps() Caps { return Caps{Images: true, ToolUse: true, PromptCache: true} }

func (c *Claude) Stream(ctx context.Context, req Request) (Stream, error) {
	key, err := c.Key()
	if err != nil {
		return nil, err
	}
	params, err := claudeParams(req)
	if err != nil {
		return nil, err
	}
	s := c.client.Beta.Messages.NewStreaming(ctx, params, option.WithAPIKey(key))
	return &claudeStream{s: s, model: req.Model}, nil
}

// claudeParams is the request. Render order is tools, system, messages: the tools and the frozen system prompt come
// first and in a fixed order so their cache entry is reused across turns and people.
func claudeParams(req Request) (anthropic.BetaMessageNewParams, error) {
	p := anthropic.BetaMessageNewParams{
		Model:     req.Model,
		MaxTokens: int64(req.MaxTokens),
		Thinking:  anthropic.BetaThinkingConfigParamUnion{OfAdaptive: &anthropic.BetaThinkingConfigAdaptiveParam{}},
		Fallbacks: anthropic.BetaFallbacksParamOfDefault(),
		Betas:     []anthropic.AnthropicBeta{anthropic.AnthropicBetaServerSideFallback2026_07_01},
	}
	if req.Effort != "" {
		p.OutputConfig.Effort = anthropic.BetaOutputConfigEffort(req.Effort)
	}
	tools, err := claudeTools(req.Tools)
	if err != nil {
		return p, err
	}
	p.Tools = tools
	breaks := cacheBreakpoints(req)
	for i, b := range req.System {
		t := anthropic.BetaTextBlockParam{Text: b.Text}
		if breaks.system[i] {
			t.CacheControl = anthropic.NewBetaCacheControlEphemeralParam()
		}
		p.System = append(p.System, t)
	}
	for i, m := range req.Messages {
		var blocks []anthropic.BetaContentBlockParamUnion
		for j, c := range m.Content {
			b, err := claudeBlock(c, breaks.content[[2]int{i, j}])
			if err != nil {
				return p, err
			}
			blocks = append(blocks, b)
		}
		msg := anthropic.NewBetaUserMessage(blocks...)
		if m.Role == "assistant" {
			msg = anthropic.BetaMessageParam{OfAssistant: &anthropic.BetaAssistantMessageParam{Content: blocks}}
		}
		p.Messages = append(p.Messages, msg)
	}
	return p, nil
}

type breakpoints struct {
	system  map[int]bool
	content map[[2]int]bool
}

// cacheBreakpoints are at most four: the first cacheable system block (tools and system prompt), then the request's
// cacheable messages and its last block (the growing turn), latest first.
func cacheBreakpoints(req Request) breakpoints {
	b := breakpoints{system: map[int]bool{}, content: map[[2]int]bool{}}
	left := 4
	for i, s := range req.System {
		if s.Cache {
			b.system[i] = true
			left--
			break
		}
	}
	for i := len(req.Messages) - 1; i >= 0 && left > 0; i-- {
		m := req.Messages[i]
		for j := len(m.Content) - 1; j >= 0 && left > 0; j-- {
			c := m.Content[j]
			last := i == len(req.Messages)-1 && j == len(m.Content)-1
			if (c.Cache || last) && cacheable(c) {
				b.content[[2]int{i, j}] = true
				left--
			}
		}
	}
	return b
}

// cacheable blocks take cache_control; thinking blocks do not.
func cacheable(c Content) bool {
	switch c.Type {
	case "text", "image", "tool_use", "tool_result":
		return true
	}
	return false
}

func claudeBlock(c Content, cache bool) (anthropic.BetaContentBlockParamUnion, error) {
	var cc anthropic.BetaCacheControlEphemeralParam
	if cache {
		cc = anthropic.NewBetaCacheControlEphemeralParam()
	}
	switch c.Type {
	case "text":
		return anthropic.BetaContentBlockParamUnion{OfText: &anthropic.BetaTextBlockParam{Text: c.Text, CacheControl: cc}}, nil
	case "image":
		return anthropic.BetaContentBlockParamUnion{OfImage: &anthropic.BetaImageBlockParam{CacheControl: cc,
			Source: anthropic.BetaImageBlockParamSourceUnion{OfBase64: &anthropic.BetaBase64ImageSourceParam{
				Data: c.Data, MediaType: anthropic.BetaBase64ImageSourceMediaType(c.MediaType)}}}}, nil
	case "tool_use":
		return anthropic.BetaContentBlockParamUnion{OfToolUse: &anthropic.BetaToolUseBlockParam{ID: c.ID, Name: c.Name,
			Input: inputOrEmpty(c.Input), CacheControl: cc}}, nil
	case "tool_result":
		r := &anthropic.BetaToolResultBlockParam{ToolUseID: c.ID, CacheControl: cc,
			Content: []anthropic.BetaToolResultBlockParamContentUnion{{OfText: &anthropic.BetaTextBlockParam{Text: c.Text}}}}
		if c.IsError {
			r.IsError = param.NewOpt(true)
		}
		return anthropic.BetaContentBlockParamUnion{OfToolResult: r}, nil
	case "raw":
		var b anthropic.BetaContentBlockParamUnion
		if err := json.Unmarshal(c.Raw, &b); err != nil {
			return b, fmt.Errorf("claude: a block of the turn cannot be sent back: %w", err)
		}
		return b, nil
	}
	return anthropic.BetaContentBlockParamUnion{}, fmt.Errorf("claude: no block for content of type %q", c.Type)
}

func inputOrEmpty(in json.RawMessage) json.RawMessage {
	if len(in) == 0 || !json.Valid(in) {
		return json.RawMessage("{}")
	}
	return in
}

// claudeTools are the turn's tools in the order given. Strict tool use has a per-request budget of tools, optional
// parameters and union types; tools are made strict in order while they fit it, the rest are validated by the loop.
func claudeTools(defs []ToolDef) ([]anthropic.BetaToolUnionParam, error) {
	var out []anthropic.BetaToolUnionParam
	used := schemaCost{}
	for _, d := range defs {
		var schema map[string]any
		if err := json.Unmarshal(d.InputSchema, &schema); err != nil {
			return nil, fmt.Errorf("claude: tool %s: input schema: %w", d.Name, err)
		}
		in := anthropic.BetaToolInputSchemaParam{Properties: schema["properties"], ExtraFields: map[string]any{}}
		if req, ok := schema["required"].([]any); ok {
			for _, r := range req {
				if s, ok := r.(string); ok {
					in.Required = append(in.Required, s)
				}
			}
		}
		for k, v := range schema {
			if k != "type" && k != "properties" && k != "required" {
				in.ExtraFields[k] = v
			}
		}
		t := &anthropic.BetaToolParam{Name: d.Name, InputSchema: in}
		if d.Description != "" {
			t.Description = param.NewOpt(d.Description)
		}
		if cost, ok := strictCost(schema); ok {
			if next := used.add(cost); next.fits() {
				used = next
				t.Strict = param.NewOpt(true)
			}
		}
		out = append(out, anthropic.BetaToolUnionParam{OfTool: t})
	}
	return out, nil
}

type schemaCost struct{ tools, optional, unions int }

func (a schemaCost) add(b schemaCost) schemaCost {
	return schemaCost{a.tools + b.tools, a.optional + b.optional, a.unions + b.unions}
}

func (a schemaCost) fits() bool {
	return a.tools <= strictTools && a.optional <= strictOptional && a.unions <= strictUnions
}

// strictCost is what a schema takes from the strict budget, and whether it is in the subset strict tool use takes.
func strictCost(schema map[string]any) (schemaCost, bool) {
	c := schemaCost{tools: 1}
	ok := true
	var walk func(v any)
	walk = func(v any) {
		m, isMap := v.(map[string]any)
		if !isMap {
			if l, isList := v.([]any); isList {
				for _, e := range l {
					walk(e)
				}
			}
			return
		}
		for _, k := range []string{"oneOf", "not", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
			"minLength", "maxLength", "maxItems", "uniqueItems", "patternProperties", "propertyNames", "$ref"} {
			if _, has := m[k]; has {
				ok = false
			}
		}
		if n, has := m["minItems"].(float64); has && n > 1 {
			ok = false
		}
		_, union := m["anyOf"]
		_, list := m["type"].([]any)
		if union || list {
			c.unions++
		}
		if union && (m["type"] != nil || m["properties"] != nil) {
			ok = false
		}
		if m["type"] == "object" || m["properties"] != nil {
			if ap, has := m["additionalProperties"]; !has || ap != false {
				ok = false
			}
		}
		if props, has := m["properties"].(map[string]any); has {
			req := map[string]bool{}
			for _, r := range asList(m["required"]) {
				if s, isStr := r.(string); isStr {
					req[s] = true
				}
			}
			for name, p := range props {
				if !req[name] {
					c.optional++
				}
				walk(p)
			}
		}
		for _, k := range []string{"items", "anyOf", "allOf"} {
			walk(m[k])
		}
	}
	walk(schema)
	return c, ok
}

func asList(v any) []any {
	l, _ := v.([]any)
	return l
}

type claudeStream struct {
	s     *ssestream.Stream[anthropic.BetaRawMessageStreamEventUnion]
	model string
	msg   anthropic.BetaMessage
	queue []Event
	done  bool
}

func (s *claudeStream) Next() (Event, error) {
	for len(s.queue) == 0 {
		if s.done {
			return Event{}, io.EOF
		}
		if !s.s.Next() {
			if err := s.s.Err(); err != nil {
				return Event{}, claudeError(err)
			}
			if s.msg.StopReason == "" {
				return Event{}, errors.New("claude: the stream ended before the message did")
			}
			if err := s.finish(); err != nil {
				return Event{}, err
			}
			continue
		}
		ev := s.s.Current()
		if err := s.msg.Accumulate(ev); err != nil {
			return Event{}, fmt.Errorf("claude: the stream could not be read: %w", err)
		}
		switch ev.Type {
		case "content_block_delta":
			if ev.Delta.Type == "text_delta" && ev.Delta.Text != "" {
				s.queue = append(s.queue, Event{Text: ev.Delta.Text})
			}
		case "message_stop":
			if err := s.finish(); err != nil {
				return Event{}, err
			}
		}
	}
	e := s.queue[0]
	s.queue = s.queue[1:]
	return e, nil
}

// finish queues the message's tool calls, the reply to send back, its usage and its stop.
func (s *claudeStream) finish() error {
	if s.done {
		return nil
	}
	s.done = true
	m := &s.msg
	stop, err := claudeStop(m.StopReason)
	if err != nil {
		return err
	}
	// After a fallback, what came before the last fallback block is the declined model's: only its text is kept.
	boundary := -1
	for i, b := range m.Content {
		if b.Type == "fallback" {
			boundary = i
		}
	}
	var reply []Content
	for i, b := range m.Content {
		if i < boundary && b.Type != "text" {
			continue
		}
		raw, err := json.Marshal(b.ToParam())
		if err != nil {
			return fmt.Errorf("claude: a block of the response cannot be kept: %w", err)
		}
		reply = append(reply, Content{Type: "raw", Raw: raw})
		if b.Type == "tool_use" && i > boundary {
			s.queue = append(s.queue, Event{ToolUse: &ToolUse{ID: b.ID, Name: b.Name, Input: inputOrEmpty(b.Input)}})
		}
	}
	u := claudeUsage(m.Usage)
	s.queue = append(s.queue, Event{Usage: &u}, Event{Reply: reply}, Event{Stop: stop})
	if served := string(m.Model); served != "" && served != s.model {
		slog.Info("assistant: a fallback model served the response", "asked", s.model, "served", served)
	}
	if stop == stopRefusal {
		slog.Info("assistant: the model declined", "model", s.model, "category", string(m.StopDetails.Category))
	}
	return nil
}

func claudeStop(r anthropic.BetaStopReason) (string, error) {
	switch r {
	case "end_turn", "stop_sequence", "pause_turn":
		return stopEndTurn, nil
	case "tool_use":
		return "tool_use", nil
	case "max_tokens", "model_context_window_exceeded":
		return stopMaxTokens, nil
	case "refusal":
		return stopRefusal, nil
	}
	return "", fmt.Errorf("claude: unexpected stop reason %q", r)
}

// claudeUsage is every attempt's tokens: with a fallback, the declined attempt and the one that served are both
// billed, at their own models' prices; they are counted here at the asked model's.
func claudeUsage(u anthropic.BetaUsage) Usage {
	if len(u.Iterations) == 0 {
		return Usage{Input: u.InputTokens, Output: u.OutputTokens, CacheRead: u.CacheReadInputTokens, CacheWrite: u.CacheCreationInputTokens}
	}
	var out Usage
	for _, it := range u.Iterations {
		out.add(Usage{Input: it.InputTokens, Output: it.OutputTokens, CacheRead: it.CacheReadInputTokens, CacheWrite: it.CacheCreationInputTokens})
	}
	return out
}

// claudeError keeps an API error's status, type and request id, never its message or the request.
func claudeError(err error) error {
	var apiErr *anthropic.Error
	if errors.As(err, &apiErr) {
		return fmt.Errorf("claude: HTTP %d %s %s (request %s)", apiErr.StatusCode, apiErr.Type(), apiErr.ErrorCode(), apiErr.RequestID)
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return fmt.Errorf("claude: %w", err)
}

// Spent is what the message used so far: message_start carries the input, each message_delta the output.
func (s *claudeStream) Spent() Usage { return claudeUsage(s.msg.Usage) }

func (s *claudeStream) Close() error { return s.s.Close() }
