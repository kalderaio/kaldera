package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/ppsd"
	"github.com/openkaldera/kaldera/platform/internal/qc"
)

type psdSink struct{ rows []ppsd.Segment }

func (s *psdSink) Insert(_ context.Context, segs []ppsd.Segment) error {
	s.rows = append(s.rows, segs...)
	return nil
}

func (s *psdSink) Segments(_ context.Context, sid string, from, to time.Time) ([]ppsd.Segment, error) {
	var out []ppsd.Segment
	for _, r := range s.rows {
		if (sid == "" || r.SID == sid) && !r.Start.Before(from) && r.Start.Before(to) {
			out = append(out, r)
		}
	}
	return out, nil
}

func deadSegments(sid string, now time.Time) []ppsd.Segment {
	var out []ppsd.Segment
	for i := 4; i >= 1; i-- {
		c := ppsd.Curve{K0: -20}
		for k := -20; k <= 40; k++ {
			c.DB = append(c.DB, ppsd.NLNM(ppsd.Period(k))-20)
		}
		out = append(out, ppsd.Segment{SID: sid, Start: now.Truncate(ppsd.Half).Add(-time.Duration(i) * time.Hour), Curve: c, Response: ppsd.ResponseFull, Windows: 14})
	}
	return out
}

func TestNoiseEndpoints(t *testing.T) {
	acc := testAccess(t)
	now := time.Now().UTC()
	store := &psdSink{}
	store.rows = append(deadSegments("FDSN:XX_ST01_00_H_H_Z", now), deadSegments("FDSN:XX_ST02_00_H_H_Z", now)...)
	nw := &noiseWriter{tracker: ppsd.NewTracker(ppsd.Config{}), store: store, leader: func() bool { return true }}
	nw.seed(context.Background(), now)

	for _, c := range []struct {
		token    string
		status   int
		channels int
		ppsd     int
	}{
		{"platform-viewer-01", 200, 2, 200},
		{"station-viewer-002", 200, 1, 403},
		{"nobody-token-00003", 200, 0, 403},
		{"", 401, 0, 401},
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/v1/qc/noise?hours=24", nil)
		if c.token != "" {
			r.Header.Set("Authorization", "Bearer "+c.token)
		}
		noiseOverview(acc, nw)(w, r)
		if w.Code != c.status {
			t.Fatalf("%s: overview %d", c.token, w.Code)
		}
		if w.Code == 200 {
			var body struct {
				Periods  []float64 `json:"periods"`
				NLNM     ppsd.Grid `json:"nlnm"`
				Channels []struct {
					SID            string      `json:"sid"`
					Segments       int         `json:"segments"`
					Median         ppsd.Grid   `json:"median"`
					NLNMDistanceDB *float64    `json:"nlnm_distance_db"`
					Flags          []ppsd.Flag `json:"flags"`
				} `json:"channels"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if len(body.Channels) != c.channels || len(body.Periods) != ppsd.GridLen || len(body.NLNM) != ppsd.GridLen {
				t.Fatalf("%s: %d channels", c.token, len(body.Channels))
			}
			for _, ch := range body.Channels {
				if ch.Segments != 4 || ch.NLNMDistanceDB == nil || *ch.NLNMDistanceDB != -20 || len(ch.Flags) != 1 || ch.Flags[0].Kind != ppsd.FlagDead {
					t.Fatalf("%s: %+v", c.token, ch)
				}
			}
		}
		w = httptest.NewRecorder()
		r = httptest.NewRequest("GET", "/v1/qc/noise/ppsd?sid=FDSN:XX_ST02_00_H_H_Z", nil)
		if c.token != "" {
			r.Header.Set("Authorization", "Bearer "+c.token)
		}
		noisePPSD(acc, nw)(w, r)
		if w.Code != c.ppsd {
			t.Fatalf("%s: ppsd %d", c.token, w.Code)
		}
		if w.Code == 200 {
			var body struct {
				Histogram []ppsd.HistRow `json:"histogram"`
				TimeOfDay []ppsd.Grid    `json:"time_of_day"`
				Summary   ppsd.Summary   `json:"summary"`
				Status    *struct {
					Response string `json:"response"`
				} `json:"status"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if len(body.Histogram) != ppsd.GridLen || len(body.TimeOfDay) != 48 || body.Summary.Segments != 4 || body.Status == nil || body.Status.Response != ppsd.ResponseFull {
				t.Fatalf("ppsd body %s", w.Body.String()[:200])
			}
		}
	}

	states := []qc.StreamState{{SID: "FDSN:XX_ST01_00_H_H_Z"}, {SID: "FDSN:XX_ST01_00_H_H_N"}}
	annotate(states, nw.tracker.States())
	if states[0].Noise == nil || len(states[0].Flags) != 1 || states[0].Flags[0].Kind != ppsd.FlagDead || states[1].Noise != nil {
		t.Fatalf("%+v", states)
	}
}

func TestNoiseWriterStoresFromTheLeader(t *testing.T) {
	store := &psdSink{}
	leader := false
	nw := &noiseWriter{tracker: ppsd.NewTracker(ppsd.Config{}), store: store, leader: func() bool { return leader }}
	now := time.Now().UTC()
	nw.pending = deadSegments("FDSN:XX_ST01_00_H_H_Z", now)
	nw.tick(context.Background(), now)
	if len(store.rows) != 0 || len(nw.pending) != 1 {
		t.Fatalf("a follower stored %d and kept %d", len(store.rows), len(nw.pending))
	}
	leader = true
	nw.tick(context.Background(), now)
	if len(store.rows) != 1 || len(nw.pending) != 0 || nw.stored.Load() != 1 {
		t.Fatalf("the leader stored %d", len(store.rows))
	}
}
