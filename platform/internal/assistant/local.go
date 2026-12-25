package assistant

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// Local is an on-site model server speaking the OpenAI-compatible chat completions API (vLLM, llama.cpp server and
// the like), streamed, with tools. Nothing it is sent leaves the site.
type Local struct {
	// BaseURL ends before /chat/completions, as in http://llm.site:8000/v1.
	BaseURL string
	// Key gives the server's token, read on every request; "" sends none.
	Key    func() (string, error)
	HTTP   *http.Client
	Images bool
}

func (l *Local) Name() string { return "local" }

func (l *Local) Caps() Caps { return Caps{Images: l.Images, ToolUse: true} }

type localRequest struct {
	Model         string         `json:"model"`
	Messages      []localMessage `json:"messages"`
	Tools         []localTool    `json:"tools,omitempty"`
	ToolChoice    string         `json:"tool_choice,omitempty"`
	MaxTokens     int            `json:"max_tokens"`
	Stream        bool           `json:"stream"`
	StreamOptions struct {
		IncludeUsage bool `json:"include_usage"`
	} `json:"stream_options"`
}

type localMessage struct {
	Role       string          `json:"role"`
	Content    any             `json:"content"`
	ToolCalls  []localToolCall `json:"tool_calls,omitempty"`
	ToolCallID string          `json:"tool_call_id,omitempty"`
}

type localPart struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	ImageURL *struct {
		URL string `json:"url"`
	} `json:"image_url,omitempty"`
}

type localTool struct {
	Type     string `json:"type"`
	Function struct {
		Name        string          `json:"name"`
		Description string          `json:"description,omitempty"`
		Parameters  json.RawMessage `json:"parameters"`
	} `json:"function"`
}

type localToolCall struct {
	Index    int    `json:"index"`
	ID       string `json:"id,omitempty"`
	Type     string `json:"type,omitempty"`
	Function struct {
		Name      string `json:"name,omitempty"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

func localBody(req Request) localRequest {
	out := localRequest{Model: req.Model, MaxTokens: req.MaxTokens, Stream: true}
	out.StreamOptions.IncludeUsage = true
	var sys []string
	for _, s := range req.System {
		sys = append(sys, s.Text)
	}
	if len(sys) > 0 {
		out.Messages = append(out.Messages, localMessage{Role: "system", Content: strings.Join(sys, "\n\n")})
	}
	for _, m := range req.Messages {
		out.Messages = append(out.Messages, localMessages(m)...)
	}
	for _, t := range req.Tools {
		var lt localTool
		lt.Type = "function"
		lt.Function.Name, lt.Function.Description, lt.Function.Parameters = t.Name, t.Description, t.InputSchema
		out.Tools = append(out.Tools, lt)
	}
	if len(out.Tools) > 0 {
		out.ToolChoice = "auto"
	}
	return out
}

// localMessages is one message as chat completions has it: tool results are messages of their own.
func localMessages(m Message) []localMessage {
	if m.Role == "assistant" {
		a := localMessage{Role: "assistant"}
		var text []string
		for _, c := range m.Content {
			switch c.Type {
			case "text":
				text = append(text, c.Text)
			case "tool_use":
				var tc localToolCall
				tc.ID, tc.Type = c.ID, "function"
				tc.Function.Name, tc.Function.Arguments = c.Name, string(inputOrEmpty(c.Input))
				a.ToolCalls = append(a.ToolCalls, tc)
			}
		}
		if len(text) > 0 {
			a.Content = strings.Join(text, "")
		}
		return []localMessage{a}
	}
	var out []localMessage
	var parts []localPart
	images := false
	for _, c := range m.Content {
		switch c.Type {
		case "tool_result":
			out = append(out, localMessage{Role: "tool", ToolCallID: c.ID, Content: c.Text})
		case "text":
			parts = append(parts, localPart{Type: "text", Text: c.Text})
		case "image":
			p := localPart{Type: "image_url", ImageURL: &struct {
				URL string `json:"url"`
			}{URL: "data:" + c.MediaType + ";base64," + c.Data}}
			parts = append(parts, p)
			images = true
		}
	}
	switch {
	case len(parts) == 0:
	case images:
		out = append(out, localMessage{Role: "user", Content: parts})
	default:
		var text []string
		for _, p := range parts {
			text = append(text, p.Text)
		}
		out = append(out, localMessage{Role: "user", Content: strings.Join(text, "\n\n")})
	}
	return out
}

func (l *Local) Stream(ctx context.Context, req Request) (Stream, error) {
	body, err := json.Marshal(localBody(req))
	if err != nil {
		return nil, err
	}
	r, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(l.BaseURL, "/")+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Accept", "text/event-stream")
	if l.Key != nil {
		key, err := l.Key()
		if err != nil {
			return nil, err
		}
		if key != "" {
			r.Header.Set("Authorization", "Bearer "+key)
		}
	}
	hc := l.HTTP
	if hc == nil {
		hc = http.DefaultClient
	}
	resp, err := hc.Do(r)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("local: the model server cannot be reached: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("local: HTTP %d", resp.StatusCode)
	}
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 64<<10), 4<<20)
	return &localStream{body: resp.Body, sc: sc, calls: map[int]*localToolCall{}}, nil
}

type localChunk struct {
	Choices []struct {
		Delta struct {
			Content   string          `json:"content"`
			ToolCalls []localToolCall `json:"tool_calls"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Usage *struct {
		PromptTokens        int64 `json:"prompt_tokens"`
		CompletionTokens    int64 `json:"completion_tokens"`
		PromptTokensDetails *struct {
			CachedTokens int64 `json:"cached_tokens"`
		} `json:"prompt_tokens_details"`
	} `json:"usage"`
	Error json.RawMessage `json:"error"`
}

type localStream struct {
	body   io.ReadCloser
	sc     *bufio.Scanner
	calls  map[int]*localToolCall
	order  []int
	finish string
	usage  *Usage
	queue  []Event
	done   bool
}

func (s *localStream) Next() (Event, error) {
	for len(s.queue) == 0 {
		if s.done {
			return Event{}, io.EOF
		}
		if !s.sc.Scan() {
			if err := s.sc.Err(); err != nil {
				return Event{}, fmt.Errorf("local: the stream broke: %w", err)
			}
			if s.finish == "" {
				return Event{}, errors.New("local: the stream ended before the response did")
			}
			s.end()
			continue
		}
		line := strings.TrimSpace(s.sc.Text())
		data, ok := strings.CutPrefix(line, "data:")
		if !ok {
			continue
		}
		data = strings.TrimSpace(data)
		if data == "[DONE]" {
			if s.finish == "" {
				return Event{}, errors.New("local: the stream ended without a finish reason")
			}
			s.end()
			continue
		}
		var c localChunk
		if err := json.Unmarshal([]byte(data), &c); err != nil {
			return Event{}, errors.New("local: the stream is not chat completions")
		}
		if len(c.Error) > 0 && string(c.Error) != "null" {
			return Event{}, errors.New("local: the model server reported an error")
		}
		if c.Usage != nil {
			u := Usage{Input: c.Usage.PromptTokens, Output: c.Usage.CompletionTokens}
			if d := c.Usage.PromptTokensDetails; d != nil {
				u.CacheRead = min(d.CachedTokens, u.Input)
				u.Input -= u.CacheRead
			}
			s.usage = &u
		}
		for _, ch := range c.Choices {
			if ch.Delta.Content != "" {
				s.queue = append(s.queue, Event{Text: ch.Delta.Content})
			}
			for _, tc := range ch.Delta.ToolCalls {
				cur, ok := s.calls[tc.Index]
				if !ok {
					cur = &localToolCall{Index: tc.Index}
					s.calls[tc.Index] = cur
					s.order = append(s.order, tc.Index)
				}
				if tc.ID != "" {
					cur.ID = tc.ID
				}
				if tc.Function.Name != "" {
					cur.Function.Name = tc.Function.Name
				}
				cur.Function.Arguments += tc.Function.Arguments
			}
			if ch.FinishReason != "" {
				s.finish = ch.FinishReason
			}
		}
	}
	e := s.queue[0]
	s.queue = s.queue[1:]
	return e, nil
}

// end queues the tool calls, usage and stop of a finished response.
func (s *localStream) end() {
	s.done = true
	stop := stopEndTurn
	switch s.finish {
	case "tool_calls", "function_call":
		stop = "tool_use"
	case "length":
		stop = stopMaxTokens
	case "content_filter":
		stop = stopRefusal
	}
	if stop == stopEndTurn && len(s.order) > 0 {
		stop = "tool_use"
	}
	if stop == "tool_use" {
		for _, i := range s.order {
			c := s.calls[i]
			id := c.ID
			if id == "" {
				id = fmt.Sprintf("call_%d", i)
			}
			s.queue = append(s.queue, Event{ToolUse: &ToolUse{ID: id, Name: c.Function.Name, Input: localArguments(c.Function.Arguments)}})
		}
	}
	if s.usage != nil {
		s.queue = append(s.queue, Event{Usage: s.usage})
	}
	s.queue = append(s.queue, Event{Stop: stop})
}

// localArguments are a call's arguments as JSON; arguments that are not JSON are passed on as a string, which the
// tool's schema then refuses.
func localArguments(a string) json.RawMessage {
	if strings.TrimSpace(a) == "" {
		return json.RawMessage("{}")
	}
	if json.Valid([]byte(a)) {
		return json.RawMessage(a)
	}
	b, _ := json.Marshal(a)
	return b
}

// Spent is the usage the server reported before the stream broke, if any.
func (s *localStream) Spent() Usage {
	if s.usage == nil {
		return Usage{}
	}
	return *s.usage
}

func (s *localStream) Close() error { return s.body.Close() }
