package assistant

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"sync"
	"time"
)

// Why a turn's context ended, besides the person leaving.
var (
	errCancelled = errors.New("cancelled")
	errTurnTime  = errors.New("the turn's time is up")
)

// Stop reasons, as the stream's turn.finished and the stored turn give them.
const (
	stopEndTurn   = "end_turn"
	stopCancelled = "cancelled"
	stopRefusal   = "refusal"
	stopMaxTokens = "max_tokens"
	stopToolCalls = "cap_tool_calls"
	stopTokens    = "cap_tokens"
	stopTime      = "cap_time"
	stopError     = "error"
)

// emitter writes one stream event; it is safe for concurrent use.
type emitter func(event string, data any)

// turnLimits are what one turn may still use.
type turnLimits struct {
	ToolCalls   int
	ToolTime    time.Duration
	ResultChars int
	InputLeft   int64
	OutputLeft  int64
	// CostLeft is USD; negative is no cap.
	CostLeft float64
	Cost     func(Usage) float64
}

// toolRecord is one call as stored: never the token, the content sent to the model only as its digest.
type toolRecord struct {
	Call   string          `json:"call"`
	Tool   string          `json:"tool"`
	Op     string          `json:"op,omitempty"`
	Route  string          `json:"route,omitempty"`
	Input  json.RawMessage `json:"input"`
	OK     bool            `json:"ok"`
	Status int             `json:"status,omitempty"`
	MS     int64           `json:"ms"`
	Digest string          `json:"digest,omitempty"`
	Data   json.RawMessage `json:"-"`
	At     time.Time       `json:"-"`
}

type outcome struct {
	Text  string
	Stop  string
	Tools []toolRecord
	Usage Usage
	Cost  float64
	// Err is the provider's failure when Stop is error.
	Err error
}

type loop struct {
	provider Provider
	executor Executor
	// token is the person's delegated token for this turn; it lives only here.
	token string
	now   func() time.Time
}

// run plays one turn: model calls and tool calls in rounds until the model ends its answer or a cap stops it.
func (l *loop) run(ctx context.Context, req Request, lim turnLimits, emit emitter) outcome {
	var out outcome
	var text strings.Builder
	offered := map[string]ToolDef{}
	for _, t := range req.Tools {
		offered[t.Name] = t
	}
	stopFor := func(err error) string {
		switch context.Cause(ctx) {
		case errTurnTime:
			return stopTime
		case nil:
			out.Err = err
			return stopError
		default:
			return stopCancelled
		}
	}
	for {
		if ctx.Err() != nil {
			out.Stop = stopFor(nil)
			break
		}
		req.MaxTokens = int(min(lim.OutputLeft-out.Usage.Output, 16_000))
		if req.MaxTokens <= 0 {
			out.Stop = stopTokens
			break
		}
		roundText, uses, reply, stop, err := l.respond(ctx, req, &out, emit)
		text.WriteString(roundText)
		if err != nil {
			out.Stop = stopFor(err)
			break
		}
		out.Cost = lim.Cost(out.Usage)
		over := out.Usage.Input+out.Usage.CacheWrite > lim.InputLeft || out.Usage.Output > lim.OutputLeft ||
			(lim.CostLeft >= 0 && out.Cost > lim.CostLeft)
		switch {
		case stop == stopRefusal || stop == stopMaxTokens:
			out.Stop = stop
		case over:
			out.Stop = stopTokens
		case len(uses) == 0:
			out.Stop = stopEndTurn
		case len(out.Tools)+len(uses) > lim.ToolCalls:
			out.Stop = stopToolCalls
		}
		if out.Stop != "" {
			break
		}
		results := l.dispatch(ctx, uses, offered, lim, emit, &out)
		assistant := Message{Role: "assistant", Content: reply}
		if reply == nil {
			if roundText != "" {
				assistant.Content = append(assistant.Content, Content{Type: "text", Text: roundText})
			}
			for _, u := range uses {
				assistant.Content = append(assistant.Content, Content{Type: "tool_use", ID: u.ID, Name: u.Name, Input: u.Input})
			}
		}
		req.Messages = append(req.Messages, assistant, Message{Role: "user", Content: results})
	}
	out.Text = text.String()
	out.Cost = lim.Cost(out.Usage)
	return out
}

// respond streams one model response, forwarding its text.
func (l *loop) respond(ctx context.Context, req Request, out *outcome, emit emitter) (string, []ToolUse, []Content, string, error) {
	s, err := l.provider.Stream(ctx, req)
	if err != nil {
		return "", nil, nil, "", err
	}
	defer s.Close()
	var text strings.Builder
	var uses []ToolUse
	var reply []Content
	stop := ""
	counted := false
	for {
		e, err := s.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			if sp, ok := s.(Spender); ok && !counted {
				out.Usage.add(sp.Spent())
			}
			return text.String(), nil, nil, "", err
		}
		switch {
		case e.Text != "":
			text.WriteString(e.Text)
			emit("text.delta", map[string]string{"text": e.Text})
		case e.ToolUse != nil:
			uses = append(uses, *e.ToolUse)
		case e.Usage != nil:
			out.Usage.add(*e.Usage)
			counted = true
		case e.Reply != nil:
			reply = e.Reply
		case e.Stop != "":
			stop = e.Stop
		}
	}
	if stop == "" {
		return text.String(), nil, nil, "", errors.New("the response ended without a stop reason")
	}
	if stop != "tool_use" {
		uses = nil
	}
	return text.String(), uses, reply, stop, nil
}

// places tells whether a tool puts a block in the answer.
func places(t ToolDef) bool { return t.Stage == "view" || t.Stage == "draft" }

// dispatch runs a round's tool calls side by side and returns their results in the order asked. Calls that place a
// block in the answer run one after another, so the person sees the blocks in the order asked too.
func (l *loop) dispatch(ctx context.Context, uses []ToolUse, offered map[string]ToolDef, lim turnLimits, emit emitter, out *outcome) []Content {
	results := make([]Content, len(uses))
	records := make([]toolRecord, len(uses))
	var wg sync.WaitGroup
	var last chan struct{} // closed when the latest placing call is done
	for i, u := range uses {
		t, ok := offered[u.Name]
		label := t.Description
		if !ok {
			label = u.Name
		}
		emit("tool.started", map[string]string{"call": u.ID, "tool": u.Name, "label": label})
		var before, done chan struct{}
		if places(t) {
			before, done = last, make(chan struct{})
			last = done
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			if done != nil {
				defer close(done)
			}
			if before != nil {
				<-before
			}
			start := l.now()
			rec := toolRecord{Call: u.ID, Tool: u.Name, Op: t.Op, Input: u.Input, At: start}
			var res Result
			switch err := checkInput(t.InputSchema, u.Input); {
			case !ok:
				res.Content = `{"error":"no such tool in this turn"}`
			case err != nil:
				res.Content = errorContent(err.Error())
			default:
				tctx, cancel := context.WithTimeout(ctx, lim.ToolTime)
				res = l.executor.Execute(tctx, l.token, Call{ID: u.ID, Tool: t, Input: u.Input})
				if tctx.Err() != nil && ctx.Err() == nil {
					res = Result{Content: `{"error":"the tool took too long"}`, Route: res.Route}
				}
				cancel()
			}
			rec.OK, rec.Route, rec.Status, rec.Data = res.OK, res.Route, res.Status, res.Data
			rec.MS = l.now().Sub(start).Milliseconds()
			content := clip(res.Content, lim.ResultChars)
			sum := sha256.Sum256([]byte(content))
			rec.Digest = hex.EncodeToString(sum[:])
			records[i] = rec
			results[i] = Content{Type: "tool_result", ID: u.ID, Text: content, IsError: !res.OK}
			emit("tool.finished", map[string]any{"call": u.ID, "ok": res.OK, "ms": rec.MS})
		}()
	}
	wg.Wait()
	out.Tools = append(out.Tools, records...)
	return results
}

func errorContent(msg string) string {
	b, _ := json.Marshal(map[string]string{"error": msg})
	return string(b)
}

// clip cuts a tool result to what the model may get, marking the cut.
func clip(s string, n int) string {
	if n <= 0 || len(s) <= n {
		return s
	}
	cut := n
	for cut > 0 && !utf8Start(s[cut]) {
		cut--
	}
	return s[:cut] + "\n[cut: the result is longer than this turn may read]"
}

func utf8Start(b byte) bool { return b&0xC0 != 0x80 }
