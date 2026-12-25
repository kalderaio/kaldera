// Command slsim is a SeedLink 3.1 server for development and tests. It publishes one second of a synthetic signal
// per stream per second as 512-byte miniSEED 2.4 Steim-2 records, in a ring per station.
//
//	slsim -listen 127.0.0.1:18000 -streams XX.SL01.00.HHZ,XX.SL01.00.HHN [-rate 100] [-ring 20000]
//	      [-start-seq 16777200] [-backlog 2m] [-drop-every 30s] [-skip-every 45s -skip 5] [-state sim-state.json]
//
// -backlog publishes that much data before the first connection, for a begin time to reach back to. -start-seq makes
// the 24-bit sequence numbers wrap early. -drop-every closes every connection at an interval (a gateway resumes
// after its last sequence number), -skip-every spends -skip sequence numbers of every station without keeping
// packets (a gateway counts them as lost). The state file records what was published and skipped.
package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/edge/internal/scream"
	"github.com/openkaldera/kaldera/edge/internal/seedlink"
	"github.com/openkaldera/kaldera/shared/durable"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

type stream struct {
	Network, Station, Location, Channel string
}

// State is what slsim published, for the checks of a test run.
type State struct {
	T0        time.Time        `json:"t0"`
	Published int64            `json:"published_seconds"`
	Records   int64            `json:"records"`
	Skipped   map[string]int64 `json:"skipped"` // NET_STA -> sequence numbers spent without a packet
	Streams   []string         `json:"streams"`
}

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil)))
	listen := flag.String("listen", "127.0.0.1:18000", "listen address")
	streamsArg := flag.String("streams", "XX.SL01.00.HHZ", "comma-separated NET.STA.LOC.CHA")
	rate := flag.Int("rate", 100, "samples per second")
	ring := flag.Int("ring", 20000, "packets held per station")
	startSeq := flag.Uint("start-seq", 0, "first sequence number of every station")
	backlog := flag.Duration("backlog", 0, "data published before the first connection")
	dropEvery := flag.Duration("drop-every", 0, "close every connection at this interval (0 = never)")
	skipEvery := flag.Duration("skip-every", 0, "spend sequence numbers without packets at this interval (0 = never)")
	skip := flag.Int("skip", 5, "sequence numbers spent each time")
	statePath := flag.String("state", "", "where to record what was published")
	flag.Parse()

	var streams []stream
	for _, s := range strings.Split(*streamsArg, ",") {
		p := strings.Split(strings.TrimSpace(s), ".")
		if len(p) != 4 {
			fail(fmt.Errorf("stream %q is not NET.STA.LOC.CHA", s))
		}
		streams = append(streams, stream{p[0], p[1], p[2], p[3]})
	}
	srv := seedlink.NewServer("slsim", *ring)
	st := State{Skipped: map[string]int64{}, Streams: strings.Split(*streamsArg, ",")}
	for _, s := range streams {
		srv.SetNext(s.Network, s.Station, uint32(*startSeq))
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	ln, err := net.Listen("tcp", *listen)
	fail(err)
	go func() {
		<-ctx.Done()
		ln.Close()
	}()
	go srv.Serve(ln)

	now := time.Now().UTC().Truncate(time.Second)
	st.T0 = now.Add(-backlog.Truncate(time.Second))
	publish := func(sec int64) {
		start := st.T0.Add(time.Duration(sec) * time.Second)
		for _, s := range streams {
			sid, err := mseed3.SID(s.Network, s.Station, s.Location, s.Channel)
			fail(err)
			recs, _, err := mseed3.EncodeV2(&mseed3.Record{SID: sid, Start: start, SampleRate: float64(*rate),
				Samples: scream.SynthBlock(s.Station, s.Channel, sec*int64(*rate), *rate)}, seedlink.RecordLen, 1)
			fail(err)
			for _, r := range recs {
				_, err := srv.Publish(r)
				fail(err)
				st.Records++
			}
		}
		st.Published = sec + 1
	}
	save := func() {
		if *statePath != "" {
			if err := durable.WriteJSON(*statePath, st); err != nil {
				slog.Warn("slsim: state", "err", err)
			}
		}
	}
	var sec int64
	for ; !st.T0.Add(time.Duration(sec+1) * time.Second).After(now); sec++ {
		publish(sec)
	}
	save()
	slog.Info("slsim: serving", "listen", ln.Addr().String(), "streams", len(streams), "backlog_seconds", sec, "start_seq", *startSeq)

	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	lastDrop, lastSkip := time.Now(), time.Now()
	for {
		select {
		case <-ctx.Done():
			save()
			return
		case <-tick.C:
		}
		for ; !st.T0.Add(time.Duration(sec+1) * time.Second).After(time.Now().UTC()); sec++ {
			publish(sec)
		}
		if *dropEvery > 0 && time.Since(lastDrop) >= *dropEvery {
			srv.DropClients()
			lastDrop = time.Now()
			slog.Info("slsim: dropped every connection")
		}
		if *skipEvery > 0 && time.Since(lastSkip) >= *skipEvery {
			seen := map[string]bool{}
			for _, s := range streams {
				k := s.Network + "_" + s.Station
				if !seen[k] {
					seen[k] = true
					srv.Skip(s.Network, s.Station, *skip)
					st.Skipped[k] += int64(*skip)
				}
			}
			lastSkip = time.Now()
			slog.Info("slsim: sequence numbers skipped", "per_station", *skip)
		}
		save()
	}
}

func fail(err error) {
	if err != nil {
		slog.Error("slsim", "err", err)
		os.Exit(1)
	}
}
