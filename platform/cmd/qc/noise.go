package main

import (
	"context"
	"log/slog"
	"net/http"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/ppsd"
	"github.com/openkaldera/kaldera/platform/internal/qc"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Every replica computes the noise PSDs from the records it reads anyway; the leader stores the segments (qc_psd).
// The flags read the tracker's recent segments, so every replica raises the same ones.

type segmentStore interface {
	Insert(ctx context.Context, segs []ppsd.Segment) error
	Segments(ctx context.Context, sid string, from, to time.Time) ([]ppsd.Segment, error)
}

type noiseWriter struct {
	tracker *ppsd.Tracker
	store   segmentStore
	leader  func() bool
	pending []ppsd.Segment
	stored  atomic.Int64
}

func (w *noiseWriter) tick(ctx context.Context, now time.Time) {
	w.tracker.Tick(now)
	w.pending = append(w.pending, w.tracker.Take()...)
	if !w.leader() {
		// A follower holds the last hour back, so that on taking over it stores what the old leader may not have.
		w.pending = trim(w.pending, func(s ppsd.Segment) bool { return now.Sub(s.Start) <= 2*ppsd.SegmentLength })
		return
	}
	if len(w.pending) == 0 {
		return
	}
	ictx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if err := w.store.Insert(ictx, w.pending); err != nil {
		slog.Warn("store noise PSDs; will retry", "pending", len(w.pending), "err", err)
		if len(w.pending) > 20000 {
			w.pending = w.pending[len(w.pending)-20000:]
		}
		return
	}
	w.stored.Add(int64(len(w.pending)))
	w.pending = w.pending[:0]
}

// seed loads the segments of the flags' window, so the flags hold across a restart.
func (w *noiseWriter) seed(ctx context.Context, now time.Time) {
	hours := w.tracker.Config().FlagHours
	segs, err := w.store.Segments(ctx, "", now.Add(-time.Duration(hours)*time.Hour-ppsd.SegmentLength), now)
	if err != nil {
		slog.Warn("no noise PSD history; flags start empty", "err", err)
		return
	}
	w.tracker.Seed(segs)
	slog.Info("noise PSD history loaded", "segments", len(segs))
}

// annotate adds each seismic channel's PSD state and flags to its stream.
func annotate(states []qc.StreamState, noise []ppsd.ChannelState) {
	by := map[string]ppsd.ChannelState{}
	for _, n := range noise {
		by[n.SID] = n
	}
	for i := range states {
		n, ok := by[states[i].SID]
		if !ok {
			continue
		}
		st := n.Status
		states[i].Noise = &st
		for _, f := range n.Flags {
			states[i].Flags = append(states[i].Flags, qc.Flag{Kind: f.Kind, Severity: f.Severity, Since: f.Since, Detail: f.Detail})
		}
	}
}

// noiseChannel is a channel over the window; the distances and band levels are the window's (the flags read the
// tracker's own recent hours).
type noiseChannel struct {
	SID         string      `json:"sid"`
	Response    string      `json:"response"`
	Units       string      `json:"units,omitempty"`
	LastSegment *time.Time  `json:"last_segment,omitempty"`
	Flags       []ppsd.Flag `json:"flags"`
	ppsd.Summary
	// Live is the hour still open, when no segment of the window is stored yet.
	Live *liveCurve `json:"live,omitempty"`
}

type liveCurve struct {
	From    time.Time `json:"from"`
	Windows int       `json:"windows"`
	DB      ppsd.Grid `json:"db"`
}

func live(tr *ppsd.Tracker, sid string) *liveCurve {
	c, n, from, ok := tr.Live(sid)
	if !ok {
		return nil
	}
	return &liveCurve{From: from.UTC(), Windows: n, DB: c.OnGrid()}
}

func grid() map[string]any {
	lo, hi := ppsd.Models()
	return map[string]any{"periods": ppsd.GridPeriods(), "nlnm": lo, "nhnm": hi, "db_min": ppsd.DBMin, "db_max": ppsd.DBMax}
}

// noiseOverview serves GET /v1/qc/noise?hours=: every readable seismic channel's median PSD over the last hours
// (default 24, at most 168) with its distances from the noise models, band levels and flags.
func noiseOverview(acc *access, w *noiseWriter) http.HandlerFunc {
	return func(rw http.ResponseWriter, r *http.Request) {
		ok, allowed := acc.readable(rw, r, "qc.streams.read")
		if !allowed {
			return
		}
		hours := 24
		if v := r.URL.Query().Get("hours"); v != "" {
			h, err := strconv.Atoi(v)
			if err != nil || h < 1 || h > 168 {
				http.Error(rw, "hours must be 1 to 168", http.StatusBadRequest)
				return
			}
			hours = h
		}
		now := time.Now().UTC()
		segs, err := w.store.Segments(r.Context(), "", now.Add(-time.Duration(hours)*time.Hour), now)
		if err != nil {
			http.Error(rw, "QC store unavailable", http.StatusServiceUnavailable)
			return
		}
		bySID := map[string][]ppsd.Segment{}
		for _, s := range segs {
			bySID[s.SID] = append(bySID[s.SID], s)
		}
		bands := w.tracker.Config().Bands
		out := []noiseChannel{}
		for _, c := range w.tracker.States() {
			if !ok(dataaccess.StreamID(c.SID)) {
				continue
			}
			ch := noiseChannel{SID: c.SID, Response: c.Response, Units: c.Units, LastSegment: c.LastSegment, Flags: c.Flags, Summary: ppsd.Summarize(bySID[c.SID], bands)}
			if ch.Segments == 0 {
				ch.Live = live(w.tracker, c.SID)
			}
			out = append(out, ch)
		}
		body := grid()
		body["at"], body["hours"], body["bands"], body["channels"] = now, hours, bands, out
		writeJSON(rw, body)
	}
}

// noisePPSD serves GET /v1/qc/noise/ppsd?sid=&from=&to=: one channel's PPSD over the period (default the last 7 days,
// at most 92): the histogram, median, mode and percentiles, the median per half hour of the UTC day, each segment's
// band levels, and the hour still open.
func noisePPSD(acc *access, w *noiseWriter) http.HandlerFunc {
	return func(rw http.ResponseWriter, r *http.Request) {
		sid := r.URL.Query().Get("sid")
		if _, err := mseed3.ParseSID(sid); err != nil {
			http.Error(rw, "sid is required", http.StatusBadRequest)
			return
		}
		if !acc.may(rw, r, "qc.streams.read", dataaccess.StreamID(sid)) {
			return
		}
		from, to, ok := period(rw, r, 7*24*time.Hour, 92*24*time.Hour)
		if !ok {
			return
		}
		segs, err := w.store.Segments(r.Context(), sid, from, to)
		if err != nil {
			http.Error(rw, "QC store unavailable", http.StatusServiceUnavailable)
			return
		}
		var status *ppsd.ChannelState
		for _, c := range w.tracker.States() {
			if c.SID == sid {
				status = &c
				break
			}
		}
		bands := w.tracker.Config().Bands
		body := grid()
		body["sid"], body["from"], body["to"], body["bands"] = sid, from.UTC(), to.UTC(), bands
		body["summary"] = ppsd.Summarize(segs, bands)
		body["histogram"] = ppsd.Histogram(segs)
		body["time_of_day"] = ppsd.TimeOfDay(segs)
		body["band_series"] = ppsd.BandSeries(segs, bands)
		body["status"] = status
		body["live"] = live(w.tracker, sid)
		writeJSON(rw, body)
	}
}
