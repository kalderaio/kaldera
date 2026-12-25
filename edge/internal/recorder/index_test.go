package recorder

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

var t0 = time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)

// writeClip writes a file named by its start, last written at mtime.
func writeClip(t *testing.T, dir string, start, mtime time.Time, size int) string {
	t.Helper()
	path := filepath.Join(dir, start.Format("20060102T150405Z")+".mp4")
	if err := os.WriteFile(path, make([]byte, size), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, mtime, mtime); err != nil {
		t.Fatal(err)
	}
	return path
}

// minutes writes one-minute files from t0 for each offset in minutes.
func minutes(t *testing.T, dir string, offsets ...int) {
	for _, m := range offsets {
		s := t0.Add(time.Duration(m) * time.Minute)
		writeClip(t, dir, s, s.Add(time.Minute), 100)
	}
}

func TestIndexSpans(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0, 1, 2, 5, 6)
	// Stopped early: last written 20 s after it began.
	writeClip(t, dir, t0.Add(10*time.Minute), t0.Add(10*time.Minute+20*time.Second), 50)
	if err := os.WriteFile(filepath.Join(dir, "notes.mp4"), []byte("x"), 0o640); err != nil {
		t.Fatal(err)
	}
	r := newRecording(Config{SID: "cam", Dir: dir})
	idx := r.Index(t0.Add(time.Hour))
	if idx.Source != "nvr" || idx.State != "idle" || idx.Files != 6 || idx.Bytes != 550 {
		t.Fatalf("index %+v", idx)
	}
	want := []wire.TimeSpan{
		{From: t0, To: t0.Add(3 * time.Minute)},
		{From: t0.Add(5 * time.Minute), To: t0.Add(7 * time.Minute)},
		{From: t0.Add(10 * time.Minute), To: t0.Add(10*time.Minute + 20*time.Second)},
	}
	if len(idx.Spans) != len(want) {
		t.Fatalf("spans %v", idx.Spans)
	}
	for i := range want {
		if !idx.Spans[i].From.Equal(want[i].From) || !idx.Spans[i].To.Equal(want[i].To) {
			t.Fatalf("span %d = %v, want %v", i, idx.Spans[i], want[i])
		}
	}
	if !idx.Oldest.Equal(t0) || !idx.Newest.Equal(want[2].To) {
		t.Fatalf("oldest %v newest %v", idx.Oldest, idx.Newest)
	}
}

func TestIndexMtimeTiming(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "clip-a.mp4")
	if err := os.WriteFile(path, []byte("abc"), 0o640); err != nil {
		t.Fatal(err)
	}
	end := t0.Add(5 * time.Minute)
	_ = os.Chtimes(path, end, end)
	r := newRecording(Config{SID: "cam", Dir: dir, Timing: "mtime", Period: Duration(5 * time.Minute)})
	idx := r.Index(t0.Add(time.Hour))
	if len(idx.Spans) != 1 || !idx.Spans[0].From.Equal(t0) || !idx.Spans[0].To.Equal(end) {
		t.Fatalf("spans %v", idx.Spans)
	}
}

func TestIndexCachedBetweenScans(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0)
	r := newRecording(Config{SID: "cam", Dir: dir})
	now := t0.Add(time.Hour)
	r.Index(now)
	minutes(t, dir, 1)
	if r.Index(now.Add(10*time.Second)).Files != 1 {
		t.Fatal("rescanned within 30 s")
	}
	if r.Index(now.Add(rescanEvery)).Files != 2 {
		t.Fatal("not rescanned after 30 s")
	}
}

func TestIndexMissingFolderFails(t *testing.T) {
	r := newRecording(Config{SID: "cam", Dir: filepath.Join(t.TempDir(), "gone")})
	if idx := r.Index(t0); idx.State != "failed" || idx.Detail == "" {
		t.Fatalf("index %+v", idx)
	}
}

func TestMergeSpansCapDropsOldestGaps(t *testing.T) {
	var files []file
	for i := range 60 {
		s := t0.Add(time.Duration(i) * 10 * time.Minute)
		files = append(files, file{start: s, end: s.Add(time.Minute)})
	}
	spans := mergeSpans(files, wire.MaxRecordingSpans)
	if len(spans) != wire.MaxRecordingSpans {
		t.Fatalf("%d spans", len(spans))
	}
	if !spans[0].From.Equal(t0) || !spans[0].To.Equal(files[10].end) {
		t.Fatalf("first span %v", spans[0])
	}
	if last := spans[len(spans)-1]; !last.From.Equal(files[59].start) || !last.To.Equal(files[59].end) {
		t.Fatalf("newest span %v", last)
	}
	for i := 1; i < len(spans); i++ {
		if spans[i].To.Sub(spans[i].From) != time.Minute {
			t.Fatalf("span %d was merged: %v", i, spans[i])
		}
	}
}

func TestMergeSpansTolerance(t *testing.T) {
	files := []file{
		{start: t0, end: t0.Add(time.Minute)},
		{start: t0.Add(time.Minute + time.Second), end: t0.Add(2 * time.Minute)},
		{start: t0.Add(2*time.Minute + 5*time.Second), end: t0.Add(3 * time.Minute)},
	}
	if spans := mergeSpans(files, 10); len(spans) != 2 {
		t.Fatalf("spans %v", spans)
	}
}

func TestPruneByAgeAndBytes(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0, 1, 2, 3, 4, 5)
	now := t0.Add(6 * time.Minute)
	r := newRecording(Config{SID: "cam", Dir: dir, Record: &Record{URL: "rtsp://cam/1"}, Keep: Duration(4 * time.Minute), MaxBytes: 300})
	r.prune(now, nil)
	left, _ := filepath.Glob(filepath.Join(dir, "*.mp4"))
	// Age drops 10:00 (ended before 10:02); bytes then drop 10:01 and 10:02 to leave 300.
	if len(left) != 3 || filepath.Base(left[0]) != t0.Add(3*time.Minute).Format("20060102T150405Z")+".mp4" {
		t.Fatalf("left %v", left)
	}
}

func TestPruneKeepsNewest(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0, 1)
	r := newRecording(Config{SID: "cam", Dir: dir, Record: &Record{URL: "rtsp://cam/1"}, MaxBytes: 1})
	r.prune(t0.Add(time.Hour), nil)
	if left, _ := filepath.Glob(filepath.Join(dir, "*.mp4")); len(left) != 1 {
		t.Fatalf("left %v", left)
	}
}

func TestPruneNeverTouchesRecorderFolder(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0, 1, 2)
	r := newRecording(Config{SID: "cam", Dir: dir, Keep: Duration(time.Second), MaxBytes: 1})
	r.prune(t0.Add(30*24*time.Hour), nil)
	if left, _ := filepath.Glob(filepath.Join(dir, "*.mp4")); len(left) != 3 {
		t.Fatalf("an NVR folder was pruned: %v", left)
	}
}

func TestPruneHoldsRequestedWindows(t *testing.T) {
	dir := t.TempDir()
	minutes(t, dir, 0, 1, 2, 3, 4, 5)
	r := newRecording(Config{SID: "cam", Dir: dir, Record: &Record{URL: "rtsp://cam/1"}, Keep: Duration(2 * time.Minute)})
	held := []wire.TimeSpan{{From: t0.Add(30 * time.Second), To: t0.Add(90 * time.Second)}}
	r.prune(t0.Add(6*time.Minute), held)
	left, _ := filepath.Glob(filepath.Join(dir, "*.mp4"))
	// 10:00 and 10:01 overlap the held window and stay; 10:02 ended before the cutoff (10:04) and goes.
	if len(left) != 5 || filepath.Base(left[2]) != t0.Add(3*time.Minute).Format("20060102T150405Z")+".mp4" {
		t.Fatalf("left %v", left)
	}
}
