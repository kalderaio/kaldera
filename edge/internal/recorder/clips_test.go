package recorder

import (
	"context"
	"errors"
	"io"
	"path/filepath"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/uplink"
)

type upload struct {
	sid        string
	start, end time.Time
	size       int64
}

type fakeUploader struct {
	calls []upload
	fail  func(upload) error
	seen  func()
}

func (f *fakeUploader) up(_ context.Context, sid string, start, end time.Time, sha, ct string, body io.Reader, size int64) error {
	u := upload{sid: sid, start: start, end: end, size: size}
	if f.seen != nil {
		f.seen()
	}
	if f.fail != nil {
		if err := f.fail(u); err != nil {
			return err
		}
	}
	if sha == "" || ct != "video/mp4" {
		return errors.New("missing sha or content type")
	}
	n, _ := io.Copy(io.Discard, body)
	if n != size {
		return errors.New("short body")
	}
	f.calls = append(f.calls, u)
	return nil
}

func newTestManager(t *testing.T, dir, state string, up *fakeUploader) *Manager {
	t.Helper()
	m, err := New([]Config{{SID: "cam", Dir: dir}}, Options{StateFile: state, Upload: up.up})
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func statusOf(m *Manager, id string) wire.ClipStatus {
	for _, s := range m.Status() {
		if s.ID == id {
			return s
		}
	}
	return wire.ClipStatus{}
}

func req(id string, from, to time.Duration) wire.ClipRequest {
	return wire.ClipRequest{ID: id, SID: "cam", From: t0.Add(from), To: t0.Add(to)}
}

func TestClipStates(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9)
	up := &fakeUploader{}
	m := newTestManager(t, dir, filepath.Join(t.TempDir(), "clips.json"), up)
	m.Set([]wire.ClipRequest{
		req("full", 2*time.Minute+30*time.Second, 4*time.Minute+30*time.Second),
		req("aged", -time.Hour, -50*time.Minute),
		{ID: "nosuch", SID: "other", From: t0, To: t0.Add(time.Minute)},
		req("tail", 8*time.Minute, 15*time.Minute),
		req("future", 9*time.Minute, 12*time.Minute),
		req("backwards", 5*time.Minute, 4*time.Minute),
	})
	if s := statusOf(m, "full"); s.State != "waiting" {
		t.Fatalf("before any pass: %+v", s)
	}
	now := t0.Add(12*time.Minute + 10*time.Second)
	if err := m.Pass(context.Background(), now); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"full": "done", "aged": "missing", "nosuch": "failed", "tail": "waiting", "future": "waiting", "backwards": "failed"}
	for id, st := range want {
		if s := statusOf(m, id); s.State != st {
			t.Errorf("%s: %+v, want %s", id, s, st)
		}
	}
	if s := statusOf(m, "full"); s.Files != 3 || s.Sent != 3 || s.Bytes != 300 {
		t.Errorf("full: %+v", s)
	}
	reasons := map[string]string{"full": "", "aged": wire.ClipReasonAgedOut, "nosuch": wire.ClipReasonNoRecording,
		"backwards": wire.ClipReasonBadWindow}
	for id, r := range reasons {
		if s := statusOf(m, id); s.StateReason != r {
			t.Errorf("%s: %+v, want reason %q", id, s, r)
		}
	}
	if s := statusOf(m, "nosuch"); s.Detail != "no recording for this stream on this station" {
		t.Errorf("nosuch: %+v", s)
	}
	// The window 10:08-10:15 is not settled until 10:16:30, but its finished files go up already.
	if s := statusOf(m, "tail"); s.Sent != 2 {
		t.Errorf("tail: %+v", s)
	}
	if len(up.calls) != 5 {
		t.Fatalf("uploads %+v", up.calls)
	}
	// Oldest window first; each file with its own span.
	if c := up.calls[0]; !c.start.Equal(t0.Add(2*time.Minute)) || !c.end.Equal(t0.Add(3*time.Minute)) || c.sid != "cam" {
		t.Fatalf("first upload %+v", c)
	}

	if err := m.Pass(context.Background(), t0.Add(17*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if s := statusOf(m, "tail"); s.State != "partial" || s.StateReason != wire.ClipReasonPartCovered || s.Sent != 2 || s.Detail == "" {
		t.Errorf("tail: %+v", s)
	}
	if s := statusOf(m, "future"); s.State != "partial" || s.Sent != 1 {
		t.Errorf("future: %+v", s)
	}
	// 10:09 is in both tail and future: sent once.
	if len(up.calls) != 5 {
		t.Fatalf("a sent file was sent again: %+v", up.calls)
	}
}

func TestClipMissingInGap(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0, 10)
	m := newTestManager(t, dir, filepath.Join(t.TempDir(), "clips.json"), &fakeUploader{})
	m.Set([]wire.ClipRequest{req("gap", 3*time.Minute, 5*time.Minute)})
	_ = m.Pass(context.Background(), t0.Add(time.Hour))
	if s := statusOf(m, "gap"); s.State != "missing" || s.StateReason != wire.ClipReasonNotRecorded || s.Detail != "the buffer has no recording in this window" {
		t.Fatalf("%+v", s)
	}
}

func TestClipWaitsForFileBeingWritten(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0)
	now := t0.Add(4 * time.Minute)
	writeClip(t, dir, t0.Add(time.Minute), now.Add(-5*time.Second), 100) // still growing
	up := &fakeUploader{}
	m := newTestManager(t, dir, filepath.Join(t.TempDir(), "clips.json"), up)
	m.Set([]wire.ClipRequest{req("c", 0, 90*time.Second)})
	_ = m.Pass(context.Background(), now)
	if s := statusOf(m, "c"); s.State != "waiting" || s.Sent != 1 || s.Files != 2 {
		t.Fatalf("%+v", s)
	}
}

func TestClipTransientThenDone(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0, 1)
	failing := true
	up := &fakeUploader{fail: func(upload) error {
		if failing {
			return &uplink.StatusError{Op: "segment upload", Code: 503, Message: "busy"}
		}
		return nil
	}}
	m := newTestManager(t, dir, filepath.Join(t.TempDir(), "clips.json"), up)
	m.Set([]wire.ClipRequest{req("c", 0, 2*time.Minute)})
	var during string
	up.seen = func() { during = statusOf(m, "c").State }
	now := t0.Add(time.Hour)
	if err := m.Pass(context.Background(), now); err == nil {
		t.Fatal("a transient failure should stop the pass")
	}
	if during != "uploading" {
		t.Fatalf("state while sending: %q", during)
	}
	if s := statusOf(m, "c"); s.State != "uploading" || s.StateReason != wire.ClipReasonUploadRetrying || s.Detail == "" || s.Sent != 0 {
		t.Fatalf("%+v", s)
	}
	failing = false
	if err := m.Pass(context.Background(), now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if s := statusOf(m, "c"); s.State != "done" || s.Sent != 2 {
		t.Fatalf("%+v", s)
	}
}

func TestClipPermanentRefusal(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0, 1)
	up := &fakeUploader{fail: func(upload) error {
		return &uplink.StatusError{Op: "segment upload", Code: 422, Message: "unknown stream"}
	}}
	state := filepath.Join(t.TempDir(), "clips.json")
	m := newTestManager(t, dir, state, up)
	m.Set([]wire.ClipRequest{req("c", 0, 2*time.Minute)})
	if err := m.Pass(context.Background(), t0.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if s := statusOf(m, "c"); s.State != "failed" || s.StateReason != wire.ClipReasonUploadRejected || s.Detail == "" {
		t.Fatalf("%+v", s)
	}
	m2 := newTestManager(t, dir, state, &fakeUploader{})
	m2.Set([]wire.ClipRequest{req("c", 0, 2*time.Minute)})
	_ = m2.Pass(context.Background(), t0.Add(time.Hour))
	if s := statusOf(m2, "c"); s.State != "failed" {
		t.Fatalf("after restart: %+v", s)
	}
}

func TestClipStateSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0, 1, 2)
	state := filepath.Join(t.TempDir(), "clips.json")
	up := &fakeUploader{}
	m := newTestManager(t, dir, state, up)
	reqs := []wire.ClipRequest{req("a", 0, 2*time.Minute), req("b", 2*time.Minute, 3*time.Minute)}
	m.Set(reqs)
	_ = m.Pass(context.Background(), t0.Add(time.Hour))
	if len(up.calls) != 3 {
		t.Fatalf("uploads %+v", up.calls)
	}

	up2 := &fakeUploader{}
	m2 := newTestManager(t, dir, state, up2)
	m2.Set(reqs)
	_ = m2.Pass(context.Background(), t0.Add(time.Hour))
	if len(up2.calls) != 0 {
		t.Fatalf("resent after restart: %+v", up2.calls)
	}
	if s := statusOf(m2, "a"); s.State != "done" || s.Sent != 2 {
		t.Fatalf("%+v", s)
	}

	m2.Set(reqs[1:])
	if len(m2.Status()) != 1 {
		t.Fatalf("status %+v", m2.Status())
	}
	up3 := &fakeUploader{}
	m3 := newTestManager(t, dir, state, up3)
	m3.Set(reqs)
	_ = m3.Pass(context.Background(), t0.Add(time.Hour))
	if len(up3.calls) != 2 {
		t.Fatalf("a forgotten request should start over: %+v", up3.calls)
	}
}

func TestClipKeepsSentAfterPrune(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0, 1, 2)
	state := filepath.Join(t.TempDir(), "clips.json")
	m, err := New([]Config{{SID: "cam", Dir: dir, Record: &Record{URL: "rtsp://cam/1"}, Keep: Duration(time.Hour)}},
		Options{StateFile: state, Upload: (&fakeUploader{}).up})
	if err != nil {
		t.Fatal(err)
	}
	m.Set([]wire.ClipRequest{req("c", 0, 2*time.Minute)})
	_ = m.Pass(context.Background(), t0.Add(10*time.Minute))
	m.recs[0].prune(t0.Add(3*time.Hour), nil)
	_ = m.Pass(context.Background(), t0.Add(3*time.Hour))
	if s := statusOf(m, "c"); s.State != "done" || s.Sent != 2 {
		t.Fatalf("%+v", s)
	}
}
