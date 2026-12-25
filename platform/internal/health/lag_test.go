package health

import (
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/kafkastats"
)

func secs(s float64) *float64 { return &s }

func lagView(groups ...kafkastats.GroupView) kafkastats.View {
	at := time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC)
	return kafkastats.View{Configured: true, At: &at,
		Topics: []kafkastats.TopicView{{Name: "waveform.mseed.v1", RetentionMs: (7 * 24 * time.Hour).Milliseconds()}, {Name: "short", RetentionMs: time.Hour.Milliseconds()}},
		Groups: groups}
}

func group(id string, members int, topics ...kafkastats.GroupTopicView) kafkastats.GroupView {
	return kafkastats.GroupView{ID: id, State: "Stable", Members: members, Topics: topics}
}

func TestLagIncidents(t *testing.T) {
	rules := LagRules{Groups: map[string]string{"detector": "1m", "scratch": "off"}}
	v := lagView(
		group("wavearchive", 2, kafkastats.GroupTopicView{Topic: "waveform.mseed.v1", Lag: 10, LagSeconds: secs(5)}),
		group("detector", 1, kafkastats.GroupTopicView{Topic: "waveform.mseed.v1", Lag: 900, LagSeconds: secs(120)}),
		group("projector", 0, kafkastats.GroupTopicView{Topic: "waveform.mseed.v1", Lag: 5e6, LagSeconds: secs(3600)}),
		group("short-reader", 1, kafkastats.GroupTopicView{Topic: "short", Lag: 100, LagSeconds: secs(14 * 60)}),
		group("lost", 1, kafkastats.GroupTopicView{Topic: "waveform.mseed.v1", Lag: 3, LagSeconds: secs(1), Expired: 42}),
		group("scratch", 0, kafkastats.GroupTopicView{Topic: "waveform.mseed.v1", Lag: 1e9, LagSeconds: secs(1e6)}),
		group("idle", 1, kafkastats.GroupTopicView{Topic: "waveform.mseed.v1", Lag: 7}),
	)
	got := map[string]Incident{}
	for _, in := range LagIncidents(v, rules) {
		if in.Root.Kind != "consumer-group" || in.Root.Layer != LayerStreams {
			t.Fatalf("root %+v", in.Root)
		}
		got[in.Root.ID] = in
	}
	for _, want := range []string{"detector", "projector", "lost"} {
		if _, ok := got[want]; !ok {
			t.Errorf("no incident for %s; got %v", want, got)
		}
	}
	for _, not := range []string{"wavearchive", "scratch", "idle", "short-reader"} {
		if _, ok := got[not]; ok {
			t.Errorf("unexpected incident for %s: %+v", not, got[not])
		}
	}
	if !strings.Contains(got["lost"].Reason, "deleted by retention") {
		t.Errorf("lost reason %q", got["lost"].Reason)
	}
	if ev := strings.Join(got["projector"].Evidence, "|"); !strings.Contains(ev, "no consumer is running") || !strings.Contains(ev, "limit 15m0s") {
		t.Errorf("projector evidence %q", ev)
	}
}

func TestLagLimitNeverExceedsHalfTheRetention(t *testing.T) {
	v := lagView(group("slow", 1, kafkastats.GroupTopicView{Topic: "short", Lag: 100, LagSeconds: secs(31 * 60)}))
	in := LagIncidents(v, LagRules{After: "24h"})
	if len(in) != 1 || !strings.Contains(in[0].Evidence[0], "limit 30m0s") {
		t.Fatalf("got %+v", in)
	}
}

func TestLagIncidentsNeedAGoodSample(t *testing.T) {
	v := lagView(group("detector", 0, kafkastats.GroupTopicView{Topic: "short", Lag: 1, Expired: 1}))
	v.At = nil
	if in := LagIncidents(v, LagRules{}); len(in) != 0 {
		t.Fatalf("got %+v", in)
	}
}

func TestLagRulesValidate(t *testing.T) {
	if err := (LagRules{After: "20m", Groups: map[string]string{"a": "off", "b": "90s"}}).Validate(); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []LagRules{{After: "off"}, {After: "soon"}, {Groups: map[string]string{"a": "-1m"}}} {
		if bad.Validate() == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
}

func TestReportWith(t *testing.T) {
	r := Report{Healthy: true, ByLayer: map[string]int{}, Incidents: []Incident{{Root: Resource{ID: "x", Layer: LayerDataServices}}}}
	got := r.With([]Incident{{Root: Resource{ID: "g", Layer: LayerStreams}}})
	if got.Healthy || got.ByLayer[LayerStreams] != 1 || got.Incidents[0].Root.ID != "g" || len(r.Incidents) != 1 {
		t.Fatalf("got %+v; original %+v", got, r)
	}
	if same := r.With(nil); !same.Healthy {
		t.Fatal("no extra incidents changed the report")
	}
}
