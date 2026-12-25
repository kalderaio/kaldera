// Command screamsim is a Scream! server for development and tests, and the verifier for what reached
// the archive.
//
//	screamsim serve  -listen 127.0.0.1:1567 -streams sim-streams.json -state sim-state.json
//	                 [-start-seq 65000] [-skip-live 0.02] [-drop-every 30s] [-duration 60s]
//	                 [-signal volcanic [-inventory inventory.json] [-repeaters 3]]
//	screamsim serve  -listen 127.0.0.1:1567 -capture DIR [-speed 1] -state sim-state.json [...]
//	screamsim verify -archive DIR -state sim-state.json -map scream-map.json [-canary gwid=SID,...]
//	screamsim truth  -start RFC3339 -end RFC3339   the volcanic signal's events, one JSON line each (to check a detector)
//
// With -capture, serve replays a recording made by screamcap (real Scream! blocks, with their original times and
// pacing, -speed times faster; 0 = as fast as the gateway takes them) instead of synthetic blocks, and verify takes
// the expected samples from the same recording. That is the e2e run on real data.
//
// serve publishes one 1-second block per stream per second, with samples from the synthetic signal, and a status
// block per system every 10 seconds. It can drop live delivery of some blocks (they stay in its ring, so a
// gateway must recover them) and close every connection at an interval. It writes what it published to the state
// file, which verify uses to recompute the exact expected archive.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/capture"
	"github.com/openkaldera/kaldera/edge/internal/gateway"
	"github.com/openkaldera/kaldera/edge/internal/scream"
	"github.com/openkaldera/kaldera/shared/durable"
	"github.com/openkaldera/kaldera/shared/gcf"
	"github.com/openkaldera/kaldera/shared/mseed3"
	"github.com/openkaldera/kaldera/shared/sds"
)

type simStream struct {
	SystemID string `json:"system_id"`
	StreamID string `json:"stream_id"`
	Rate     int    `json:"rate"`
}

type simState struct {
	Capture string `json:"capture,omitempty"` // replay mode: the recording
	Signal  string `json:"signal,omitempty"`  // synthetic (default) or volcanic
	// Geometry makes the volcanic signal's arrivals physical; kept so verify and truth reproduce it.
	Geometry  *scream.Geometry `json:"geometry,omitempty"`
	Repeaters int              `json:"repeaters,omitempty"` // volcanic: repeating-event families
	T0        time.Time        `json:"t0"`
	Published int64            `json:"published_seconds"`
	// Done is set when publishing has stopped. Verify only a final state, or a later block will be missing.
	Done    bool        `json:"done"`
	Streams []simStream `json:"streams"`
}

// block returns one second of a stream from sample first, as the state's signal defines it.
func (st *simState) block(s simStream, first int64) []int32 {
	if st.Signal == "volcanic" {
		scream.SetVolcanicGeometry(st.Geometry)
		scream.SetVolcanicRepeaters(st.Repeaters)
		return scream.VolcanicBlock(s.StreamID, st.T0, first, int(s.Rate), float64(s.Rate))
	}
	return scream.SynthBlock(s.SystemID, s.StreamID, first, s.Rate)
}

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil)))
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: screamsim serve|verify [flags]")
		os.Exit(2)
	}
	switch os.Args[1] {
	case "serve":
		serve(os.Args[2:])
	case "verify":
		os.Exit(verify(os.Args[2:]))
	case "truth":
		truth(os.Args[2:])
	default:
		fmt.Fprintln(os.Stderr, "usage: screamsim serve|verify [flags]")
		os.Exit(2)
	}
}

func serve(args []string) {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	listen := fs.String("listen", "127.0.0.1:1567", "listen address")
	streamsPath := fs.String("streams", "", "streams file: {\"streams\":[{system_id, stream_id, rate}]}")
	statePath := fs.String("state", "sim-state.json", "where to record what was published")
	startSeq := fs.Uint("start-seq", 0, "first sequence number")
	ring := fs.Int("ring", 20000, "blocks held for resend")
	skip := fs.Float64("skip-live", 0, "probability a block is not pushed live")
	dropEvery := fs.Duration("drop-every", 0, "close every connection at this interval (0 = never)")
	duration := fs.Duration("duration", 0, "stop publishing after this long (0 = until signalled)")
	capturePath := fs.String("capture", "", "replay this screamcap recording instead of synthetic streams")
	speed := fs.Float64("speed", 1, "replay speed factor; 0 publishes as fast as possible")
	signalKind := fs.String("signal", "synthetic", "synthetic (exercises every encoding) or volcanic (events to pick: VT, MP, LF, rockfall, tremor)")
	invPath := fs.String("inventory", "", "volcanic: station positions from this inventory, so arrivals follow distance")
	summit := fs.String("summit", "-7.5407,100.4457,2930", "volcanic with -inventory: the summit as lat,lon,elevation_m")
	vp := fs.Float64("vp", 2.5, "volcanic with -inventory: P velocity, km/s (homogeneous)")
	vpvs := fs.Float64("vpvs", 1.73, "volcanic with -inventory: Vp/Vs")
	reps := fs.Int("repeaters", 0, "volcanic: half of the events repeat from this many fixed sources (multiplet families)")
	_ = fs.Parse(args)
	if *capturePath != "" {
		replay(*listen, *capturePath, *speed, *statePath, uint16(*startSeq), *ring, *skip, *dropEvery)
		return
	}

	var cfg struct {
		Streams []simStream `json:"streams"`
	}
	data, err := os.ReadFile(*streamsPath)
	must(err)
	must(json.Unmarshal(data, &cfg))
	if len(cfg.Streams) == 0 {
		must(fmt.Errorf("no streams in %s", *streamsPath))
	}

	srv := scream.NewServer("screamsim", *ring, uint16(*startSeq))
	srv.SkipLive = *skip
	ln, err := net.Listen("tcp", *listen)
	must(err)
	go srv.Serve(ln)
	slog.Info("screamsim: listening", "addr", ln.Addr(), "streams", len(cfg.Streams))

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if *duration > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, *duration)
		defer cancel()
	}

	// Block k covers [T0+k, T0+k+1 s). Starting T0 one second back means each block is published just after its
	// last sample, as a digitiser does, so gateway latency is never negative.
	if *signalKind != "synthetic" && *signalKind != "volcanic" {
		must(fmt.Errorf("-signal must be synthetic or volcanic"))
	}
	st := simState{T0: time.Now().UTC().Truncate(time.Second).Add(-time.Second), Streams: cfg.Streams, Signal: *signalKind}
	if *signalKind == "volcanic" {
		st.Repeaters = *reps
	}
	if *signalKind == "volcanic" && *invPath != "" {
		g, err := loadGeometry(*invPath, *summit, *vp, *vpvs)
		must(err)
		st.Geometry = g
		scream.SetVolcanicGeometry(g)
		slog.Info("screamsim: volcanic sources and arrivals from geometry", "stations", len(g.Stations), "vp", *vp, "vp_vs", *vpvs)
	}
	systems := map[string]string{}
	for _, s := range cfg.Streams {
		if len(s.StreamID) >= 4 {
			systems[s.SystemID] = s.StreamID[:4] + "00"
		}
	}
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	lastDrop := time.Now()
	for k := int64(0); ; k++ {
		start := st.T0.Add(time.Duration(k) * time.Second)
		for _, s := range cfg.Streams {
			first := k * int64(s.Rate)
			b, err := gcf.EncodeData(s.SystemID, s.StreamID, start, s.Rate, st.block(s, first))
			must(err)
			_, err = srv.Publish(b)
			must(err)
		}
		if k%10 == 0 {
			for sys, str := range systems {
				b, err := gcf.EncodeStatus(sys, str, start, statusText(sys, k, start))
				must(err)
				srv.Publish(b)
			}
		}
		st.Published = k + 1
		must(durable.WriteJSON(*statePath, st))
		if *dropEvery > 0 && time.Since(lastDrop) >= *dropEvery {
			slog.Info("screamsim: dropping all connections")
			srv.DropClients()
			lastDrop = time.Now()
		}
		select {
		case <-ctx.Done():
			// Keep serving resend requests after publishing stops, until signalled.
			st.Done = true
			must(durable.WriteJSON(*statePath, st))
			slog.Info("screamsim: stopped publishing", "seconds", st.Published)
			if *duration > 0 {
				sig, stop2 := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
				defer stop2()
				<-sig.Done()
			}
			return
		case <-tick.C:
		}
	}
}

// Report is verify's output.
type Report struct {
	OK      bool           `json:"ok"`
	Streams []StreamReport `json:"streams"`
}

// StreamReport is the result for one stream.
type StreamReport struct {
	SID        string `json:"sid"`
	Expected   int64  `json:"expected_records"`
	Found      int64  `json:"found_records"`
	Missing    int64  `json:"missing"`
	Mismatched int64  `json:"mismatched"`
	Unexpected int64  `json:"unexpected"`
	Samples    int64  `json:"samples"`
	Checksum   int64  `json:"sample_sum"` // compared with the libmseed cross-check
	FirstGap   string `json:"first_gap,omitempty"`
}

// replay serves a recording. It publishes the data and status blocks it holds, each once, in recorded order and at
// recorded pacing, then keeps serving resend requests until signalled.
func replay(listen, path string, speed float64, statePath string, startSeq uint16, ring int, skip float64, dropEvery time.Duration) {
	srv := scream.NewServer("screamsim-replay", ring, startSeq)
	srv.SkipLive = skip
	ln, err := net.Listen("tcp", listen)
	must(err)
	go srv.Serve(ln)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	slog.Info("screamsim: replaying", "addr", ln.Addr(), "capture", path, "speed", speed)

	st := simState{Capture: path}
	seen := map[string]bool{}
	var firstAt time.Time
	began := time.Now()
	lastDrop := time.Now()
	published := 0
	_, err = capture.Frames(path, func(fr capture.Frame) {
		if ctx.Err() != nil {
			return
		}
		b, err := gcf.Decode(fr.Raw[:scream.BlockLen])
		if err != nil {
			return // a damaged block is not replayed; inspect reports it
		}
		k := fmt.Sprintf("%s/%s/%d/%d", b.SystemID, b.StreamID, b.Kind, b.Start.UnixNano())
		if seen[k] {
			return
		}
		seen[k] = true
		if firstAt.IsZero() {
			firstAt = fr.At
			st.T0 = b.Start
		}
		if speed > 0 {
			due := began.Add(time.Duration(float64(fr.At.Sub(firstAt)) / speed))
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Until(due)):
			}
		} else if published%200 == 199 {
			// As fast as possible within a bound: 2000 blocks a second, so a block the gateway must recover is
			// still in the resend ring when it asks (live writes already block on a slow reader).
			time.Sleep(100 * time.Millisecond)
		}
		_, err = srv.Publish(fr.Raw[:scream.BlockLen])
		must(err)
		published++
		if published%1000 == 0 {
			st.Published = int64(published)
			must(durable.WriteJSON(statePath, st))
		}
		if dropEvery > 0 && time.Since(lastDrop) >= dropEvery {
			srv.DropClients()
			lastDrop = time.Now()
		}
	}, nil)
	must(err)
	st.Published, st.Done = int64(published), true
	must(durable.WriteJSON(statePath, st))
	slog.Info("screamsim: replay finished; serving resends until signalled", "blocks", published)
	<-ctx.Done()
}

// verifyCapture compares the archive with every distinct data block of the recording, for mapped streams.
func verifyCapture(st simState, sids map[string]string, archive, fdsn, token string) Report {
	type block struct {
		start   time.Time
		rate    float64
		samples []int32
	}
	want := map[string][]block{}
	seen := map[string]bool{}
	_, err := capture.Frames(st.Capture, func(fr capture.Frame) {
		b, err := gcf.Decode(fr.Raw[:scream.BlockLen])
		if err != nil || b.Kind != gcf.KindData {
			return
		}
		sid, ok := sids[b.SystemID+"/"+b.StreamID]
		if !ok || sid == "" {
			return
		}
		k := fmt.Sprintf("%s/%d", sid, b.Start.UnixNano())
		if seen[k] {
			return
		}
		seen[k] = true
		want[sid] = append(want[sid], block{b.Start, b.SampleRate, b.Samples})
	}, nil)
	must(err)
	rep := Report{OK: true}
	for sid, blocks := range want {
		sort.Slice(blocks, func(i, j int) bool { return blocks[i].start.Before(blocks[j].start) })
		sr := StreamReport{SID: sid, Expected: int64(len(blocks))}
		last := blocks[len(blocks)-1]
		end := last.start.Add(time.Duration(float64(len(last.samples)) / last.rate * float64(time.Second)))
		recs, err := readStream(archive, fdsn, token, sid, blocks[0].start, end)
		must(err)
		have := map[int64]*mseed3.Record{}
		for _, r := range recs {
			have[r.Start.UnixNano()] = r
		}
		for _, b := range blocks {
			r, ok := have[b.start.UnixNano()]
			if !ok {
				sr.Missing++
				if sr.FirstGap == "" {
					sr.FirstGap = b.start.Format(time.RFC3339Nano)
				}
				continue
			}
			delete(have, b.start.UnixNano())
			sr.Found++
			if r.SampleRate != b.rate || !equal(r.Samples, b.samples) {
				sr.Mismatched++
			}
			for _, v := range r.Samples {
				sr.Checksum += int64(v)
			}
			sr.Samples += int64(len(r.Samples))
		}
		sr.Unexpected = int64(len(have))
		if sr.Missing+sr.Mismatched+sr.Unexpected > 0 {
			rep.OK = false
		}
		rep.Streams = append(rep.Streams, sr)
	}
	sort.Slice(rep.Streams, func(i, j int) bool { return rep.Streams[i].SID < rep.Streams[j].SID })
	return rep
}

func verify(args []string) int {
	fs := flag.NewFlagSet("verify", flag.ExitOnError)
	archive := fs.String("archive", "", "SDS archive root (read the files directly)")
	fdsn := fs.String("fdsn", "", "or: FDSN web services base URL, read through dataselect (any archive backend)")
	token := fs.String("token", "", "bearer token for -fdsn")
	statePath := fs.String("state", "sim-state.json", "simulator state")
	mapPath := fs.String("map", "", "a Scream! source's mapping ({\"streams\": [...]})")
	canary := fs.String("canary", "", "comma-separated gatewayID=SID pairs to check")
	_ = fs.Parse(args)

	var st simState
	must(durable.ReadJSON(*statePath, &st))
	var m struct {
		Streams []wire.GatewayStream `json:"streams"`
	}
	data, err := os.ReadFile(*mapPath)
	must(err)
	must(json.Unmarshal(data, &m))
	sids := map[string]string{}
	for _, e := range m.Streams {
		sids[e.SystemID+"/"+e.StreamID] = e.SID
	}

	if st.Capture != "" {
		rep := verifyCapture(st, sids, *archive, *fdsn, *token)
		out, _ := json.MarshalIndent(rep, "", "  ")
		fmt.Println(string(out))
		if !rep.OK {
			return 1
		}
		return 0
	}

	rep := Report{OK: true}
	for _, s := range st.Streams {
		sid, mapped := sids[s.SystemID+"/"+s.StreamID]
		if !mapped {
			continue // unmapped on purpose: it must not reach the archive
		}
		sr := StreamReport{SID: sid, Expected: st.Published}
		recs, err := readStream(*archive, *fdsn, *token, sid, st.T0, st.T0.Add(time.Duration(st.Published)*time.Second))
		must(err)
		byStart := map[int64][]int32{}
		for _, r := range recs {
			k := r.Start.Sub(st.T0)
			if k%time.Second != 0 || r.SampleRate != float64(s.Rate) {
				sr.Unexpected++
				continue
			}
			if _, dup := byStart[int64(k/time.Second)]; dup {
				sr.Unexpected++ // a second record for the same block with different content
				continue
			}
			byStart[int64(k/time.Second)] = r.Samples
		}
		for k := int64(0); k < st.Published; k++ {
			got, ok := byStart[k]
			if !ok {
				sr.Missing++
				if sr.FirstGap == "" {
					sr.FirstGap = st.T0.Add(time.Duration(k) * time.Second).Format(time.RFC3339)
				}
				continue
			}
			sr.Found++
			want := st.block(s, k*int64(s.Rate))
			if !equal(got, want) {
				sr.Mismatched++
			}
			for _, v := range got {
				sr.Checksum += int64(v)
			}
			sr.Samples += int64(len(got))
		}
		if sr.Missing+sr.Mismatched+sr.Unexpected > 0 {
			rep.OK = false
		}
		rep.Streams = append(rep.Streams, sr)
	}

	for _, pair := range strings.Split(*canary, ",") {
		if pair == "" {
			continue
		}
		gw, sid, ok := strings.Cut(pair, "=")
		if !ok {
			must(fmt.Errorf("bad -canary pair %q", pair))
		}
		rep.Streams = append(rep.Streams, verifyCanary(*archive, *fdsn, *token, gw, sid, st.T0, st.T0.Add(time.Duration(st.Published)*time.Second), &rep))
	}
	sort.Slice(rep.Streams, func(i, j int) bool { return rep.Streams[i].SID < rep.Streams[j].SID })
	out, _ := json.MarshalIndent(rep, "", "  ")
	fmt.Println(string(out))
	if !rep.OK {
		return 1
	}
	return 0
}

// verifyCanary requires every 10-second canary window in [from, to) to be present and exact.
func verifyCanary(archive, fdsn, token, gw, sid string, from, to time.Time, rep *Report) StreamReport {
	sr := StreamReport{SID: sid}
	from = from.Truncate(10 * time.Second).Add(10 * time.Second)
	to = to.Truncate(10 * time.Second)
	recs, err := readStream(archive, fdsn, token, sid, from, to)
	must(err)
	have := map[int64][]int32{}
	for _, r := range recs {
		have[r.Start.Unix()] = r.Samples
	}
	for w := from; w.Before(to); w = w.Add(10 * time.Second) {
		sr.Expected++
		got, ok := have[w.Unix()]
		if !ok {
			sr.Missing++
			if sr.FirstGap == "" {
				sr.FirstGap = w.Format(time.RFC3339)
			}
			continue
		}
		sr.Found++
		if !equal(got, scream.SynthBlock(gateway.CanarySystem, gw, w.Unix(), 10)) {
			sr.Mismatched++
		}
		sr.Samples += int64(len(got))
	}
	if sr.Missing+sr.Mismatched > 0 {
		rep.OK = false
	}
	return sr
}

func equal(a, b []int32) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func must(err error) {
	if err != nil {
		slog.Error("screamsim", "err", err)
		os.Exit(1)
	}
}

// readStream returns the distinct records of a stream starting in [from, to), sorted, from the SDS files or through
// FDSN dataselect (miniSEED 3, so the records come back exactly as stored).
func readStream(archive, fdsn, token, sid string, from, to time.Time) ([]*mseed3.Record, error) {
	if fdsn == "" {
		return sds.ReadStream(archive, sid, from, to)
	}
	n, err := mseed3.ParseSID(sid)
	if err != nil {
		return nil, err
	}
	loc := n.Location
	if loc == "" {
		loc = "--"
	}
	q := url.Values{"net": {n.Network}, "sta": {n.Station}, "loc": {loc}, "cha": {n.Channel}, "format": {"miniseed3"},
		"start": {from.UTC().Format("2006-01-02T15:04:05.999999999")}, "end": {to.UTC().Format("2006-01-02T15:04:05.999999999")}}
	req, err := http.NewRequest(http.MethodGet, strings.TrimRight(fdsn, "/")+"/fdsnws/dataselect/1/query?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNoContent {
		return nil, nil
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("dataselect %s: %d %s", sid, resp.StatusCode, body)
	}
	var out []*mseed3.Record
	seen := map[string]bool{}
	for off := 0; off < len(body); {
		r, l, err := mseed3.Decode(body[off:])
		if err != nil {
			return nil, err
		}
		off += l
		k := fmt.Sprintf("%d|%d|%d", r.Start.UnixNano(), len(r.Samples), r.CRC)
		if r.SID != sid || seen[k] || r.Start.Before(from) || !r.Start.Before(to) {
			continue
		}
		seen[k] = true
		out = append(out, r)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Start.Before(out[j].Start) })
	return out, nil
}

// statusText is a simulated digitiser status block: GPS lock and state of health (battery, temperature and mass
// positions), varying slowly and differently per system, as QC reads them.
func statusText(sys string, k int64, at time.Time) string {
	seed := 0.0
	for _, c := range sys {
		seed += float64(c)
	}
	hour := float64(at.UTC().Hour()) + float64(at.UTC().Minute())/60
	battery := 12.6 + 0.15*math.Sin(2*math.Pi*(hour+seed)/24) - 0.0005*float64(k%3600)/36
	temp := 27 + 5*math.Sin(2*math.Pi*(hour-8+seed/10)/24)
	mz, mn, me := 4*math.Sin(seed), -6*math.Cos(seed), 3*math.Sin(seed/2)
	return fmt.Sprintf("screamsim status %s second %d: GPS locked\nBattery voltage: %.2fV\nTemperature: %.1f C\n"+
		"Mass pos Z: %.1f%% Mass pos N: %.1f%% Mass pos E: %.1f%%", sys, k, battery, temp, mz, mn, me)
}

// truth prints the events of the volcanic signal whose onset falls in a window.
func truth(args []string) {
	fs := flag.NewFlagSet("truth", flag.ExitOnError)
	from := fs.String("start", "", "window start, RFC 3339")
	to := fs.String("end", "", "window end, RFC 3339")
	statePath := fs.String("state", "", "the simulator's state, for the sources' positions when it ran with -inventory")
	must(fs.Parse(args))
	var geo *scream.Geometry
	if *statePath != "" {
		var st simState
		data, err := os.ReadFile(*statePath)
		must(err)
		must(json.Unmarshal(data, &st))
		geo = st.Geometry
		scream.SetVolcanicRepeaters(st.Repeaters)
	}
	t0, err1 := time.Parse(time.RFC3339, *from)
	t1, err2 := time.Parse(time.RFC3339, *to)
	if err1 != nil || err2 != nil {
		must(fmt.Errorf("-start and -end must be RFC 3339 times"))
	}
	names := []string{"VT", "MP", "LF", "ROCKFALL", "TREMOR"}
	for s := t0.Unix()/scream.VolcanicSlotSeconds - 1; s <= t1.Unix()/scream.VolcanicSlotSeconds; s++ {
		e, ok := scream.VolcanicSlot(s)
		on := time.Unix(0, int64(e.Onset*1e9)).UTC()
		if !ok || on.Before(t0) || !on.Before(t1) {
			continue
		}
		row := map[string]any{"onset": on.Format(time.RFC3339Nano), "kind": names[e.Kind], "duration_s": e.Duration, "size": e.Size}
		if e.Family > 0 {
			row["family"] = e.Family
		}
		if geo != nil {
			src := geo.Source(e)
			row["latitude"], row["longitude"], row["depth_km"] = src.Lat, src.Lon, -src.ElevM/1000
		}
		b, _ := json.Marshal(row)
		fmt.Println(string(b))
	}
}

// loadGeometry reads station positions from a platform inventory (the station code is the stream ID's first four
// characters in the simulator) and parses the summit.
func loadGeometry(path, summit string, vp, vpvs float64) (*scream.Geometry, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var inv struct {
		Networks []struct {
			Stations []struct {
				Code      string  `json:"code"`
				Latitude  float64 `json:"latitude"`
				Longitude float64 `json:"longitude"`
				Elevation float64 `json:"elevation_m"`
			} `json:"stations"`
		} `json:"networks"`
	}
	if err := json.Unmarshal(data, &inv); err != nil {
		return nil, fmt.Errorf("inventory %s: %w", path, err)
	}
	g := &scream.Geometry{Stations: map[string]scream.GeoPoint{}, VpKmS: vp, VpVs: vpvs}
	for _, n := range inv.Networks {
		for _, s := range n.Stations {
			g.Stations[s.Code] = scream.GeoPoint{Lat: s.Latitude, Lon: s.Longitude, ElevM: s.Elevation}
		}
	}
	var lat, lon, elev float64
	if _, err := fmt.Sscanf(summit, "%g,%g,%g", &lat, &lon, &elev); err != nil {
		return nil, fmt.Errorf("-summit must be lat,lon,elevation_m: %w", err)
	}
	if vp <= 0 || vpvs <= 1 {
		return nil, fmt.Errorf("-vp must be positive and -vpvs above 1")
	}
	g.Summit = scream.GeoPoint{Lat: lat, Lon: lon, ElevM: elev}
	return g, nil
}
