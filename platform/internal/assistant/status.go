package assistant

import (
	"context"
	"net/http"
	"strings"
	"time"
)

// allowance is what a person has left today. Input counts uncached and cache-written tokens; cache reads count only
// in cost.
type allowance struct {
	Input      int64
	Output     int64
	Cost       *float64
	SiteLeft   *float64
	SiteCapped bool
}

func (s *Service) allowance(ctx context.Context, person string, set Settings) (allowance, error) {
	now := s.now()
	u, cost, err := s.Store.Spent(ctx, person, now)
	if err != nil {
		return allowance{}, err
	}
	l := set.Limits
	a := allowance{Input: max(0, l.PersonInputTokensDay-u.Input-u.CacheWrite), Output: max(0, l.PersonOutputTokensDay-u.Output)}
	if l.PersonCostDay > 0 {
		left := max(0, l.PersonCostDay-cost)
		a.Cost = &left
	}
	if l.SiteCostDay > 0 {
		_, site, err := s.Store.Spent(ctx, "", now)
		if err != nil {
			return allowance{}, err
		}
		left := max(0, l.SiteCostDay-site)
		a.SiteLeft, a.SiteCapped = &left, left <= 0
	}
	return a, nil
}

func (c *call) status() {
	set := c.s.settings()
	p := c.s.provider(set)
	left := must(c.s.allowance(c.ctx(), c.token.Principal, set))
	turnTime := time.Duration(set.Limits.TurnSeconds) * time.Second
	running := must(c.s.Store.RunningTurn(c.ctx(), c.token.Principal, c.now.Add(-turnTime-time.Minute)))
	a := map[string]any{"input_tokens": left.Input, "output_tokens": left.Output, "site_capped": left.SiteCapped}
	if left.Cost != nil {
		a["cost"] = *left.Cost
	}
	out := map[string]any{
		"mode":         p.Name(),
		"models":       set.Models,
		"images":       imagesAllowed(set, p),
		"languages":    set.Languages,
		"allowance":    a,
		"running_turn": nil,
	}
	if running != "" {
		out["running_turn"] = running
	}
	c.reply(http.StatusOK, out)
}

func (c *call) tools() {
	out := []map[string]string{}
	for _, t := range c.offered(c.s.settings()) {
		m := map[string]string{"name": t.Name, "stage": t.Stage, "description": t.Description}
		if t.Op != "" {
			m["op"] = t.Op
		}
		out = append(out, m)
	}
	c.reply(http.StatusOK, map[string]any{"tools": out})
}

type usageOut struct {
	Day              string  `json:"day,omitempty"`
	Person           string  `json:"person,omitempty"`
	Provider         string  `json:"provider,omitempty"`
	Model            string  `json:"model,omitempty"`
	Turns            int     `json:"turns"`
	ToolCalls        int     `json:"tool_calls"`
	InputTokens      int64   `json:"input_tokens"`
	OutputTokens     int64   `json:"output_tokens"`
	CacheReadTokens  int64   `json:"cache_read_tokens"`
	CacheWriteTokens int64   `json:"cache_write_tokens"`
	Cost             float64 `json:"cost"`
}

func usageJSON(r UsageRow) usageOut {
	out := usageOut{Person: r.Person, Provider: r.Provider, Model: r.Model, Turns: r.Turns, ToolCalls: r.ToolCalls, InputTokens: r.Input,
		OutputTokens: r.Output, CacheReadTokens: r.CacheRead, CacheWriteTokens: r.CacheWrite, Cost: r.Cost}
	if !r.Day.IsZero() {
		out.Day = r.Day.Format(time.DateOnly)
	}
	return out
}

func (c *call) usage() {
	q := c.r.URL.Query()
	to := day(c.now)
	if v := q.Get("to"); v != "" {
		t, err := time.Parse(time.DateOnly, v)
		if err != nil {
			bad("to must be a date")
		}
		to = t
	}
	from := to.AddDate(0, 0, -29)
	if v := q.Get("from"); v != "" {
		t, err := time.Parse(time.DateOnly, v)
		if err != nil {
			bad("from must be a date")
		}
		from = t
	}
	if from.After(to) || to.Sub(from) > 3*366*24*time.Hour {
		bad("from must be on or before to, within three years")
	}
	by := q.Get("by")
	if by == "" {
		by = "day"
	}
	seen := map[string]bool{}
	for _, k := range strings.Split(by, ",") {
		if (k != "day" && k != "person" && k != "model") || seen[k] {
			bad("by is one or more of day, person and model, comma-separated")
		}
		seen[k] = true
	}
	var rows []UsageRow
	if person := q.Get("person"); person != "" {
		for _, r := range must(c.s.Store.Usage(c.ctx(), from, to, by+",person")) {
			if r.Person == person {
				rows = append(rows, r)
			}
		}
		rows = sumUsage(rows, by)
	} else {
		rows = must(c.s.Store.Usage(c.ctx(), from, to, by))
	}
	out := make([]usageOut, 0, len(rows))
	var total UsageRow
	for _, r := range rows {
		out = append(out, usageJSON(r))
		total.Turns += r.Turns
		total.ToolCalls += r.ToolCalls
		total.Usage.add(r.Usage)
		total.Cost += r.Cost
	}
	c.reply(http.StatusOK, map[string]any{"rows": out, "total": usageJSON(total)})
}
