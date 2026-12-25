package stations

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

func TestSetReplacesTheStations(t *testing.T) {
	r := New(Station{ID: "ST01", Channels: []wire.Channel{{ID: "tilt-x", Unit: "urad"}}})
	if u, ok := r.Channel("ST01", "tilt-x"); !ok || u != "urad" {
		t.Errorf("channel: %q %v", u, ok)
	}
	r.Set([]Station{{ID: "ST09"}})
	if _, ok := r.Get("ST01"); ok {
		t.Error("station removed from the registry still known")
	}
	if _, ok := r.Get("ST09"); !ok || len(r.All()) != 1 {
		t.Errorf("all: %v", r.All())
	}
}

func TestFromEnvNeedsTheRegistry(t *testing.T) {
	t.Setenv("STATIONS_REGISTRY_URL", "")
	if _, err := FromEnv(context.Background()); err == nil {
		t.Error("started with no registry")
	}
}

func TestFromRegistrySkipsRetiredAndUnlinkedChannels(t *testing.T) {
	now := time.Now()
	d := &wire.NetworkDocument{
		Sites: []wire.Site{
			{ID: "site-st03", Kind: wire.SiteStation, Code: "ST03"},
			{ID: "site-st09", Kind: wire.SiteStation, Code: "ST09", RetiredAt: &now},
			{ID: "post", Kind: wire.SitePost},
		},
		Instruments:    []wire.Instrument{{ID: "i1", SiteID: "site-st03"}, {ID: "i9", SiteID: "site-st09"}},
		SensorChannels: []wire.SensorChannel{{ID: "c1", InstrumentID: "i1", Unit: "V", TelemetryChannelID: "battery-v"}, {ID: "c1b", InstrumentID: "i1", Unit: "mV", TelemetryChannelID: "battery-v"}, {ID: "c2", InstrumentID: "i1", Unit: "count"}, {ID: "c9", InstrumentID: "i9", Unit: "V", TelemetryChannelID: "battery-v"}},
	}
	got := FromRegistry(d)
	if len(got) != 1 || got[0].ID != "ST03" || len(got[0].Channels) != 1 || got[0].Channels[0] != (wire.Channel{ID: "battery-v", Unit: "V"}) {
		t.Fatalf("stations: %+v", got)
	}
}

func TestWatchKeepsLastStationsWhenTheRegistryFails(t *testing.T) {
	var up atomic.Bool
	up.Store(true)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !up.Load() || r.Header.Get("Authorization") != "Bearer tok" {
			http.Error(w, "down", http.StatusServiceUnavailable)
			return
		}
		json.NewEncoder(w).Encode(wire.NetworkDocument{Sites: []wire.Site{{ID: "s", Kind: wire.SiteStation, Code: "ST07"}}})
	}))
	defer srv.Close()
	r := New()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	Watch(ctx, r, srv.URL, "tok", 50*time.Millisecond)
	if _, ok := r.Get("ST07"); !ok {
		t.Fatal("registry station not read before Watch returned")
	}
	up.Store(false)
	time.Sleep(200 * time.Millisecond)
	if _, ok := r.Get("ST07"); !ok {
		t.Error("lost the registry's stations while it was down")
	}
}
