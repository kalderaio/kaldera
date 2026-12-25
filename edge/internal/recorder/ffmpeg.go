package recorder

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const fileLayout = "%Y%m%dT%H%M%SZ.mp4"

// streamURL is the camera's address with its credentials, for ffmpeg only.
func streamURL(r *Record) (string, error) {
	u, err := url.Parse(r.URL)
	if err != nil {
		return "", fmt.Errorf("record.url: %s", redact(err.Error(), r.Password))
	}
	if r.Username != "" {
		u.User = url.UserPassword(r.Username, r.Password)
	}
	return u.String(), nil
}

// ffmpegArgs records the stream as it comes (no re-encoding), video and any audio, cut on whole segments of the
// clock into files named by their UTC start. ffmpeg must run with TZ=UTC for those names.
func ffmpegArgs(r *Record, dir string) ([]string, error) {
	src, err := streamURL(r)
	if err != nil {
		return nil, err
	}
	seg := time.Minute
	if r.Segment > 0 {
		seg = time.Duration(r.Segment)
	}
	args := []string{"-hide_banner", "-loglevel", "warning", "-nostdin"}
	if strings.HasPrefix(strings.ToLower(src), "rtsp") {
		transport := r.Transport
		if transport == "" {
			transport = "tcp"
		}
		args = append(args, "-rtsp_transport", transport)
	}
	args = append(args,
		"-i", src,
		"-map", "0:v", "-map", "0:a?", "-c", "copy",
		"-f", "segment",
		"-segment_time", strconv.FormatFloat(seg.Seconds(), 'f', -1, 64),
		"-segment_atclocktime", "1",
		"-segment_format", "mp4",
		"-reset_timestamps", "1",
		"-strftime", "1",
		filepath.Join(dir, fileLayout),
	)
	return args, nil
}

var userinfo = regexp.MustCompile(`//[^/@\s]+@`)

// redact hides the credentials in a URL, and the password wherever else it appears (ffmpeg may echo it).
func redact(s, password string) string {
	s = userinfo.ReplaceAllString(s, "//***@")
	if password != "" {
		s = strings.ReplaceAll(s, password, "***")
		if esc := url.QueryEscape(password); esc != password {
			s = strings.ReplaceAll(s, esc, "***")
		}
		if esc := url.PathEscape(password); esc != password {
			s = strings.ReplaceAll(s, esc, "***")
		}
	}
	return s
}

var firstPause = time.Second

const (
	quickExit  = 30 * time.Second
	failAfter  = 3
	maxBackoff = 2 * time.Minute
)

// supervise keeps ffmpeg recording until ctx is done: it restarts it with a growing pause, calls the recording failed
// after repeated quick exits, and kills one that stops writing files.
func (r *Recording) supervise(ctx context.Context, ffmpeg string) {
	if err := os.MkdirAll(r.cfg.Dir, 0o750); err != nil {
		r.setState("failed", "recording folder: "+err.Error())
		return
	}
	args, err := ffmpegArgs(r.cfg.Record, r.cfg.Dir)
	if err != nil {
		r.setState("failed", err.Error())
		return
	}
	pw := r.cfg.Record.Password
	quick := 0
	pause := firstPause
	for ctx.Err() == nil {
		started := time.Now()
		out, err := r.runOnce(ctx, ffmpeg, args)
		if ctx.Err() != nil {
			return
		}
		why := "ffmpeg exited"
		if err != nil {
			why = "ffmpeg: " + err.Error()
		}
		if line := lastLine(out); line != "" {
			why += ": " + line
		}
		why = redact(why, pw)
		if time.Since(started) < quickExit {
			quick++
		} else {
			quick, pause = 0, firstPause
		}
		if quick >= failAfter {
			r.setState("failed", why)
		}
		slog.Warn("recorder: ffmpeg stopped; restarting", "sid", r.cfg.SID, "url", redact(r.cfg.Record.URL, pw),
			"reason", why, "retry_in", pause)
		select {
		case <-ctx.Done():
			return
		case <-time.After(pause):
		}
		pause = min(2*pause, maxBackoff)
	}
}

func (r *Recording) runOnce(ctx context.Context, ffmpeg string, args []string) (string, error) {
	cmd := exec.CommandContext(ctx, ffmpeg, args...)
	cmd.Env = append(os.Environ(), "TZ=UTC")
	stderr := &tail{max: 4096}
	cmd.Stderr = stderr
	if err := cmd.Start(); err != nil {
		return "", err
	}
	r.mu.Lock()
	r.running, r.upSince = true, time.Now()
	r.mu.Unlock()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	watch := time.NewTicker(rescanEvery)
	defer watch.Stop()
	healthy := time.NewTimer(quickExit)
	defer healthy.Stop()
	defer func() {
		r.mu.Lock()
		r.running = false
		r.mu.Unlock()
	}()
	for {
		select {
		case err := <-done:
			return stderr.String(), err
		case <-healthy.C:
			r.setState("recording", "")
		case <-watch.C:
			if stale, _ := r.stale(time.Now()); stale {
				_ = cmd.Process.Kill()
				<-done
				return stderr.String() + "\nno new file written; restarted", nil
			}
		}
	}
}

// stale reports a running ffmpeg that has written no file for three segments.
func (r *Recording) stale(now time.Time) (bool, time.Time) {
	files, _ := r.snapshot(now)
	var newest time.Time
	if len(files) > 0 {
		newest = files[len(files)-1].mtime
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	limit := 3*r.cfg.segment() + r.cfg.stableAfter()
	return r.running && now.Sub(r.upSince) > limit && now.Sub(newest) > limit, newest
}

func (r *Recording) setState(state, detail string) {
	r.mu.Lock()
	r.state, r.detail = state, detail
	r.mu.Unlock()
}

func lastLine(s string) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	return strings.TrimSpace(lines[len(lines)-1])
}

// tail keeps the last bytes a process wrote.
type tail struct {
	mu  sync.Mutex
	max int
	buf []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, p...)
	if len(t.buf) > t.max {
		t.buf = t.buf[len(t.buf)-t.max:]
	}
	return len(p), nil
}

func (t *tail) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return string(bytes.ToValidUTF8(t.buf, nil))
}
