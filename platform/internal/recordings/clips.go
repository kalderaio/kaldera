package recordings

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sort"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

const (
	// TriggerLookback is how far back trigger rules look each pass; a happening older than that is never requested.
	TriggerLookback = 6 * time.Hour
	// ClipExpiry: a clip still open this long after its window is given up.
	ClipExpiry = 7 * 24 * time.Hour
	// maxStationClips is how many open clips one station is sent at a time, the oldest windows first.
	maxStationClips = 100
)

// Clip state reasons the platform sets itself, beside the station's wire.ClipReason codes.
const (
	ReasonNoBuffer    = "no_buffer"    // queued: no station reports a buffer for the camera
	ReasonNotFinished = "not_finished" // expired
	ReasonCancelled   = "cancelled"    // cancelled: Detail is who cancelled it
)

var severityRank = map[string]int{"": 0, "low": 1, "medium": 2, "high": 3, "critical": 4}

func newID(prefix string) string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return prefix + "-" + hex.EncodeToString(b)
}

// matches reports whether a rule asks for clips around h. An alarm without a volcano (a river, a station) matches a
// rule that names its source.
func (r Rule) matches(h Happening) bool {
	if !r.Enabled {
		return false
	}
	switch r.Source {
	case "seismic":
		if h.Volcano != r.Volcano || (len(r.EventTypes) > 0 && !slices.Contains(r.EventTypes, h.Type)) {
			return false
		}
		return r.MinMagnitude == nil || (h.Mag != nil && *h.Mag >= *r.MinMagnitude)
	case "alarm":
		if len(r.AlarmSources) > 0 && !slices.Contains(r.AlarmSources, h.Source) {
			return false
		}
		if h.Volcano != r.Volcano && (h.Volcano != "" || len(r.AlarmSources) == 0) {
			return false
		}
		return severityRank[h.Severity] >= severityRank[r.MinSeverity]
	}
	return false
}

// Engine requests clips for trigger rules and keeps stations' desired clip lists and the clips' states in step.
type Engine struct {
	Store   Store
	Device  Device
	Sources Sources
	Now     func() time.Time
}

func (e *Engine) now() time.Time {
	if e.Now != nil {
		return e.Now().UTC()
	}
	return time.Now().UTC()
}

// Trigger applies every enabled rule to the happenings of the last TriggerLookback. A happening already requested
// for a camera is not requested again.
func (e *Engine) Trigger(ctx context.Context) (int, error) {
	rs, err := e.Store.Rules(ctx)
	if err != nil {
		return 0, err
	}
	now := e.now()
	from := now.Add(-TriggerLookback)
	var alarms []Happening
	alarmsRead := false
	events := map[string][]Happening{}
	var errs []error
	created := 0
	for _, r := range rs.Rules {
		if !r.Enabled {
			continue
		}
		var hs []Happening
		switch r.Source {
		case "seismic":
			if _, ok := events[r.Volcano]; !ok {
				list, err := e.Sources.Events(ctx, r.Volcano, from, now)
				if err != nil {
					errs = append(errs, fmt.Errorf("events of %s: %w", r.Volcano, err))
				}
				events[r.Volcano] = list
			}
			hs = events[r.Volcano]
		case "alarm":
			if !alarmsRead {
				alarmsRead = true
				if alarms, err = e.Sources.Alarms(ctx, from, now); err != nil {
					errs = append(errs, fmt.Errorf("alarms: %w", err))
				}
			}
			hs = alarms
		}
		reason := map[string]string{"seismic": "event", "alarm": "alarm"}[r.Source]
		for _, h := range hs {
			if !r.matches(h) {
				continue
			}
			for _, sid := range r.SIDs {
				c := Clip{ID: newID("clip"), SID: sid, From: h.At.Add(-time.Duration(r.PreSeconds) * time.Second).UTC(),
					To: h.At.Add(h.Duration + time.Duration(r.PostSeconds)*time.Second).UTC(), Reason: reason, Ref: h.Ref,
					Title: h.Title, Keep: r.Keep, RequestedBy: "rule:" + r.ID, RequestedAt: now, State: ClipQueued, UpdatedAt: now}
				if c.To.Sub(c.From) > MaxClipWindow {
					c.To = c.From.Add(MaxClipWindow)
				}
				if _, isNew, err := e.Store.AddClip(ctx, c); err != nil {
					return created, err
				} else if isNew {
					created++
					slog.Info("recordings: clip requested", "sid", sid, "reason", reason, "ref", h.Ref, "rule", r.ID)
				}
			}
		}
	}
	return created, errors.Join(errs...)
}

// Sync reads every station's buffers and clip states, updates the open clips and sends each station its list.
func (e *Engine) Sync(ctx context.Context) error {
	stations, err := e.Device.Stations(ctx)
	if err != nil {
		return err
	}
	open, err := e.Store.Clips(ctx, ClipQuery{States: []string{ClipQueued, ClipWaiting, ClipUploading}})
	if err != nil {
		return err
	}
	now := e.now()
	recorder := map[string]string{} // sid -> station whose buffer has it
	status := map[string]wire.ClipStatus{}
	byStation := map[string]StationStatus{}
	for _, st := range stations {
		byStation[st.StationID] = st
		for _, r := range st.Recordings {
			recorder[r.SID] = st.StationID
		}
		for _, c := range st.Clips {
			status[c.ID] = c
		}
	}
	want := map[string][]Clip{}
	for _, c := range open {
		next := c
		if st, ok := recorder[c.SID]; ok {
			next.StationID = st
		}
		if s, ok := status[c.ID]; ok && byStation[next.StationID].hasDesired(c.ID) {
			applyStatus(&next, s)
		}
		switch {
		case !OpenState(next.State):
		case now.Sub(c.To) > ClipExpiry:
			next.State, next.StateReason, next.Detail = ClipExpired, ReasonNotFinished, "the station did not finish it within 7 days"
		case next.StationID == "":
			next.StateReason, next.Detail = ReasonNoBuffer, "no station reports a recording buffer for this camera"
		default:
			want[next.StationID] = append(want[next.StationID], next)
		}
		if next != c {
			next.UpdatedAt = now
			if err := e.Store.PutClip(ctx, next); err != nil {
				return err
			}
		}
	}
	var errs []error
	for _, st := range stations {
		list := want[st.StationID]
		sort.Slice(list, func(i, j int) bool { return list[i].From.Before(list[j].From) })
		if len(list) > maxStationClips {
			list = list[:maxStationClips]
		}
		reqs := make([]wire.ClipRequest, 0, len(list))
		for _, c := range list {
			reqs = append(reqs, c.Request())
		}
		if sameRequests(reqs, st.DesiredClips) {
			continue
		}
		if err := e.Device.SetClips(ctx, st.StationID, reqs); err != nil {
			errs = append(errs, fmt.Errorf("station %s: %w", st.StationID, err))
		}
	}
	return errors.Join(errs...)
}

func (s StationStatus) hasDesired(id string) bool {
	return slices.ContainsFunc(s.DesiredClips, func(r wire.ClipRequest) bool { return r.ID == id })
}

func applyStatus(c *Clip, s wire.ClipStatus) {
	switch s.State {
	case ClipWaiting, ClipUploading, ClipDone, ClipPartial, ClipMissing, ClipFailed:
		c.State = s.State
	}
	c.StateReason, c.Files, c.Sent, c.Bytes, c.Detail = s.StateReason, s.Files, s.Sent, s.Bytes, s.Detail
}

func sameRequests(a, b []wire.ClipRequest) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].ID != b[i].ID || a[i].SID != b[i].SID || !a[i].From.Equal(b[i].From) || !a[i].To.Equal(b[i].To) {
			return false
		}
	}
	return true
}

// Run triggers and syncs every interval, on one replica at a time.
func (e *Engine) Run(ctx context.Context, every time.Duration) {
	for {
		_, err := e.Store.Exclusive(ctx, "clips", func(ctx context.Context) error {
			_, terr := e.Trigger(ctx)
			return errors.Join(terr, e.Sync(ctx))
		})
		if err != nil && ctx.Err() == nil {
			slog.Warn("recordings: clip pass", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
	}
}
