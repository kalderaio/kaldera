package assistant

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"testing"
	"time"
)

func TestCostMaths(t *testing.T) {
	s := Settings{Prices: map[string]Price{
		"deep":  {Input: 4, Output: 20, CacheRead: 0.2, CacheWrite: 5},
		"chat":  {Input: 2, Output: 10},
		"light": {Input: 0.1, Output: 0.5, CacheRead: 0.01, CacheWrite: 0.125},
	}}
	million := Usage{Input: 1e6, Output: 1e6, CacheRead: 1e6, CacheWrite: 1e6}
	for model, want := range map[string]float64{
		"deep":    4 + 20 + 0.2 + 5,
		"chat":    2 + 10 + 0.2 + 2.5, // cache prices left out: 0.1 and 1.25 times input
		"light":   0.1 + 0.5 + 0.01 + 0.125,
		"on-site": 0,
	} {
		if got := s.cost(model, million); math.Abs(got-want) > 1e-9 {
			t.Errorf("%s: %v, want %v", model, got, want)
		}
	}
	if got := s.cost("deep", Usage{Input: 1200, Output: 300, CacheRead: 50_000, CacheWrite: 8000}); math.Abs(got-(1200*4+300*20+50_000*0.2+8000*5)/1e6) > 1e-12 {
		t.Errorf("a turn: %v", got)
	}
}

func TestUsageByDayPersonAndModel(t *testing.T) {
	fx := newFixture(t)
	ctx := context.Background()
	d1 := day(fx.clock)
	d0 := d1.AddDate(0, 0, -1)
	rows := []UsageRow{
		{Day: d0, Person: "user:a", Provider: "claude", Model: "chat", Turn: "t1", Turns: 1, ToolCalls: 2, Usage: Usage{Input: 10, Output: 1}, Cost: 1},
		{Day: d1, Person: "user:a", Provider: "claude", Model: "chat", Turn: "t2", Turns: 1, Usage: Usage{Input: 20, Output: 2}, Cost: 2},
		{Day: d1, Person: "user:a", Provider: "claude", Model: "light", Turn: "t2", Usage: Usage{Input: 5}, Cost: 0.5},
		{Day: d1, Person: "user:b", Provider: "claude", Model: "deep", Turn: "t3", Turns: 1, Usage: Usage{Input: 40, Output: 4}, Cost: 4},
	}
	for _, r := range rows {
		if err := fx.store.AddUsage(ctx, r); err != nil {
			t.Fatal(err)
		}
	}
	olga := fx.token(owner)
	type out struct {
		Rows  []usageOut
		Total usageOut
	}
	q := "/v1/usage?from=" + d0.Format(time.DateOnly) + "&to=" + d1.Format(time.DateOnly)
	var got out
	fx.json("GET", q+"&by=day,person,model", olga, nil, 200, &got)
	if len(got.Rows) != 4 || got.Rows[0].Day != d1.Format(time.DateOnly) || got.Rows[3].Day != d0.Format(time.DateOnly) ||
		got.Rows[0].Person != "user:a" || got.Rows[0].Model != "chat" || got.Rows[1].Model != "light" || got.Rows[2].Person != "user:b" {
		t.Errorf("by day, person and model: %+v", got.Rows)
	}
	if got.Total.Turns != 3 || got.Total.ToolCalls != 2 || got.Total.InputTokens != 75 || math.Abs(got.Total.Cost-7.5) > 1e-9 {
		t.Errorf("total %+v", got.Total)
	}

	got = out{}
	fx.json("GET", q+"&by=model&person=user:a", olga, nil, 200, &got)
	if len(got.Rows) != 2 || got.Rows[0].Model != "chat" || got.Rows[0].Turns != 2 || got.Rows[0].Cost != 3 || got.Rows[1].Model != "light" ||
		got.Rows[1].Turns != 0 || got.Total.Cost != 3.5 {
		t.Errorf("one person by model: %+v %+v", got.Rows, got.Total)
	}

	got = out{}
	fx.json("GET", q+"&by=person", olga, nil, 200, &got)
	if len(got.Rows) != 2 || got.Rows[0].Person != "user:a" || got.Rows[0].Day != "" || got.Rows[1].Cost != 4 {
		t.Errorf("by person: %+v", got.Rows)
	}
	for _, by := range []string{"week", "day,day", "day,", "model,week"} {
		if code, _ := fx.do("GET", q+"&by="+by, olga, nil); code != 400 {
			t.Errorf("by=%s: %d", by, code)
		}
	}
}

// byModel answers the light model's requests itself and passes the rest to the turn's provider.
type byModel struct {
	Provider
	light string
	title Response
	asked chan Request
}

func (b *byModel) Stream(ctx context.Context, req Request) (Stream, error) {
	if req.Model == b.light {
		b.asked <- req
		return (&Replay{Turns: [][]Response{{b.title}}}).Stream(ctx, req)
	}
	return b.Provider.Stream(ctx, req)
}

// With a light model in the settings, it names a new conversation; its tokens are the person's, under its own model.
func TestLightModelNamesTheConversation(t *testing.T) {
	fx := newFixture(t, []Response{say("Quiet.", small)})
	titler := &byModel{Provider: fx.replay, light: "light-model", asked: make(chan Request, 1),
		title: say("Overnight seismicity at Volcano 1", Usage{Input: 50, Output: 8})}
	fx.svc.Provider = func(Settings) Provider { return titler }
	fx.settings(func(s *Settings) {
		s.Models = Tasks{Chat: "chat-model", Light: "light-model"}
		s.Effort.Light = "low"
		s.Prices = map[string]Price{"light-model": {Input: 0.1, Output: 0.5}}
	})
	ana := fx.token(analyst)
	id := fx.conversation(ana)
	if code, _, b := fx.ask(ana, id, map[string]any{"text": "what happened overnight at volcano1?\nwith counts"}); code != 200 {
		t.Fatal(code, string(b))
	}
	req := <-titler.asked
	if req.Effort != "low" || len(req.Tools) != 0 || req.Messages[0].Content[0].Text != "what happened overnight at volcano1?\nwith counts" {
		t.Errorf("title request %+v", req)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		c, err := fx.store.Conversation(context.Background(), id)
		if err == nil && c.Title == "Overnight seismicity at Volcano 1" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("title %q", c.Title)
		}
		time.Sleep(10 * time.Millisecond)
	}
	var got struct{ Rows []usageOut }
	fx.json("GET", "/v1/usage?by=model", fx.token(owner), nil, 200, &got)
	var light *usageOut
	for i := range got.Rows {
		if got.Rows[i].Model == "light-model" {
			light = &got.Rows[i]
		}
	}
	if light == nil || light.Turns != 0 || light.InputTokens != 50 || math.Abs(light.Cost-(50*0.1+8*0.5)/1e6) > 1e-12 {
		t.Errorf("light model usage %+v in %+v", light, got.Rows)
	}
}

func TestVersionDetails(t *testing.T) {
	fx := newFixture(t)
	fx.svc.Provider = (&Providers{}).For
	fx.settings(func(s *Settings) {
		s.Provider = ProviderSettings{Kind: "claude"}
		s.Models = Tasks{Chat: "chat-model", Deep: "deep-model"}
		s.Prices = map[string]Price{"chat-model": {Input: 1, Output: 1}, "deep-model": {Input: 1, Output: 1}}
	})
	got := fx.svc.VersionDetails()
	if got["mode"] != "claude" || got["platform"] != "anthropic" || got["model.chat"] != "chat-model" || got["model.deep"] != "deep-model" || len(got) != 4 {
		t.Errorf("details %v", got)
	}
	fx.settings(func(s *Settings) {})
	if got := fx.svc.VersionDetails(); got["mode"] != "off" || len(got) != 1 {
		t.Errorf("off: %v", got)
	}
}

// The development seed parses, prices every model it names, and leaves the assistant off until a site picks a provider.
func TestDevelopmentSeed(t *testing.T) {
	b, err := os.ReadFile("../../../deploy/local/config/assistant.json")
	if err != nil {
		t.Fatal(err)
	}
	var ex struct{ Scopes map[string]json.RawMessage }
	if err := json.Unmarshal(b, &ex); err != nil {
		t.Fatal(err)
	}
	s, err := ParseSettings(ex.Scopes[DefaultScope])
	if err != nil {
		t.Fatal(err)
	}
	if s.Provider.Kind != "off" {
		t.Errorf("provider %s", s.Provider.Kind)
	}
	s.Provider.Kind = "claude"
	if err := s.check(); err != nil {
		t.Errorf("switched to claude: %v", err)
	}
}
