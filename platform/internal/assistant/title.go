package assistant

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"strings"
	"time"
)

const titlePrompt = `Write a title of at most eight words for a conversation that starts with the question below, in the
question's language. Answer with the title only: no quotes, no full stop.`

// nameConversation replaces a new conversation's first-line title with one the light model writes, when the settings
// name a light model. Its tokens count towards the person's day like a turn's; a title the person set meanwhile stays.
func (s *Service) nameConversation(turn TurnRow, first string, p Provider, set Settings) {
	model := set.Models.Light
	if model == "" {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		req := Request{Model: model, Effort: set.Effort.Light, MaxTokens: 1024, System: []SystemBlock{{Text: titlePrompt}},
			Messages: []Message{{Role: "user", Content: []Content{{Type: "text", Text: turn.Question}}}}}
		text, u, err := complete(ctx, p, req)
		if u != (Usage{}) {
			row := UsageRow{Day: day(s.now()), Person: turn.Owner, Provider: p.Name(), Model: model, Turn: turn.ID, Usage: u, Cost: set.cost(model, u)}
			if err := s.Store.AddUsage(ctx, row); err != nil {
				slog.Warn("assistant: a title's usage was not stored", "turn", turn.ID, "err", err)
			}
		}
		if err != nil {
			slog.Warn("assistant: the light model wrote no title", "turn", turn.ID, "provider", p.Name(), "err", err)
			return
		}
		title := titleOf(strings.Trim(strings.TrimSpace(text), `"'.`))
		if title == "" {
			return
		}
		if cur, err := s.Store.Conversation(ctx, turn.Conversation); err == nil && cur.Title == first {
			_ = s.Store.RenameConversation(ctx, turn.Conversation, title, s.now())
		}
	}()
}

// complete is one model response without tools: its text, usage and an error unless it ended its answer.
func complete(ctx context.Context, p Provider, req Request) (string, Usage, error) {
	var text strings.Builder
	var u Usage
	st, err := p.Stream(ctx, req)
	if err != nil {
		return "", u, err
	}
	defer st.Close()
	stop := ""
	for {
		e, err := st.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "", u, err
		}
		text.WriteString(e.Text)
		if e.Usage != nil {
			u.add(*e.Usage)
		}
		if e.Stop != "" {
			stop = e.Stop
		}
	}
	if stop != stopEndTurn {
		return "", u, errors.New("the response stopped with " + cmpOr(stop, "no reason"))
	}
	return text.String(), u, nil
}
