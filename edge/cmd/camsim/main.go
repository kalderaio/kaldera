// Command camsim simulates a station camera for the demo. -clips and -live need ffmpeg on the PATH.
//
//	camsim -listen 127.0.0.1:15680 -label ST01 -clips .state/demo/clips -clip-every 5m -live rtsp://u:p@relay:8554/sim/st01
//	GET /snapshot.jpg?view=visual|thermal
//
// A thermal still carries its palette and temperature span in a JPEG comment, as palette-only thermal cameras do.
package main

import (
	"bytes"
	"flag"
	"fmt"
	"image"
	"image/jpeg"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

func main() {
	listen := flag.String("listen", "127.0.0.1:15680", "address for the snapshot URL")
	label := flag.String("label", "CAM", "name burned into the frame")
	clips := flag.String("clips", "", "directory for recorded clips; empty records none")
	clipEvery := flag.Duration("clip-every", 5*time.Minute, "length of each clip, and how often one is written")
	liveURL := flag.String("live", "", "RTSP URL to publish a live stream to; empty publishes none")
	flag.Parse()

	_, noFFmpeg := exec.LookPath("ffmpeg")
	if noFFmpeg != nil && (*clips != "" || *liveURL != "") {
		slog.Warn("camsim: ffmpeg not found; recording no clips and publishing no live stream")
	}
	if *clips != "" && noFFmpeg == nil {
		go record(*clips, *label, *clipEvery)
	}
	if *liveURL != "" && noFFmpeg == nil {
		go publish(*liveURL, *label)
	}
	http.HandleFunc("GET /snapshot.jpg", func(w http.ResponseWriter, r *http.Request) {
		view := r.URL.Query().Get("view")
		b, err := encode(frame(view, *label, time.Now()))
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if view == "thermal" {
			b = withComment(b, fmt.Sprintf("kal-thermal palette=ironbow min=%g max=%g", thermalMinC, thermalMaxC))
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(b)
	})
	slog.Info("camsim listening", "addr", *listen)
	srv := &http.Server{Addr: *listen, ReadHeaderTimeout: 5 * time.Second}
	if err := srv.ListenAndServe(); err != nil {
		slog.Error("camsim", "err", err)
		os.Exit(1)
	}
}

func frame(view, label string, t time.Time) *image.RGBA {
	img := visual(t)
	switch view {
	case "thermal":
		img = thermal(t)
	case "live":
	default:
		view = "visual"
	}
	drawText(img, 10, 10, 2, strings.ToUpper(fmt.Sprintf("%s %s  %s UTC", label, view, t.UTC().Format("2006-01-02 15:04:05"))))
	return img
}

// The temperatures the ironbow palette spans in a thermal still, coldest to hottest.
const thermalMinC, thermalMaxC = 0.0, 450.0

// withComment inserts a JPEG comment (COM) segment right after the start-of-image marker.
func withComment(jpg []byte, text string) []byte {
	if len(jpg) < 2 || len(text) > 65000 {
		return jpg
	}
	n := len(text) + 2
	seg := append([]byte{0xFF, 0xFE, byte(n >> 8), byte(n)}, text...)
	out := make([]byte, 0, len(jpg)+len(seg))
	out = append(out, jpg[:2]...)
	out = append(out, seg...)
	return append(out, jpg[2:]...)
}

func encode(img image.Image) ([]byte, error) {
	var b bytes.Buffer
	err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 80})
	return b.Bytes(), err
}

// record writes beside the final name and renames, so a collector never sees half a clip.
func record(dir, label string, every time.Duration) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		slog.Error("camsim: clips directory", "err", err)
		return
	}
	for {
		start := time.Now().Truncate(every)
		time.Sleep(time.Until(start.Add(every)))
		if err := clip(dir, label, start, every); err != nil {
			slog.Warn("camsim: clip failed", "err", err)
		}
	}
}

func clip(dir, label string, start time.Time, length time.Duration) error {
	tmp, err := os.MkdirTemp("", "camsim-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	const frames = 60
	for i := 0; i < frames; i++ {
		b, err := encode(frame("visual", label, start.Add(length*time.Duration(i)/frames)))
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(tmp, fmt.Sprintf("%04d.jpg", i)), b, 0o600); err != nil {
			return err
		}
	}
	out := filepath.Join(tmp, "clip.mp4")
	cmd := exec.Command("ffmpeg", "-loglevel", "error", "-y", "-framerate", "12", "-i", filepath.Join(tmp, "%04d.jpg"),
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out)
	if b, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("ffmpeg: %v: %s", err, b)
	}
	final := filepath.Join(dir, start.UTC().Format("20060102T150405Z")+".mp4")
	part := final + ".part"
	if err := copyFile(out, part); err != nil {
		return err
	}
	return os.Rename(part, final)
}

func copyFile(from, to string) error {
	b, err := os.ReadFile(from)
	if err != nil {
		return err
	}
	return os.WriteFile(to, b, 0o600)
}
