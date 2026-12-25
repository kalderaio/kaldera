package recorder

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"sort"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/segments"
	"github.com/openkaldera/kaldera/shared/durable"
)

// Options wires a Manager to the station.
type Options struct {
	FFmpeg    string // default "ffmpeg"
	StateFile string // what each clip request has sent, so a restart does not send it again
	Upload    segments.Uploader
	Permanent func(error) bool // a refusal that will not change on retry; default an error with Permanent() true
}

// Manager runs the buffers and answers clip requests, one upload at a time, oldest window first.
type Manager struct {
	opts  Options
	recs  []*Recording
	bySID map[string]*Recording
	wake  chan struct{}

	mu     sync.Mutex
	reqs   []wire.ClipRequest
	state  clipsState
	status map[string]wire.ClipStatus
}

type clipsState struct {
	Clips map[string]*clipState `json:"clips"`
}

type clipState struct {
	SID    string              `json:"sid"`
	Sent   map[string]sentFile `json:"sent"`
	Failed string              `json:"failed,omitempty"`
}

type sentFile struct {
	From time.Time `json:"from"`
	To   time.Time `json:"to"`
	Size int64     `json:"size"`
	SHA  string    `json:"sha256"`
}

func New(cfgs []Config, opts Options) (*Manager, error) {
	if opts.FFmpeg == "" {
		opts.FFmpeg = "ffmpeg"
	}
	if opts.Permanent == nil {
		opts.Permanent = func(err error) bool {
			var p interface{ Permanent() bool }
			return errors.As(err, &p) && p.Permanent()
		}
	}
	m := &Manager{opts: opts, bySID: map[string]*Recording{}, wake: make(chan struct{}, 1), status: map[string]wire.ClipStatus{}}
	for _, c := range cfgs {
		if err := c.validate(); err != nil {
			return nil, fmt.Errorf("recording %s: %w", c.SID, err)
		}
		r := newRecording(c)
		m.recs = append(m.recs, r)
		m.bySID[c.SID] = r
	}
	if err := durable.ReadJSON(opts.StateFile, &m.state); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("clip state: %w", err)
	}
	if m.state.Clips == nil {
		m.state.Clips = map[string]*clipState{}
	}
	return m, nil
}

// Run records the cameras the agent records, prunes their folders, and works through clip requests until ctx is done.
func (m *Manager) Run(ctx context.Context) {
	for _, r := range m.recs {
		if r.cfg.Record != nil {
			go r.supervise(ctx, m.opts.FFmpeg)
		}
	}
	t := time.NewTicker(rescanEvery)
	defer t.Stop()
	for {
		now := time.Now()
		held := m.held()
		for _, r := range m.recs {
			r.prune(now, held[r.cfg.SID])
		}
		if err := m.Pass(ctx, now); err != nil && ctx.Err() == nil {
			slog.Warn("clips: upload failed; retrying next pass", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-m.wake:
		}
	}
}

// held are the windows of unfinished requests per camera, which pruning keeps past their age.
func (m *Manager) held() map[string][]wire.TimeSpan {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := map[string][]wire.TimeSpan{}
	for _, r := range m.reqs {
		switch m.status[r.ID].State {
		case "done", "partial", "missing", "failed":
			continue
		}
		out[r.SID] = append(out[r.SID], wire.TimeSpan{From: r.From, To: r.To})
	}
	return out
}

// Set replaces the clip requests. State for requests no longer listed is forgotten.
func (m *Manager) Set(reqs []wire.ClipRequest) {
	m.mu.Lock()
	m.reqs = append([]wire.ClipRequest(nil), reqs...)
	sort.SliceStable(m.reqs, func(i, j int) bool {
		if !m.reqs[i].From.Equal(m.reqs[j].From) {
			return m.reqs[i].From.Before(m.reqs[j].From)
		}
		return m.reqs[i].ID < m.reqs[j].ID
	})
	listed := map[string]bool{}
	for _, r := range m.reqs {
		listed[r.ID] = true
		if _, ok := m.status[r.ID]; !ok {
			m.status[r.ID] = wire.ClipStatus{ID: r.ID, State: "waiting"}
		}
	}
	dropped := false
	for id := range m.state.Clips {
		if !listed[id] {
			delete(m.state.Clips, id)
			dropped = true
		}
	}
	for id := range m.status {
		if !listed[id] {
			delete(m.status, id)
		}
	}
	var err error
	if dropped {
		err = durable.WriteJSON(m.opts.StateFile, m.state)
	}
	m.mu.Unlock()
	if err != nil {
		slog.Warn("clips: save state", "err", err)
	}
	select {
	case m.wake <- struct{}{}:
	default:
	}
}

// Index reports every buffer for the heartbeat.
func (m *Manager) Index(now time.Time) []wire.RecordingIndex {
	out := make([]wire.RecordingIndex, 0, len(m.recs))
	for _, r := range m.recs {
		out = append(out, r.Index(now))
	}
	return out
}

// Status reports every listed clip request for the heartbeat.
func (m *Manager) Status() []wire.ClipStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]wire.ClipStatus, 0, len(m.reqs))
	for _, r := range m.reqs {
		out = append(out, m.status[r.ID])
	}
	return out
}

// Pass sends what is ready of every request. A transient failure stops the pass; the next one retries.
func (m *Manager) Pass(ctx context.Context, now time.Time) error {
	m.mu.Lock()
	reqs := append([]wire.ClipRequest(nil), m.reqs...)
	m.mu.Unlock()
	for _, req := range reqs {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := m.serve(ctx, req, now); err != nil {
			return fmt.Errorf("clip %s: %w", req.ID, err)
		}
	}
	return nil
}

func (m *Manager) serve(ctx context.Context, req wire.ClipRequest, now time.Time) error {
	st := m.clip(req.ID, req.SID)
	rec := m.bySID[req.SID]
	switch {
	case rec == nil:
		m.report(req.ID, wire.ClipStatus{State: "failed", StateReason: wire.ClipReasonNoRecording, Detail: "no recording for this stream on this station"})
		return nil
	case !req.To.After(req.From):
		m.report(req.ID, wire.ClipStatus{State: "failed", StateReason: wire.ClipReasonBadWindow, Detail: "the window ends before it starts"})
		return nil
	case st.Failed != "":
		m.report(req.ID, m.summary(st, nil, "failed", wire.ClipReasonUploadRejected, st.Failed))
		return nil
	}
	files, err := rec.snapshot(now)
	if err != nil {
		m.report(req.ID, m.summary(st, nil, "waiting", wire.ClipReasonFolderUnreadable, "recording folder: "+err.Error()))
		return nil
	}
	var overlap []file
	incomplete := 0
	for i, f := range files {
		if !f.start.Before(req.To) || !f.end.After(req.From) {
			continue
		}
		overlap = append(overlap, f)
		if _, ok := st.Sent[f.name]; ok {
			continue
		}
		if !rec.complete(files, i, now) {
			incomplete++
			continue
		}
		if m.sentElsewhere(req.SID, st, f) {
			continue
		}
		m.report(req.ID, m.summary(st, overlap, "uploading", "", ""))
		err := m.send(ctx, rec, req, st, f)
		if err != nil && m.opts.Permanent(err) {
			st.Failed = fmt.Sprintf("%s: %v", f.name, err)
			m.save()
			m.report(req.ID, m.summary(st, overlap, "failed", wire.ClipReasonUploadRejected, st.Failed))
			return nil
		}
		if err != nil {
			m.report(req.ID, m.summary(st, overlap, "uploading", wire.ClipReasonUploadRetrying, err.Error()))
			return err
		}
	}
	settled := !now.Before(req.To.Add(rec.cfg.period() + rec.cfg.stableAfter()))
	switch {
	case incomplete > 0 || !settled:
		m.report(req.ID, m.summary(st, overlap, "waiting", "", ""))
	case len(st.Sent) == 0:
		reason, detail := wire.ClipReasonNotRecorded, "the buffer has no recording in this window"
		if len(files) == 0 || req.To.Before(files[0].start) {
			reason, detail = wire.ClipReasonAgedOut, "the window has aged out of the buffer"
		}
		m.report(req.ID, m.summary(st, overlap, "missing", reason, detail))
	default:
		covered := coverage(st, req.From, req.To)
		if covered >= req.To.Sub(req.From)-2*tolerance {
			m.report(req.ID, m.summary(st, overlap, "done", "", ""))
		} else {
			m.report(req.ID, m.summary(st, overlap, "partial", wire.ClipReasonPartCovered,
				fmt.Sprintf("the buffer held %s of %s", covered.Round(time.Second), req.To.Sub(req.From))))
		}
	}
	return nil
}

func (m *Manager) send(ctx context.Context, rec *Recording, req wire.ClipRequest, st *clipState, f file) error {
	sha, err := fileSHA(f.path)
	if err != nil {
		return err
	}
	body, err := os.Open(f.path)
	if err != nil {
		return err
	}
	defer body.Close()
	if err := m.opts.Upload(ctx, req.SID, f.start, f.end, sha, rec.cfg.contentType(), body, f.size); err != nil {
		return err
	}
	m.mu.Lock()
	st.Sent[f.name] = sentFile{From: f.start, To: f.end, Size: f.size, SHA: sha}
	m.mu.Unlock()
	m.save()
	return nil
}

// sentElsewhere takes a file another request of the same camera already sent, so overlapping windows cost nothing.
func (m *Manager) sentElsewhere(sid string, st *clipState, f file) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, other := range m.state.Clips {
		if other == st || other.SID != sid {
			continue
		}
		if s, ok := other.Sent[f.name]; ok && s.Size == f.size {
			st.Sent[f.name] = s
			return true
		}
	}
	return false
}

func (m *Manager) clip(id, sid string) *clipState {
	m.mu.Lock()
	defer m.mu.Unlock()
	st := m.state.Clips[id]
	if st == nil {
		st = &clipState{SID: sid, Sent: map[string]sentFile{}}
		m.state.Clips[id] = st
	}
	return st
}

func (m *Manager) save() {
	m.mu.Lock()
	err := durable.WriteJSON(m.opts.StateFile, m.state)
	m.mu.Unlock()
	if err != nil {
		slog.Warn("clips: save state", "err", err)
	}
}

func (m *Manager) summary(st *clipState, overlap []file, state, reason, detail string) wire.ClipStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	cs := wire.ClipStatus{State: state, StateReason: reason, Detail: detail, Sent: len(st.Sent), Files: len(st.Sent)}
	for _, s := range st.Sent {
		cs.Bytes += s.Size
	}
	for _, f := range overlap {
		if _, ok := st.Sent[f.name]; !ok {
			cs.Files++
		}
	}
	return cs
}

func (m *Manager) report(id string, cs wire.ClipStatus) {
	cs.ID = id
	m.mu.Lock()
	if _, listed := m.status[id]; listed {
		m.status[id] = cs
	}
	m.mu.Unlock()
}

// coverage is how much of [from, to] the sent files cover.
func coverage(st *clipState, from, to time.Time) time.Duration {
	spans := make([]wire.TimeSpan, 0, len(st.Sent))
	for _, s := range st.Sent {
		spans = append(spans, wire.TimeSpan{From: maxTime(s.From, from), To: minTime(s.To, to)})
	}
	sort.Slice(spans, func(i, j int) bool { return spans[i].From.Before(spans[j].From) })
	var total time.Duration
	var cur wire.TimeSpan
	for _, s := range spans {
		if !s.To.After(s.From) {
			continue
		}
		if cur.To.IsZero() || s.From.After(cur.To.Add(tolerance)) {
			if !cur.To.IsZero() {
				total += cur.To.Sub(cur.From)
			}
			cur = s
			continue
		}
		if s.To.After(cur.To) {
			cur.To = s.To
		}
	}
	if !cur.To.IsZero() {
		total += cur.To.Sub(cur.From)
	}
	return total
}

func maxTime(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

func fileSHA(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
