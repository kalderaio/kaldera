// Command screamcap records a Scream! TCP stream for the site survey and checks what it recorded
// before installation.
//
//	screamcap record  -addr HOST:1567 -out DIR [-duration 48h]
//	screamcap inspect -in DIR [-map-out scream-map.draft.json]
//	screamcap gcf     -in DIR -out DIR
//	screamcap map     -draft scream-map.draft.json -inventory inventory.json [-pins pins.json] -out scream-map.json
//
// record connects like a gateway (start transmission, read only; it never sends anything else) and writes the raw
// bytes it receives, with arrival times, to hourly segments. It reconnects after a failure and records each
// connection, disconnection and the server's identify string as events. Run it from a gateway host.
//
// inspect frames the recording offline and reports: protocol versions and packet lengths (it tests the v31 length
// rather than assuming it), where a v31 sequence number sits (the offset whose 16-bit value counts up packet by
// packet), systems and streams with kind, sample rate, block count, gaps and duplicates, decode errors, and
// arrival latency. -map-out writes a draft mapping file with every data stream, for the registry team to fill in
// SIDs.
//
// map fills the draft's SIDs from the platform's stream inventory (imported from the observatory's StationXML or
// SeisComP inventory). A Scream! stream ID is usually the first four characters of the station (or unit) name, the
// component letter, and the tap digit, so a stream maps to the inventory channel whose station starts with those four
// characters, whose orientation code is the component, and whose sample rate matches. Pins ({"SYSTEM/STREAM": SID})
// settle what the rule cannot. Every stream it cannot map, or can map more than one way, is listed and the command
// fails: a wrong mapping would put real data under the wrong channel. The output is the body of the registry's
// PUT /v1/gateways/{id}/sources/{source}, which delivers it to the gateway.
//
// gcf writes the recorded blocks as GCF files, one per stream and UTC day, as Scream! writes them, so the replay
// path can be checked with ObsPy's independent GCF reader (scripts/test/acceptance/gcf_exactness.py).
package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/edge/internal/capture"
	"github.com/openkaldera/kaldera/edge/internal/scream"
	"github.com/openkaldera/kaldera/shared/gcf"
)

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil)))
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: screamcap record|inspect|gcf|map [flags]")
		os.Exit(2)
	}
	var code int
	switch os.Args[1] {
	case "record":
		code = record(os.Args[2:])
	case "inspect":
		code = inspect(os.Args[2:])
	case "gcf":
		code = exportGCF(os.Args[2:])
	case "map":
		code = buildMap(os.Args[2:])
	default:
		fmt.Fprintln(os.Stderr, "usage: screamcap record|inspect|gcf|map [flags]")
		code = 2
	}
	os.Exit(code)
}

// --- record -------------------------------------------------------------------------------------------

func record(args []string) int {
	fs := flag.NewFlagSet("record", flag.ExitOnError)
	addr := fs.String("addr", "", "Scream! server host:port")
	out := fs.String("out", "", "capture directory")
	duration := fs.Duration("duration", 48*time.Hour, "how long to record")
	idle := fs.Duration("idle", 2*time.Minute, "reconnect when nothing arrives for this long")
	_ = fs.Parse(args)
	if *addr == "" || *out == "" {
		fs.Usage()
		return 2
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ctx, cancel := context.WithTimeout(ctx, *duration)
	defer cancel()

	w := &capture.Writer{Dir: *out}
	defer w.Close()
	slog.Info("recording", "addr", *addr, "out", *out, "until", time.Now().Add(*duration).Format(time.RFC3339))
	backoff := time.Second
	go func() {
		t := time.NewTicker(time.Minute)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				slog.Info("progress", "records", w.Records, "bytes", w.Bytes)
			}
		}
	}()
	for ctx.Err() == nil {
		err := session(ctx, *addr, *idle, w)
		if ctx.Err() != nil {
			break
		}
		_ = w.Event(time.Now(), map[string]string{"event": "disconnected", "error": fmt.Sprint(err)})
		slog.Warn("connection ended; reconnecting", "err", err, "in", backoff)
		select {
		case <-ctx.Done():
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, 30*time.Second)
	}
	_ = w.Event(time.Now(), map[string]string{"event": "stopped"})
	slog.Info("done", "records", w.Records, "bytes", w.Bytes)
	return 0
}

func session(ctx context.Context, addr string, idle time.Duration, w *capture.Writer) error {
	ident := ""
	{
		c := scream.NewControl(addr, 10*time.Second)
		ictx, cancel := context.WithTimeout(ctx, 15*time.Second)
		ident, _ = c.Identify(ictx) // informative only; an old server may not answer
		cancel()
		c.Close()
	}
	d := net.Dialer{Timeout: scream.DialTimeout, KeepAlive: 15 * time.Second}
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	if _, err := conn.Write([]byte{scream.CmdStartXmit}); err != nil {
		return err
	}
	if err := w.Event(time.Now(), map[string]string{"event": "connected", "addr": addr, "identify": ident}); err != nil {
		return err
	}
	buf := make([]byte, 64<<10)
	for {
		_ = conn.SetReadDeadline(time.Now().Add(idle))
		n, err := conn.Read(buf)
		if n > 0 {
			if werr := w.Write(capture.TypeRaw, time.Now(), buf[:n]); werr != nil {
				return werr
			}
		}
		if err != nil {
			return err
		}
	}
}

// --- inspect ------------------------------------------------------------------------------------------

type streamKey struct{ system, stream string }

type streamStats struct {
	SystemID    string  `json:"system_id"`
	StreamID    string  `json:"stream_id"`
	Kind        string  `json:"kind"`
	SampleRate  float64 `json:"sample_rate,omitempty"`
	Blocks      int     `json:"blocks"`
	Duplicates  int     `json:"duplicates"`
	Gaps        int     `json:"gaps"`
	Overlaps    int     `json:"overlaps"`
	First       string  `json:"first"`
	Last        string  `json:"last"`
	LatencyP50  float64 `json:"latency_p50_s,omitempty"`
	LatencyP95  float64 `json:"latency_p95_s,omitempty"`
	lastEnd     time.Time
	seen        map[int64]uint32 // block start -> CRC of its samples, for duplicate detection
	latencies   []float64
	first, last time.Time
}

type seqCandidate struct {
	Offset     int     `json:"offset"`
	BigEndian  bool    `json:"big_endian"`
	Increments float64 `json:"fraction_counting_up"`
}

type inspectReport struct {
	Files         int            `json:"files"`
	Connections   int            `json:"connections"`
	Identify      []string       `json:"identify"`
	Packets       int            `json:"packets"`
	Versions      map[int]int    `json:"versions"`
	V31Lengths    map[int]int    `json:"v31_lengths,omitempty"`
	V31SeqOffset  []seqCandidate `json:"v31_sequence_candidates,omitempty"`
	V40SeqGaps    int            `json:"v40_sequence_gaps"`
	ResyncBytes   int            `json:"resync_bytes"`
	DecodeErrors  map[string]int `json:"decode_errors"`
	Streams       []*streamStats `json:"streams"`
	First         string         `json:"first"`
	Last          string         `json:"last"`
	DurationHours float64        `json:"duration_hours"`
}

func inspect(args []string) int {
	fs := flag.NewFlagSet("inspect", flag.ExitOnError)
	in := fs.String("in", "", "capture directory or segment file")
	mapOut := fs.String("map-out", "", "write a draft mapping file (scream-map format) here")
	_ = fs.Parse(args)
	if *in == "" {
		fs.Usage()
		return 2
	}
	files, err := capture.Files(*in)
	if err != nil {
		slog.Error("capture", "err", err)
		return 1
	}
	rep := inspectReport{Files: len(files), DecodeErrors: map[string]int{}}
	streams := map[streamKey]*streamStats{}
	var v31Tails [][]byte
	var lastSeq uint16
	haveSeq := false
	var first, last time.Time

	f, err := capture.Frames(*in, func(fr capture.Frame) {
		rep.Packets++
		if first.IsZero() {
			first = fr.At
		}
		last = fr.At
		p, err := scream.ReadPacket(io.MultiReader(bytes.NewReader(fr.Raw), bytes.NewReader(make([]byte, scream.V40Len))))
		if err != nil {
			rep.DecodeErrors["packet: "+err.Error()]++
			return
		}
		if fr.Version == scream.V40 {
			if haveSeq && p.Seq != lastSeq+1 {
				rep.V40SeqGaps++
			}
			lastSeq, haveSeq = p.Seq, true
		} else if len(v31Tails) < 20000 {
			v31Tails = append(v31Tails, fr.Raw[scream.BlockLen:])
		}
		b, err := gcf.Decode(fr.Raw[:scream.BlockLen])
		if err != nil {
			rep.DecodeErrors[err.Error()]++
			return
		}
		k := streamKey{b.SystemID, b.StreamID}
		s := streams[k]
		if s == nil {
			s = &streamStats{SystemID: b.SystemID, StreamID: b.StreamID, Kind: b.Kind.String(), SampleRate: b.SampleRate, seen: map[int64]uint32{}}
			streams[k] = s
		}
		s.Blocks++
		if s.first.IsZero() || b.Start.Before(s.first) {
			s.first = b.Start
		}
		if b.Start.After(s.last) {
			s.last = b.Start
		}
		if b.Kind != gcf.KindData {
			return
		}
		key := b.Start.UnixNano()
		sum := crc(b.Samples)
		if prev, dup := s.seen[key]; dup {
			if prev == sum {
				s.Duplicates++
			} else {
				rep.DecodeErrors["same start, different samples"]++
			}
			return
		}
		s.seen[key] = sum
		period := time.Duration(float64(time.Second) / b.SampleRate)
		if !s.lastEnd.IsZero() {
			switch d := b.Start.Sub(s.lastEnd); {
			case d > period+period/2:
				s.Gaps++
			case d < period/2:
				s.Overlaps++ // arrives earlier than the previous block's end: out of order or a resend
			}
		}
		if b.End().After(s.lastEnd) {
			s.lastEnd = b.End()
		}
		s.latencies = append(s.latencies, fr.At.Sub(b.End()).Seconds())
	}, func(r capture.Record) {
		var e struct {
			Event    string `json:"event"`
			Identify string `json:"identify"`
		}
		_ = json.Unmarshal(r.Payload, &e)
		if e.Event == "connected" {
			rep.Connections++
			if e.Identify != "" && !contains(rep.Identify, e.Identify) {
				rep.Identify = append(rep.Identify, e.Identify)
			}
		}
	})
	if err != nil {
		slog.Error("read", "err", err)
		return 1
	}
	rep.Versions, rep.ResyncBytes = f.Versions, f.Resyncs
	if len(f.V31Lengths) > 0 {
		rep.V31Lengths = f.V31Lengths
	}
	rep.V31SeqOffset = seqCandidates(v31Tails)
	for _, s := range streams {
		sort.Float64s(s.latencies)
		s.LatencyP50, s.LatencyP95 = quantile(s.latencies, 0.5), quantile(s.latencies, 0.95)
		s.First, s.Last = s.first.Format(time.RFC3339), s.last.Format(time.RFC3339)
		rep.Streams = append(rep.Streams, s)
	}
	sort.Slice(rep.Streams, func(i, j int) bool {
		a, b := rep.Streams[i], rep.Streams[j]
		return a.SystemID+"/"+a.StreamID < b.SystemID+"/"+b.StreamID
	})
	if !first.IsZero() {
		rep.First, rep.Last = first.Format(time.RFC3339), last.Format(time.RFC3339)
		rep.DurationHours = math.Round(last.Sub(first).Hours()*100) / 100
	}
	out, _ := json.MarshalIndent(rep, "", "  ")
	fmt.Println(string(out))

	if *mapOut != "" {
		var m struct {
			Streams []draftEntry `json:"streams"`
		}
		for _, s := range rep.Streams {
			if s.Kind != "data" && s.Kind != "status" {
				continue // other block kinds carry nothing the platform archives
			}
			m.Streams = append(m.Streams, draftEntry{SystemID: s.SystemID, StreamID: s.StreamID, Kind: s.Kind,
				SampleRate: s.SampleRate, Note: "screamcap map fills the SID from the inventory"})
		}
		b, _ := json.MarshalIndent(m, "", "  ")
		if err := os.WriteFile(*mapOut, append(b, '\n'), 0o640); err != nil {
			slog.Error("map-out", "err", err)
			return 1
		}
	}
	if len(rep.DecodeErrors) > 0 || rep.ResyncBytes > 0 {
		return 1 // the survey must explain these before the gateways go in
	}
	return 0
}

// seqCandidates finds 16-bit fields in the v31 trailers that count up by one from packet to packet.
func seqCandidates(tails [][]byte) []seqCandidate {
	if len(tails) < 10 {
		return nil
	}
	n := len(tails[0])
	var out []seqCandidate
	for off := 1; off+2 <= n; off++ {
		for _, be := range []bool{true, false} {
			up, pairs := 0, 0
			for i := 1; i < len(tails); i++ {
				if len(tails[i]) < off+2 || len(tails[i-1]) < off+2 {
					continue
				}
				pairs++
				if read16(tails[i][off:], be) == read16(tails[i-1][off:], be)+1 {
					up++
				}
			}
			if pairs > 0 && float64(up)/float64(pairs) > 0.5 {
				out = append(out, seqCandidate{Offset: scream.BlockLen + off, BigEndian: be, Increments: math.Round(float64(up)/float64(pairs)*1000) / 1000})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Increments > out[j].Increments })
	return out
}

func read16(b []byte, be bool) uint16 {
	if be {
		return binary.BigEndian.Uint16(b)
	}
	return binary.LittleEndian.Uint16(b)
}

func crc(s []int32) uint32 {
	var h uint32 = 2166136261
	for _, v := range s {
		h = (h ^ uint32(v)) * 16777619
	}
	return h
}

func quantile(sorted []float64, q float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	return math.Round(sorted[int(q*float64(len(sorted)-1))]*1000) / 1000
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}

// --- gcf ----------------------------------------------------------------------------------------------

// exportGCF writes every distinct data block once, per stream and UTC day, as <system>/<stream>_<YYYYMMDD>.gcf.
func exportGCF(args []string) int {
	fs := flag.NewFlagSet("gcf", flag.ExitOnError)
	in := fs.String("in", "", "capture directory")
	out := fs.String("out", "", "output directory")
	_ = fs.Parse(args)
	if *in == "" || *out == "" {
		fs.Usage()
		return 2
	}
	files := map[string]*os.File{}
	seen := map[string]bool{}
	var werr error
	written := 0
	_, err := capture.Frames(*in, func(fr capture.Frame) {
		if werr != nil {
			return
		}
		b, err := gcf.Decode(fr.Raw[:scream.BlockLen])
		if err != nil || b.Kind != gcf.KindData {
			return
		}
		k := fmt.Sprintf("%s/%s/%d", b.SystemID, b.StreamID, b.Start.UnixNano())
		if seen[k] {
			return
		}
		seen[k] = true
		name := filepath.Join(*out, b.SystemID, fmt.Sprintf("%s_%s.gcf", b.StreamID, b.Start.UTC().Format("20060102")))
		f := files[name]
		if f == nil {
			if werr = os.MkdirAll(filepath.Dir(name), 0o750); werr != nil {
				return
			}
			if f, werr = os.Create(name); werr != nil {
				return
			}
			files[name] = f
		}
		_, werr = f.Write(fr.Raw[:scream.BlockLen])
		written++
	}, nil)
	for _, f := range files {
		if cerr := f.Close(); werr == nil {
			werr = cerr
		}
	}
	if err = errors.Join(err, werr); err != nil {
		slog.Error("gcf", "err", err)
		return 1
	}
	slog.Info("wrote GCF files", "files", len(files), "blocks", written)
	return 0
}
