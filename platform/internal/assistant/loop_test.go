package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

type recorder struct {
	mu  sync.Mutex
	evs []string
}

func (r *recorder) emit(event string, _ any) {
	r.mu.Lock()
	r.evs = append(r.evs, event)
	r.mu.Unlock()
}

func limits() turnLimits {
	return turnLimits{ToolCalls: 20, ToolTime: time.Second, ResultChars: 32000, InputLeft: 1e6, OutputLeft: 1e6, CostLeft: -1,
		Cost: func(Usage) float64 { return 0 }}
}

func request() Request {
	return Request{Model: "m", Tools: []ToolDef{{Name: "t", Stage: "read", InputSchema: json.RawMessage(`{"type":"object","properties":{"n":{"type":"integer"}}}`)}},
		Messages: []Message{{Role: "user", Content: []Content{{Type: "text", Text: "q"}}}}}
}

func runLoop(ctx context.Context, p Provider, ex Executor, lim turnLimits) (outcome, []string) {
	r := &recorder{}
	l := &loop{provider: p, executor: ex, token: "tok", now: time.Now}
	return l.run(ctx, request(), lim, r.emit), r.evs
}

func TestLoopStops(t *testing.T) {
	tool := ToolUse{ID: "1", Name: "t", Input: json.RawMessage(`{"n":1}`)}
	cases := map[string]struct {
		resp []Response
		lim  func(*turnLimits)
		want string
	}{
		"end":        {[]Response{say("hi", small)}, nil, stopEndTurn},
		"refusal":    {[]Response{{Events: []Event{{Text: "no"}, {Stop: "refusal"}}}}, nil, stopRefusal},
		"max tokens": {[]Response{{Events: []Event{{Text: "long"}, {Stop: "max_tokens"}}}}, nil, stopMaxTokens},
		"no stop":    {[]Response{{Events: []Event{{Text: "cut"}}}}, nil, stopError},
		"input cap":  {[]Response{useTools(Usage{Input: 900}, tool), say("x", small)}, func(l *turnLimits) { l.InputLeft = 500 }, stopTokens},
		"cost cap": {[]Response{useTools(small, tool), say("x", small)}, func(l *turnLimits) {
			l.CostLeft = 0.5
			l.Cost = func(u Usage) float64 { return float64(u.Output) / 10 }
		}, stopTokens},
		"no output left": {[]Response{say("x", small)}, func(l *turnLimits) { l.OutputLeft = 0 }, stopTokens},
		"tool calls":     {[]Response{useTools(small, tool, tool)}, func(l *turnLimits) { l.ToolCalls = 1 }, stopToolCalls},
		"two rounds":     {[]Response{useTools(small, tool), useTools(small, tool), say("done", small)}, nil, stopEndTurn},
	}
	for name, c := range cases {
		lim := limits()
		if c.lim != nil {
			c.lim(&lim)
		}
		ex := &fakeExecutor{}
		out, _ := runLoop(context.Background(), &Replay{Turns: [][]Response{c.resp}}, ex, lim)
		if out.Stop != c.want {
			t.Errorf("%s: stop %s, want %s (%v)", name, out.Stop, c.want, out.Err)
		}
	}
}

func TestLoopTurnTimeAndCancel(t *testing.T) {
	slow := []Response{{DelayMS: 50, Events: []Event{{Text: "a"}, {Text: "b"}, {Text: "c"}, {Stop: "end_turn"}}}}
	ctx, cancel := context.WithTimeoutCause(context.Background(), 70*time.Millisecond, errTurnTime)
	defer cancel()
	out, _ := runLoop(ctx, &Replay{Turns: [][]Response{slow}}, &fakeExecutor{}, limits())
	if out.Stop != stopTime || out.Text != "a" {
		t.Errorf("time: %s %q", out.Stop, out.Text)
	}
	ctx2, cancel2 := context.WithCancelCause(context.Background())
	time.AfterFunc(70*time.Millisecond, func() { cancel2(errCancelled) })
	out, _ = runLoop(ctx2, &Replay{Turns: [][]Response{slow}}, &fakeExecutor{}, limits())
	if out.Stop != stopCancelled || out.Text != "a" {
		t.Errorf("cancel: %s %q", out.Stop, out.Text)
	}
}

func TestLoopToolTimeAndClip(t *testing.T) {
	tool := ToolUse{ID: "1", Name: "t", Input: json.RawMessage(`{}`)}
	rep := &Replay{Turns: [][]Response{{useTools(small, tool), say("ok", small)}}}
	lim := limits()
	lim.ToolTime = 20 * time.Millisecond
	out, evs := runLoop(context.Background(), rep, &fakeExecutor{sleep: time.Second}, lim)
	if out.Stop != stopEndTurn || len(out.Tools) != 1 || out.Tools[0].OK {
		t.Fatalf("%+v", out)
	}
	res := rep.Requests()[1].Messages[2].Content[0]
	if !res.IsError || !strings.Contains(res.Text, "too long") {
		t.Errorf("%+v", res)
	}
	if strings.Join(evs, ",") != "text.delta,tool.started,tool.finished,text.delta" {
		t.Errorf("%v", evs)
	}

	rep = &Replay{Turns: [][]Response{{useTools(small, tool), say("ok", small)}}}
	lim = limits()
	lim.ResultChars = 5
	runLoop(context.Background(), rep, &fakeExecutor{}, lim)
	if got := rep.Requests()[1].Messages[2].Content[0].Text; !strings.HasPrefix(got, `{"tot`) || !strings.Contains(got, "[cut") {
		t.Errorf("clipped %q", got)
	}
}

type failing struct{}

func (failing) Name() string { return "failing" }
func (failing) Caps() Caps   { return Caps{} }
func (failing) Stream(context.Context, Request) (Stream, error) {
	return nil, errors.New("connection refused")
}

func TestLoopProviderError(t *testing.T) {
	out, _ := runLoop(context.Background(), failing{}, &fakeExecutor{}, limits())
	if out.Stop != stopError || out.Err == nil {
		t.Errorf("%+v", out)
	}
}

func TestCheckInput(t *testing.T) {
	schema := json.RawMessage(`{"type":"object","additionalProperties":false,"required":["id"],"properties":{
		"id":{"type":"string"},"limit":{"type":"integer"},"mode":{"type":"string","enum":["a","b"]},"x":{"type":["number","null"]}}}`)
	for in, ok := range map[string]bool{
		`{"id":"e1"}`:                        true,
		`{"id":"e1","limit":5,"mode":"a"}`:   true,
		`{"id":"e1","x":null}`:               true,
		`{"id":"e1","x":1.5}`:                true,
		``:                                   false,
		`{}`:                                 false,
		`[]`:                                 false,
		`{"id":1}`:                           false,
		`{"id":"e1","limit":1.5}`:            false,
		`{"id":"e1","mode":"c"}`:             false,
		`{"id":"e1","path":"/v1/../secret"}`: false,
	} {
		if err := checkInput(schema, json.RawMessage(in)); (err == nil) != ok {
			t.Errorf("%s: %v", in, err)
		}
	}
}

func TestReplayPlaysTurnsInOrder(t *testing.T) {
	r := &Replay{Turns: [][]Response{{say("one", small)}, {say("two", small)}}}
	first := func(msgs []Message) string {
		s, err := r.Stream(context.Background(), Request{Messages: msgs})
		if err != nil {
			t.Fatal(err)
		}
		e, _ := s.Next()
		return e.Text
	}
	q := Message{Role: "user", Content: []Content{{Type: "text", Text: "q"}}}
	if a, b, c := first([]Message{q}), first([]Message{q}), first([]Message{q}); a != "one" || b != "two" || c != "one" {
		t.Errorf("%s %s %s", a, b, c)
	}
	if _, err := r.Stream(context.Background(), Request{Messages: []Message{q, {Role: "assistant"}, {Role: "user", Content: []Content{{Type: "tool_result"}}}}}); err == nil {
		t.Error("a second call of a one-response turn played")
	}
}

func TestSSEFrame(t *testing.T) {
	got := frame("text.delta", map[string]string{"text": "line one\nline \"two\""})
	want := "event: text.delta\ndata: {\"text\":\"line one\\nline \\\"two\\\"\",\"type\":\"text.delta\"}\n\n"
	if got != want {
		t.Errorf("%q\nwant %q", got, want)
	}
	if got := frame("turn.finished", map[string]string{"stop": "end_turn"}); strings.Count(got, "\n") != 3 {
		t.Errorf("%q", got)
	}
}

type executorFunc func(ctx context.Context, c Call) Result

func (f executorFunc) Execute(ctx context.Context, _ string, c Call) Result { return f(ctx, c) }

// Views and drafts appear in the answer in the order the model asked for them, however long each takes, while reads
// still run side by side.
func TestDispatchPlacesInOrder(t *testing.T) {
	schema := json.RawMessage(`{"type":"object","properties":{}}`)
	offered := map[string]ToolDef{"read": {Name: "read", Stage: "read", InputSchema: schema},
		"show": {Name: "show", Stage: "view", InputSchema: schema}, "draft": {Name: "draft", Stage: "draft", InputSchema: schema}}
	var mu sync.Mutex
	var placed []string
	var reads sync.WaitGroup
	reads.Add(2)
	ex := executorFunc(func(ctx context.Context, c Call) Result {
		if c.Tool.Stage == "read" {
			reads.Done()
			met := make(chan struct{})
			go func() { reads.Wait(); close(met) }()
			select {
			case <-met:
				return Result{OK: true}
			case <-ctx.Done():
				return Result{Content: "the reads did not run side by side"}
			}
		}
		if c.ID == "1" {
			time.Sleep(20 * time.Millisecond)
		}
		mu.Lock()
		defer mu.Unlock()
		placed = append(placed, c.ID)
		return Result{OK: true}
	})
	var uses []ToolUse
	for i, name := range []string{"read", "show", "draft", "read", "show", "show"} {
		uses = append(uses, ToolUse{ID: string(rune('0' + i)), Name: name, Input: json.RawMessage(`{}`)})
	}
	l := &loop{executor: ex, now: time.Now}
	var out outcome
	for i, r := range l.dispatch(context.Background(), uses, offered, limits(), (&recorder{}).emit, &out) {
		if r.ID != uses[i].ID || r.IsError {
			t.Errorf("result %d: %+v", i, r)
		}
	}
	if got := strings.Join(placed, ""); got != "1245" {
		t.Errorf("placed in the order %s, want 1245", got)
	}
}
