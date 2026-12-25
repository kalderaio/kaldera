package registry

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

type memSink struct {
	mu  sync.Mutex
	evs []CloudEvent
}

func (m *memSink) Last(context.Context) (string, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.evs) == 0 {
		return "", false, nil
	}
	return m.evs[len(m.evs)-1].ID, true, nil
}

func (m *memSink) Publish(_ context.Context, evs []CloudEvent) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.evs = append(m.evs, evs...)
	return nil
}

func (m *memSink) count() int { m.mu.Lock(); defer m.mu.Unlock(); return len(m.evs) }

func TestPublisherCopiesChangeLogInOrderAndResumes(t *testing.T) {
	s := openTest(t)
	base := len(s.Changes("", 100000))
	site, err := s.CreateSite("admin", SiteInput{Kind: wire.SiteStation, NetworkCode: "XX", Code: "ST09", Name: "North rim",
		Monitors: []string{"volcano1"}, Lon: 100.44, Lat: -7.53})
	if err != nil {
		t.Fatal(err)
	}
	sink := &memSink{}
	run := func() {
		ctx, cancel := context.WithCancel(context.Background())
		p := &Publisher{Store: s, Sink: sink, Region: "id-obs1", Interval: 10 * time.Millisecond}
		done := make(chan struct{})
		go func() { p.Run(ctx, func(string, ...any) {}); close(done) }()
		deadline := time.Now().Add(5 * time.Second)
		for sink.count() < len(s.Changes("", 100000)) && time.Now().Before(deadline) {
			time.Sleep(5 * time.Millisecond)
		}
		cancel()
		<-done
	}
	run()
	if sink.count() != base+1 {
		t.Fatalf("published %d, want %d", sink.count(), base+1)
	}
	last := sink.evs[len(sink.evs)-1]
	if last.Type != "id.kaldera.registry.site.created" || last.Subject != "site/"+site.ID || last.Sequence != base+1 ||
		last.Region != "id-obs1" || last.SpecVersion != "1.0" {
		t.Fatalf("event: %+v", last)
	}
	var obj wire.Site
	if err := json.Unmarshal(last.Data.Object, &obj); err != nil || obj.ID != site.ID || obj.DisplayName != "North rim" {
		t.Fatalf("object snapshot: %s %v", last.Data.Object, err)
	}
	for i, e := range sink.evs {
		if e.Sequence != i+1 {
			t.Fatalf("event %d has sequence %d", i, e.Sequence)
		}
	}

	// A restarted publisher continues after what the sink holds: no duplicates, the new change follows.
	name := "North rim (relocated)"
	if _, err := s.UpdateSite("admin", site.ID, SitePatch{Name: &name}); err != nil {
		t.Fatal(err)
	}
	run()
	if sink.count() != base+2 || sink.evs[base+1].Sequence != base+2 {
		t.Fatalf("after restart: %d events", sink.count())
	}

	// A sink holding an event this registry never wrote is refused rather than republishing everything.
	bad := &memSink{evs: []CloudEvent{{ID: "evt-from-elsewhere"}}}
	p := &Publisher{Store: s, Sink: bad, Region: "id-obs1"}
	if err := p.lead(context.Background()); err == nil {
		t.Fatal("foreign sink accepted")
	}
}
