package registry

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// CloudEvent is a registry change as a CloudEvents 1.0 structured-mode JSON message. The data carries
// the change-log entry and the object as it is after the change (null when it was removed), so a replica in
// another region can follow the registry from events alone, without calling back across the WAN.
type CloudEvent struct {
	SpecVersion     string    `json:"specversion"`
	ID              string    `json:"id"`
	Source          string    `json:"source"`
	Type            string    `json:"type"`
	Subject         string    `json:"subject"`
	Time            time.Time `json:"time"`
	DataContentType string    `json:"datacontenttype"`
	Region          string    `json:"kalderaregion"`
	Sequence        int       `json:"kalderasequence"` // position in the region's change log, from 1
	Data            EventData `json:"data"`
}

type EventData struct {
	Event  wire.ObjectEvent `json:"event"`
	Object json.RawMessage  `json:"object"`
}

// EventsAfter returns up to max change-log entries after position seq (0 = from the start), as CloudEvents.
func (s *Store) EventsAfter(region string, seq, max int) ([]CloudEvent, error) {
	doc, err := s.current()
	if err != nil {
		return nil, err
	}
	if seq < 0 || seq > len(doc.Events) {
		return nil, fmt.Errorf("registry: change-log position %d out of range", seq)
	}
	end := min(len(doc.Events), seq+max)
	var generic map[string]json.RawMessage
	if end > seq {
		b, err := json.Marshal(doc)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(b, &generic); err != nil {
			return nil, err
		}
	}
	out := make([]CloudEvent, 0, end-seq)
	for i := seq; i < end; i++ {
		e := doc.Events[i]
		e.ObjectName = objectName(doc, e.ObjectType, e.ObjectID)
		out = append(out, CloudEvent{
			SpecVersion: "1.0", ID: e.ID, Source: "//registry.kaldera/regions/" + region,
			Type:    "id.kaldera.registry." + e.ObjectType + "." + e.Kind,
			Subject: e.ObjectType + "/" + e.ObjectID, Time: e.At, DataContentType: "application/json",
			Region: region, Sequence: i + 1,
			Data: EventData{Event: e, Object: findObject(generic, e.ObjectID)},
		})
	}
	return out, nil
}

// Position returns the change-log position of event id (1-based), or 0 when the log does not hold it.
func (s *Store) Position(id string) (int, error) {
	doc, err := s.current()
	if err != nil {
		return 0, err
	}
	for i := len(doc.Events) - 1; i >= 0; i-- {
		if doc.Events[i].ID == id {
			return i + 1, nil
		}
	}
	return 0, nil
}

// findObject returns the current JSON of the object with this ID from any list in the document, or null. Objects
// change under their own ID, and IDs are unique across the document (Validate), so the ID alone finds it.
func findObject(doc map[string]json.RawMessage, id string) json.RawMessage {
	needle := []byte(`"id":` + mustJSON(id))
	for key, raw := range doc {
		if key == "events" || !bytes.Contains(raw, needle) {
			continue
		}
		var list []json.RawMessage
		if json.Unmarshal(raw, &list) != nil {
			continue
		}
		for _, item := range list {
			var head struct {
				ID string `json:"id"`
			}
			if json.Unmarshal(item, &head) == nil && head.ID == id {
				return item
			}
		}
	}
	if raw, ok := doc["organization"]; ok && bytes.Contains(raw, needle) {
		return raw
	}
	return json.RawMessage("null")
}

func mustJSON(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

// EventSink receives events in order. Publish returns only when every event is durably accepted.
type EventSink interface {
	Last(ctx context.Context) (id string, ok bool, err error) // the newest event the sink holds
	Publish(ctx context.Context, events []CloudEvent) error
}

// Publisher copies the change log to a sink, in order, at least once. On start it asks the sink for the newest event
// it holds and continues after it, so it keeps no cursor of its own; consumers deduplicate by event ID.
type Publisher struct {
	Store    *Store
	Sink     EventSink
	Region   string
	Interval time.Duration // default 2 s
	// Leader, when set, is held while publishing so that only one replica publishes (a PostgreSQL advisory lock).
	Leader func(ctx context.Context) (release func(), err error)
}

func (p *Publisher) Run(ctx context.Context, logf func(msg string, args ...any)) {
	if p.Interval <= 0 {
		p.Interval = 2 * time.Second
	}
	for ctx.Err() == nil {
		err := p.lead(ctx)
		if ctx.Err() != nil {
			return
		}
		logf("registry events: publisher stopped; retrying", "err", err)
		select {
		case <-ctx.Done():
		case <-time.After(10 * time.Second):
		}
	}
}

func (p *Publisher) lead(ctx context.Context) error {
	if p.Leader != nil {
		release, err := p.Leader(ctx)
		if err != nil {
			return err
		}
		defer release()
	}
	id, ok, err := p.Sink.Last(ctx)
	if err != nil {
		return err
	}
	seq := 0
	if ok {
		if seq, err = p.Store.Position(id); err != nil {
			return err
		}
		if seq == 0 {
			return fmt.Errorf("the sink's newest event %s is not in this registry's change log", id)
		}
	}
	t := time.NewTicker(p.Interval)
	defer t.Stop()
	for {
		for {
			evs, err := p.Store.EventsAfter(p.Region, seq, 500)
			if err != nil {
				return err
			}
			if len(evs) == 0 {
				break
			}
			if err := p.Sink.Publish(ctx, evs); err != nil {
				return err
			}
			seq += len(evs)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-t.C:
		}
	}
}
