package main

import (
	"log/slog"
	"os/exec"
	"time"
)

const liveFPS = 5

// publish: no B-frames for low delay, and a key frame every 2 s, which WebRTC players need to start.
func publish(url, label string) {
	for {
		if err := publishOnce(url, label); err != nil {
			slog.Warn("camsim: live stream stopped; restarting", "err", err)
		}
		time.Sleep(3 * time.Second)
	}
}

func publishOnce(url, label string) error {
	cmd := exec.Command("ffmpeg", "-loglevel", "error", "-f", "image2pipe", "-framerate", "5", "-i", "-",
		"-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-profile:v", "baseline", "-bf", "0",
		"-g", "10", "-pix_fmt", "yuv420p", "-f", "rtsp", "-rtsp_transport", "tcp", url)
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	tick := time.NewTicker(time.Second / liveFPS)
	defer tick.Stop()
	for {
		select {
		case err := <-done:
			return err
		case now := <-tick.C:
			b, err := encode(frame("live", label, now))
			if err != nil {
				return err
			}
			if _, err := in.Write(b); err != nil {
				_ = cmd.Process.Kill()
				return <-done
			}
		}
	}
}
