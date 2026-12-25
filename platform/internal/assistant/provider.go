package assistant

import (
	"context"
	"encoding/json"
	"errors"
)

// Provider is a model behind the assistant: Claude, an on-site server, a recording in tests, or none.
type Provider interface {
	Name() string
	Caps() Caps
	// Stream starts one model response. The stream ends with io.EOF after a Stop event.
	Stream(ctx context.Context, req Request) (Stream, error)
}

type Caps struct {
	Images      bool
	ToolUse     bool
	PromptCache bool
	MaxContext  int
}

// Request is provider-neutral.
type Request struct {
	Model     string
	Effort    string
	System    []SystemBlock
	Tools     []ToolDef
	Messages  []Message
	MaxTokens int
}

type SystemBlock struct {
	Text  string
	Cache bool
}

type Message struct {
	Role    string // user or assistant
	Content []Content
}

// Content is one part of a message: text, image, tool_use or tool_result.
type Content struct {
	Type      string          `json:"type"`
	Text      string          `json:"text,omitempty"`
	MediaType string          `json:"media_type,omitempty"`
	Data      string          `json:"data,omitempty"`
	ID        string          `json:"id,omitempty"`
	Name      string          `json:"name,omitempty"`
	Input     json.RawMessage `json:"input,omitempty"`
	IsError   bool            `json:"is_error,omitempty"`
	// Raw is a block only its provider reads (Type "raw"), such as a signed thinking block sent back within a turn.
	Raw   json.RawMessage `json:"raw,omitempty"`
	Cache bool            `json:"-"`
}

// Stream yields a response's events in order.
type Stream interface {
	Next() (Event, error)
	Close() error
}

// Spender is a stream that can tell the tokens a response used before it broke off, which are billed all the same.
type Spender interface {
	Spent() Usage
}

// Event is one piece of a response. Exactly one field is set.
type Event struct {
	Text    string   `json:"text,omitempty"`
	ToolUse *ToolUse `json:"tool_use,omitempty"`
	Usage   *Usage   `json:"usage,omitempty"`
	// Stop is end_turn, tool_use, max_tokens or refusal.
	Stop string `json:"stop,omitempty"`
	// Reply, sent before Stop by a provider that needs it, is the response as it must be sent back in the next call of
	// the turn; without it the text and tool calls are.
	Reply []Content `json:"reply,omitempty"`
}

type ToolUse struct {
	ID    string          `json:"id"`
	Name  string          `json:"name"`
	Input json.RawMessage `json:"input"`
}

// Usage is a response's tokens.
type Usage struct {
	Input      int64 `json:"input"`
	Output     int64 `json:"output"`
	CacheRead  int64 `json:"cache_read"`
	CacheWrite int64 `json:"cache_write"`
}

func (u *Usage) add(v Usage) {
	u.Input += v.Input
	u.Output += v.Output
	u.CacheRead += v.CacheRead
	u.CacheWrite += v.CacheWrite
}

// ErrOff is what the off provider answers every request with.
var ErrOff = errors.New("the assistant is off at this site")

// Off is the provider of a site that has none: the service runs, conversations stay readable, no turn runs.
type Off struct{}

func (Off) Name() string { return "off" }

func (Off) Caps() Caps { return Caps{} }

func (Off) Stream(context.Context, Request) (Stream, error) { return nil, ErrOff }
