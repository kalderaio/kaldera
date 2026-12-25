package assistant

import (
	"context"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"
)

// Replay plays recorded model responses in tests. Each turn of the recording is a list of responses, one per model call of the turn. The first call of a turn starts the next
// recorded turn (round robin); later calls of the same turn play its next response.
type Replay struct {
	Turns [][]Response `json:"turns"`

	mu       sync.Mutex
	next     int
	requests []Request
}

// Response is one recorded model response. DelayMS waits before each event, for cancellation and time caps.
type Response struct {
	Events  []Event `json:"events"`
	DelayMS int     `json:"delay_ms,omitempty"`
}

func (r *Replay) Name() string { return "replay" }

func (r *Replay) Caps() Caps { return Caps{ToolUse: true} }

// Requests are the requests the provider was given, in order.
func (r *Replay) Requests() []Request {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]Request(nil), r.requests...)
}

func (r *Replay) Stream(ctx context.Context, req Request) (Stream, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.requests = append(r.requests, req)
	if len(r.Turns) == 0 {
		return nil, errors.New("replay: nothing recorded")
	}
	// Calls already made in this turn: the assistant messages after the last message holding the question.
	step := 0
	for i := len(req.Messages) - 1; i >= 0 && !isQuestion(req.Messages[i]); i-- {
		if req.Messages[i].Role == "assistant" {
			step++
		}
	}
	if step == 0 {
		r.next++
	}
	turn := r.Turns[(r.next-1)%len(r.Turns)]
	if step >= len(turn) {
		return nil, fmt.Errorf("replay: the recorded turn has %d responses, call %d asked", len(turn), step+1)
	}
	return &replayStream{ctx: ctx, resp: turn[step]}, nil
}

// isQuestion reports whether m is a person's message rather than tool results.
func isQuestion(m Message) bool {
	if m.Role != "user" {
		return false
	}
	for _, c := range m.Content {
		if c.Type == "tool_result" {
			return false
		}
	}
	return true
}

type replayStream struct {
	ctx  context.Context
	resp Response
	i    int
}

func (s *replayStream) Next() (Event, error) {
	if s.i >= len(s.resp.Events) {
		return Event{}, io.EOF
	}
	if s.resp.DelayMS > 0 {
		select {
		case <-s.ctx.Done():
			return Event{}, s.ctx.Err()
		case <-time.After(time.Duration(s.resp.DelayMS) * time.Millisecond):
		}
	}
	if err := s.ctx.Err(); err != nil {
		return Event{}, err
	}
	e := s.resp.Events[s.i]
	s.i++
	return e, nil
}

func (s *replayStream) Close() error { return nil }
