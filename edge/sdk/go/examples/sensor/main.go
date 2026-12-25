// Command sensor is an example program for a station: it reads an SO2 sensor every second, sends the readings and a
// spectrum file every five minutes through the local agent, and reports its own health.
//
//	cd edge && KALDERA_AGENT_SOCKET=../.state/demo/st01/agent.sock go run ./sdk/go/examples/sensor
//
// Replace readSO2 and spectrum with the real instrument; the rest is what any station program needs.
package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"log/slog"
	"math"
	"math/rand"
	"os"
	"os/signal"
	"syscall"
	"time"

	sdk "github.com/openkaldera/kaldera/edge/sdk/go"
)

const (
	channel = "so2"
	sid     = "FDSN:XX_ST01_SP_Y_S_P"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	agent := sdk.Dial("")
	batch := &sdk.Batcher{Client: agent, OnError: func(err error, obs []sdk.Observation) {
		slog.Error("readings refused", "count", len(obs), "err", err)
	}}
	go batch.Run(ctx)

	read := time.NewTicker(time.Second)
	files := time.NewTicker(5 * time.Minute)
	health := time.NewTicker(30 * time.Second)
	defer read.Stop()
	defer files.Stop()
	defer health.Stop()
	var lastErr error
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-read.C:
			v, err := readSO2()
			lastErr = err
			if err == nil {
				batch.Add(sdk.Observation{Channel: channel, Time: now, Value: v})
			}
		case now := <-files.C:
			seg := sdk.Segment{SID: sid, Start: now.Add(-5 * time.Minute), End: now, ContentType: "application/octet-stream"}
			if err := agent.PutSegment(ctx, seg, bytes.NewReader(spectrum())); err != nil {
				slog.Warn("spectrum not handed over; the next one follows", "err", err)
			}
		case <-health.C:
			h := sdk.Health{Component: "so2-sensor", OK: lastErr == nil}
			if lastErr != nil {
				h.Detail = lastErr.Error()
			}
			if d := batch.Dropped(); d > 0 {
				h.OK, h.Detail = false, "readings dropped while the agent was away"
			}
			_ = agent.ReportHealth(ctx, h)
		}
	}
}

func readSO2() (float64, error) {
	return 0.4 + 0.1*math.Sin(float64(time.Now().Unix())/60) + rand.Float64()*0.02, nil
}

func spectrum() []byte {
	var b bytes.Buffer
	for i := 0; i < 512; i++ {
		_ = binary.Write(&b, binary.LittleEndian, float32(math.Exp(-math.Pow(float64(i-200)/40, 2))))
	}
	return b.Bytes()
}
