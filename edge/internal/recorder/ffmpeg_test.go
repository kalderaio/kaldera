package recorder

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestFFmpegArgs(t *testing.T) {
	rec := &Record{URL: "rtsp://10.0.0.5:554/Streaming/101", Username: "viewer", Password: "p@ss:w/rd", Segment: Duration(2 * time.Minute)}
	args, err := ffmpegArgs(rec, "/var/lib/cam1")
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(args, " ")
	for _, want := range []string{
		"-rtsp_transport tcp",
		"-i rtsp://viewer:p%40ss%3Aw%2Frd@10.0.0.5:554/Streaming/101",
		"-map 0:v -map 0:a? -c copy",
		"-f segment -segment_time 120 -segment_atclocktime 1 -segment_format mp4 -reset_timestamps 1 -strftime 1",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("missing %q in %s", want, joined)
		}
	}
	if last := args[len(args)-1]; last != filepath.Join("/var/lib/cam1", "%Y%m%dT%H%M%SZ.mp4") {
		t.Errorf("output %q", last)
	}
	if slices.Contains(args, "-vcodec") || strings.Contains(joined, "libx264") {
		t.Error("must not re-encode")
	}

	udp, _ := ffmpegArgs(&Record{URL: "rtsp://cam/1", Transport: "udp"}, "/d")
	if !strings.Contains(strings.Join(udp, " "), "-rtsp_transport udp -i rtsp://cam/1 ") {
		t.Errorf("udp: %v", udp)
	}
	other, _ := ffmpegArgs(&Record{URL: "http://cam/stream.flv"}, "/d")
	if slices.Contains(other, "-rtsp_transport") {
		t.Errorf("transport flag on a non-RTSP source: %v", other)
	}
}

func TestRedact(t *testing.T) {
	pw := "p@ss:w/rd"
	for _, in := range []string{
		"[rtsp @ 0x1] method DESCRIBE failed: 401 rtsp://viewer:p%40ss:w%2Frd@10.0.0.5/1",
		"wrong password p@ss:w/rd",
		"escaped p%40ss%3Aw%2Frd",
	} {
		out := redact(in, pw)
		if strings.Contains(out, "p@ss") || strings.Contains(out, "p%40ss") || strings.Contains(out, "viewer:") {
			t.Errorf("redact(%q) = %q", in, out)
		}
	}
	if got := redact("rtsp://u:x@cam/1", ""); got != "rtsp://***@cam/1" {
		t.Errorf("got %q", got)
	}
}

func TestLoadReadsPasswordFile(t *testing.T) {
	dir := t.TempDir()
	pw := filepath.Join(dir, "pw")
	_ = os.WriteFile(pw, []byte("  s3cret\n"), 0o600)
	cfgPath := filepath.Join(dir, "rec.json")
	_ = os.WriteFile(cfgPath, []byte(`[
		{"sid": "FDSN:XX_MRP01_CAM_V_0_0", "dir": "/rec/1", "keep": "48h", "stable_after": 30000000000,
		 "record": {"url": "rtsp://cam/1", "username": "u", "password_file": "`+pw+`", "segment": "2m"}},
		{"sid": "FDSN:XX_MRP02_CAM_V_0_0", "dir": "/nvr/ch2", "timing": "mtime", "period": "5m", "patterns": ["*.mp4", "*/*.mp4"]}
	]`), 0o600)
	cfgs, err := Load(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	c := cfgs[0]
	if c.Record.Password != "s3cret" || c.keep() != 48*time.Hour || c.stableAfter() != 30*time.Second || c.period() != 2*time.Minute {
		t.Fatalf("config %+v %+v", c, c.Record)
	}
	if cfgs[1].source() != "nvr" || cfgs[1].period() != 5*time.Minute {
		t.Fatalf("nvr config %+v", cfgs[1])
	}

	_ = os.WriteFile(cfgPath, []byte(`[{"sid": "a", "dir": "/x"}, {"sid": "a", "dir": "/y"}]`), 0o600)
	if _, err := Load(cfgPath); err == nil {
		t.Fatal("duplicate sid accepted")
	}
	_ = os.WriteFile(cfgPath, []byte(`[{"sid": "a", "dir": "/x", "record": {"url": "rtsp://c", "transport": "http"}}]`), 0o600)
	if _, err := Load(cfgPath); err == nil {
		t.Fatal("bad transport accepted")
	}
}

func TestSuperviseFailsAfterQuickExits(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell script")
	}
	dir := t.TempDir()
	fake := filepath.Join(dir, "ffmpeg")
	script := "#!/bin/sh\necho \"$TZ $*\" >> " + filepath.Join(dir, "calls") + "\necho 'Connection refused rtsp://u:hunter2@cam/1' >&2\nexit 1\n"
	if err := os.WriteFile(fake, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	old := firstPause
	firstPause = 10 * time.Millisecond
	defer func() { firstPause = old }()

	r := newRecording(Config{SID: "cam", Dir: filepath.Join(dir, "rec"), Record: &Record{URL: "rtsp://cam/1", Username: "u", Password: "hunter2"}})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); r.supervise(ctx, fake) }()
	deadline := time.Now().Add(5 * time.Second)
	for !strings.Contains(r.Index(time.Now()).Detail, "refused") && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
	idx := r.Index(time.Now())
	if idx.State != "failed" || !strings.Contains(idx.Detail, "Connection refused") || strings.Contains(idx.Detail, "hunter2") {
		t.Fatalf("index %+v", idx)
	}
	calls, _ := os.ReadFile(filepath.Join(dir, "calls"))
	if lines := strings.Count(string(calls), "\n"); lines < failAfter || !strings.HasPrefix(string(calls), "UTC ") {
		t.Fatalf("calls %q", calls)
	}
}
