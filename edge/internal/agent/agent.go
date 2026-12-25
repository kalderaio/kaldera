// Package agent runs one station: it reads its drivers and takes readings and files from programs on the station,
// keeps them in the durable buffer, uploads acknowledged batches, and sends heartbeats.
//
// Durability rules:
//   - A group of readings is fsynced to the buffer before it is acknowledged. Sequence numbers are recovered from the
//     buffer and from sequences.json, taking the larger, so a restart never reuses one.
//   - The buffer cursor advances only after the cloud accepts a batch. A crash between upload and
//     ack resends that batch, and the cloud removes the duplicates by (station, channel, seq).
//   - On a graceful stop the sampler stops first, then the uplink drains everything it can within
//     DrainTimeout, then the agent writes a sampler report. That report is the ground truth for tests.
package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/driver"
	"github.com/openkaldera/kaldera/edge/internal/bandwidth"
	"github.com/openkaldera/kaldera/edge/internal/buffer"
	_ "github.com/openkaldera/kaldera/edge/internal/drivers/modbus"
	_ "github.com/openkaldera/kaldera/edge/internal/drivers/sdi12"
	"github.com/openkaldera/kaldera/edge/internal/drivers/sim"
	"github.com/openkaldera/kaldera/edge/internal/logship"
	"github.com/openkaldera/kaldera/edge/internal/programs"
	"github.com/openkaldera/kaldera/edge/internal/recorder"
	"github.com/openkaldera/kaldera/edge/internal/remoteaccess"
	"github.com/openkaldera/kaldera/edge/internal/segments"
	"github.com/openkaldera/kaldera/edge/internal/update"
	"github.com/openkaldera/kaldera/edge/internal/uplink"
	"github.com/openkaldera/kaldera/shared/durable"
)

// Config is the station configuration. Desired state from the cloud overrides the sampling settings.
type Config struct {
	StationID    string
	Token        string
	IngestURL    string
	DeviceURL    string
	DataDir      string
	Tick         time.Duration // used when the cloud has no desired state and no cache exists
	BatchMax     int
	DrainTimeout time.Duration
	// Drivers are registered driver names; nil runs the simulator, an empty list runs none (only local programs
	// and file collectors feed the station). DriverConfig is keyed by driver name.
	Drivers      []string
	DriverConfig driver.Config
	// Socket is where programs on the station reach the agent (the edge SDK); empty serves no local API.
	Socket        string
	SpoolMaxBytes int64
	// Segments: directories uploaded as segment streams (GNSS RINEX, camera stills and clips).
	Segments []segments.Collector
	// Recordings are the cameras' rolling buffers; the desired state's clip requests are uploaded from them.
	Recordings []recorder.Config
	FFmpeg     string
	// VideoRate caps video uploads in bytes per second (0: no cap); they also pause while observations wait here or
	// at any gateway status URL in YieldTo.
	VideoRate float64
	YieldTo   []string
	Version   string
	Flavor    string
	// Update installs the agent build the desired state names; nil never updates. Poll is how often the desired
	// state is read again (default 5 minutes).
	Update *update.Updater
	Poll   time.Duration
	// Programs runs the programs the desired state names; nil runs none. Run stops them when it returns, so a
	// re-executed build starts them again from their saved state.
	Programs *programs.Supervisor
	// Logs sends the station's log lines; nil sends none. Run feeds it the desired state's full-logs request and
	// uploads through it until it returns; the caller closes it.
	Logs *logship.Shipper
	// RemoteAccess opens the remote access sessions the desired state asks for; nil reports none. Run closes it.
	RemoteAccess *remoteaccess.Manager

	// FaultCrashBeforeAck, when > 0, returns ErrInjectedCrash after that many uploads were accepted
	// and before the matching ack is recorded. The next start resends that batch. Test use only.
	FaultCrashBeforeAck int
}

// ErrInjectedCrash is returned by FaultCrashBeforeAck.
var ErrInjectedCrash = errors.New("agent: injected crash before ack")

// SamplerReport is written on a graceful stop. It is the number of samples the sampler generated.
type SamplerReport struct {
	StationID string            `json:"station_id"`
	Generated map[string]uint64 `json:"generated"`
	WrittenAt time.Time         `json:"written_at"`
}

// ReportFile is the report's name inside DataDir.
const ReportFile = "sampler-report.json"

// Run blocks until ctx is cancelled and the buffer is drained or the drain deadline passes.
// It returns an error on a fatal condition; the supervisor should restart the process.
func Run(ctx context.Context, cfg Config) error {
	if cfg.BatchMax <= 0 {
		cfg.BatchMax = 500
	}
	if cfg.DrainTimeout <= 0 {
		cfg.DrainTimeout = 30 * time.Second
	}
	if cfg.Poll <= 0 {
		cfg.Poll = 5 * time.Minute
	}
	client := uplink.New(cfg.IngestURL, cfg.DeviceURL, cfg.StationID, cfg.Token)
	if p := cfg.Programs; p != nil {
		p.Start()
		defer p.Close()
	}

	if cfg.Logs != nil {
		logCtx, stopLogs := context.WithCancel(context.Background())
		shipped := make(chan struct{})
		go func() {
			defer close(shipped)
			cfg.Logs.Run(logCtx)
		}()
		defer func() {
			stopLogs()
			<-shipped
		}()
	}

	// After the log shipper's defer, so the session's last lines are still sent.
	if ra := cfg.RemoteAccess; ra != nil {
		defer ra.Close()
	}

	ds, known := loadDesiredState(ctx, client, cfg)
	setRemoteAccess(cfg.RemoteAccess, ds.RemoteAccess)
	if cfg.Programs != nil && known {
		cfg.Programs.Reconcile(ds.Programs)
	}
	setLogRequest(cfg.Logs, ds.Logs)
	names := cfg.Drivers
	if names == nil {
		names = []string{"sim"}
	}
	channels := append([]wire.Channel(nil), ds.Channels...)
	if len(channels) == 0 && slices.Contains(names, "sim") {
		for _, c := range sim.DefaultChannels() {
			channels = append(channels, wire.Channel{ID: c.ID, Unit: c.Unit})
		}
	}
	tick := cfg.Tick
	if ds.SampleIntervalMS > 0 {
		tick = time.Duration(ds.SampleIntervalMS) * time.Millisecond
	}
	if tick <= 0 {
		tick = time.Second
	}

	log, err := buffer.Open(filepath.Join(cfg.DataDir, "buffer"), 0)
	if err != nil {
		return fmt.Errorf("open buffer: %w", err)
	}
	defer log.Close()

	last, err := loadSequences(cfg.DataDir, log)
	if err != nil {
		return fmt.Errorf("recover sequences: %w", err)
	}
	allowed := map[string]bool{}
	units := map[string]string{}
	for _, c := range channels {
		allowed[c.ID] = true
		units[c.ID] = c.Unit
	}
	drivers, err := openDrivers(ctx, names, driver.Env{StationID: cfg.StationID, Channels: channels, LastSeq: last, Config: cfg.DriverConfig})
	if err != nil {
		return err
	}
	defer func() {
		for _, d := range drivers {
			d.Close()
		}
	}()
	seq := &sequencer{last: last, allowed: allowed}
	w := &writer{seq: seq, log: log, path: filepath.Join(cfg.DataDir, sequencesFile)}
	board := newHealthBoard(drivers)
	if cfg.Programs != nil {
		board.programs = cfg.Programs.Components
	}
	if cfg.RemoteAccess != nil {
		board.remote = cfg.RemoteAccess.Health
	}

	// A sampler failure cancels runCtx with a cause. The uplink then drains and Run reports the cause.
	runCtx, stop := context.WithCancelCause(ctx)
	defer stop(nil)

	samplerStopped := make(chan struct{})
	go func() {
		defer close(samplerStopped)
		if err := sample(runCtx, drivers, w, tick); err != nil {
			stop(fmt.Errorf("sampler: %w", err))
		}
	}()
	link := &linkState{}
	desired := &desiredVersion{wake: make(chan struct{}, 1)}
	desired.known.Store(ds.Version)
	hb := hbSource{version: cfg.Version, flavor: cfg.Flavor, platform: update.Platform(), board: board, link: link, desired: desired}
	if cfg.Programs != nil {
		hb.programs = cfg.Programs.Status
	}
	if cfg.RemoteAccess != nil {
		hb.remote = cfg.RemoteAccess.Status
	}
	throttle := &bandwidth.Throttle{Rate: cfg.VideoRate, Busy: (&bandwidth.Yield{Local: log.Pending, URLs: cfg.YieldTo}).Busy}
	var clips *recorder.Manager
	if len(cfg.Recordings) > 0 {
		clips, err = recorder.New(cfg.Recordings, recorder.Options{
			FFmpeg:    cfg.FFmpeg,
			StateFile: filepath.Join(cfg.DataDir, "clips.json"),
			Upload:    throttled(client, throttle),
		})
		if err != nil {
			return fmt.Errorf("recordings: %w", err)
		}
		if known {
			clips.Set(ds.Clips)
		}
		hb.recordings = func() []wire.RecordingIndex { return clips.Index(time.Now()) }
		hb.clips = clips.Status
		go clips.Run(runCtx)
	}
	if cfg.Update != nil || cfg.Programs != nil || cfg.Logs != nil || cfg.RemoteAccess != nil || clips != nil {
		go pollDesired(runCtx, client, cfg, desired, clips)
	}
	if u := cfg.Update; u != nil {
		hb.update = u.Status
		u.Offer(runCtx, ds.Agent)
		go func() {
			select {
			case <-u.Installed():
				stop(update.ErrRestart)
			case <-runCtx.Done():
			}
		}()
		if u.InTrial() {
			go u.Confirm(runCtx, link.healthy)
		}
	}
	go heartbeat(runCtx, client, log, hb)
	if cfg.Socket != "" {
		spool := &segments.Spool{Dir: filepath.Join(cfg.DataDir, "spool"), MaxBytes: cfg.SpoolMaxBytes}
		wake := make(chan struct{}, 1)
		srv := &local{station: cfg.StationID, version: cfg.Version, channels: channels, units: units, w: w, spool: spool,
			health: board, wake: func() {
				select {
				case wake <- struct{}{}:
				default:
				}
			}}
		go func() {
			if err := srv.serve(runCtx, cfg.Socket); err != nil {
				stop(fmt.Errorf("local API: %w", err))
			}
		}()
		go drainSpool(runCtx, spool, client, wake)
	}
	for i := range cfg.Segments {
		col := cfg.Segments[i]
		col.StateFile = filepath.Join(cfg.DataDir, fmt.Sprintf("segments-%d.json", i))
		if col.Snapshot != nil {
			col.UseSnapshotDefaults()
			go col.Snapshot.Run(runCtx, col.Dir)
		}
		up := client.UploadSegment
		if isVideo(&col) {
			up = throttled(client, throttle)
		}
		go collectSegments(runCtx, &col, up)
	}

	slog.Info("agent running", "station", cfg.StationID, "channels", len(channels), "tick", tick,
		"end", log.End(), "cursor", log.Cursor())
	uplinkErr := uplinkLoop(runCtx, samplerStopped, client, log, cfg, link)

	// Stop the sampler before anything else: the report and the drain decision depend on it.
	stop(nil)
	<-samplerStopped
	if cause := context.Cause(runCtx); cause != nil && !errors.Is(cause, context.Canceled) {
		return cause
	}
	if uplinkErr != nil {
		return uplinkErr
	}
	return writeReport(cfg, seq.snapshot())
}

// sequencer numbers each channel's observations, continuing from the buffer, and drops channels the station's desired
// state does not list (ingest would refuse them). Drivers that number their own observations (the simulator) keep
// their numbers, which follow the same rule.
type sequencer struct {
	mu      sync.Mutex
	last    map[string]uint64
	allowed map[string]bool
	dropped map[string]bool
}

func (s *sequencer) number(frames []driver.Frame) []driver.Frame {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := frames[:0]
	for _, f := range frames {
		ch := f.Observation.ChannelID
		if len(s.allowed) > 0 && !s.allowed[ch] {
			if s.dropped == nil {
				s.dropped = map[string]bool{}
			}
			if !s.dropped[ch] {
				s.dropped[ch] = true
				slog.Warn("driver reports a channel the station is not registered for; dropping it", "channel", ch)
			}
			continue
		}
		if f.Observation.Seq == 0 {
			f.Observation.Seq = s.last[ch] + 1
		}
		if f.Observation.Seq <= s.last[ch] {
			continue // never reuse a sequence number
		}
		s.last[ch] = f.Observation.Seq
		out = append(out, f)
	}
	return out
}

func (s *sequencer) snapshot() map[string]uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]uint64, len(s.last))
	for k, v := range s.last {
		out[k] = v
	}
	return out
}

// recoverSequences returns the last sequence per channel found in the buffer's active segment.
// Each sample group is written whole into one segment, so the active segment always holds the
// latest value for every channel.
func recoverSequences(log *buffer.Log) (map[string]uint64, error) {
	last := map[string]uint64{}
	from := log.ActiveStart()
	for {
		recs, err := log.ReadFrom(from, 1000)
		if err != nil {
			return nil, err
		}
		if len(recs) == 0 {
			return last, nil
		}
		for _, r := range recs {
			var o wire.Observation
			if err := json.Unmarshal(r.Payload, &o); err != nil {
				return nil, fmt.Errorf("decode buffered observation: %w", err)
			}
			if o.Seq > last[o.ChannelID] {
				last[o.ChannelID] = o.Seq
			}
		}
		from = recs[len(recs)-1].Next
	}
}

// sample reads every driver once per tick and writes what they return as one group. A failed write stops the
// sampler without advancing the durable state, so a restart continues from the same sequence numbers.
func sample(ctx context.Context, drivers []driver.Driver, w *writer, tick time.Duration) error {
	if len(drivers) == 0 {
		<-ctx.Done()
		return nil
	}
	t := time.NewTicker(tick)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-t.C:
		}
		var frames []driver.Frame
		for _, d := range drivers {
			f, err := d.Read(ctx)
			if err != nil {
				return fmt.Errorf("%s: %w", d.Name(), err)
			}
			frames = append(frames, f...)
		}
		if _, err := w.write(frames); err != nil {
			return fmt.Errorf("append: %w", err)
		}
	}
}

// uplinkLoop sends batches in order and acknowledges each one after the cloud accepts it.
// Once ctx is cancelled and the sampler has stopped, it keeps sending until the buffer is empty
// or DrainTimeout passes.
func uplinkLoop(ctx context.Context, samplerStopped <-chan struct{}, client *uplink.Client, log *buffer.Log, cfg Config, link *linkState) error {
	var drainDeadline time.Time
	backoff := newBackoff(500*time.Millisecond, 30*time.Second)
	accepted := 0

	for {
		if ctx.Err() != nil && drainDeadline.IsZero() {
			drain := cfg.DrainTimeout
			if errors.Is(context.Cause(ctx), update.ErrRestart) {
				drain = min(drain, 5*time.Second) // the buffer is durable; the new build sends the rest
			}
			drainDeadline = time.Now().Add(drain)
		}
		if !drainDeadline.IsZero() && time.Now().After(drainDeadline) {
			slog.Warn("drain deadline reached; records remain buffered", "cursor", log.Cursor(), "end", log.End())
			return nil
		}

		recs, err := log.ReadFrom(log.Cursor(), cfg.BatchMax)
		if err != nil {
			return fmt.Errorf("read buffer: %w", err)
		}
		if len(recs) == 0 {
			// Only leave once the sampler has stopped. Otherwise it may still append records.
			if ctx.Err() != nil && samplerIdle(samplerStopped) {
				return nil
			}
			select {
			case <-time.After(200 * time.Millisecond):
			case <-samplerStopped:
			}
			continue
		}

		batch, err := toBatch(client.StationID, log.Cursor(), recs)
		if err != nil {
			return err
		}
		// A fresh context lets an in-flight upload finish while the agent is shutting down.
		sendCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		res, err := client.SendBatch(sendCtx, batch)
		cancel()
		link.uplinkFailing.Store(err != nil)
		if err != nil {
			wait := backoff.next()
			slog.Warn("upload failed; will retry", "err", err, "retry_in", wait, "pending_records", len(recs))
			time.Sleep(wait)
			continue
		}
		backoff.reset()

		accepted++
		if cfg.FaultCrashBeforeAck > 0 && accepted == cfg.FaultCrashBeforeAck {
			return ErrInjectedCrash
		}
		if err := log.Ack(recs[len(recs)-1].Next); err != nil {
			return fmt.Errorf("ack: %w", err)
		}
		slog.Debug("batch acknowledged", "accepted", res.Accepted, "rejected", res.Rejected, "cursor", log.Cursor())
	}
}

func samplerIdle(stopped <-chan struct{}) bool {
	select {
	case <-stopped:
		return true
	default:
		return false
	}
}

func toBatch(stationID string, from buffer.Pos, recs []buffer.Record) (wire.Batch, error) {
	items := make([]wire.Observation, 0, len(recs))
	for _, r := range recs {
		var o wire.Observation
		if err := json.Unmarshal(r.Payload, &o); err != nil {
			return wire.Batch{}, fmt.Errorf("decode buffered observation: %w", err)
		}
		items = append(items, o)
	}
	return wire.Batch{
		StationID: stationID,
		BatchID:   fmt.Sprintf("%s:%d:%d", stationID, from.Seg, from.Off),
		Items:     items,
	}, nil
}

func writeReport(cfg Config, generated map[string]uint64) error {
	return durable.WriteJSON(filepath.Join(cfg.DataDir, ReportFile), SamplerReport{
		StationID: cfg.StationID,
		Generated: generated,
		WrittenAt: time.Now().UTC(),
	})
}

// linkState is what the trial of a new build needs to see before confirming it.
type linkState struct {
	heartbeatOK   atomic.Bool
	uplinkFailing atomic.Bool
}

func (l *linkState) healthy() bool { return l.heartbeatOK.Load() && !l.uplinkFailing.Load() }

type hbSource struct {
	version, flavor, platform string
	board                     *healthBoard
	link                      *linkState
	update                    func() *wire.UpdateStatus
	programs                  func() []wire.ProgramStatus
	remote                    func() *wire.RemoteAccessStatus
	recordings                func() []wire.RecordingIndex
	clips                     func() []wire.ClipStatus
	desired                   *desiredVersion
}

// desiredVersion is the desired state's version the agent last read. A heartbeat answer naming another one wakes
// the poll at once.
type desiredVersion struct {
	known atomic.Int64
	wake  chan struct{}
}

func (d *desiredVersion) seen(v int64) {
	if v == 0 || v == d.known.Load() {
		return
	}
	select {
	case d.wake <- struct{}{}:
	default:
	}
}

var heartbeatEvery = 10 * time.Second

// heartbeat sends one at start, so a new build shows up at once, and then every 10 seconds.
func heartbeat(ctx context.Context, client *uplink.Client, log *buffer.Log, src hbSource) {
	t := time.NewTicker(heartbeatEvery)
	defer t.Stop()
	for {
		pending, err := log.Pending()
		if err != nil {
			slog.Warn("heartbeat: pending", "err", err)
		} else {
			hbCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			hb := wire.Heartbeat{
				StationID:    client.StationID,
				SentAt:       time.Now().UTC(),
				PendingBytes: pending,
				AgentVersion: src.version,
				Components:   src.board.components(hbCtx),
				Platform:     src.platform,
				Flavor:       src.flavor,
			}
			if src.update != nil {
				hb.Update = src.update()
			}
			if src.programs != nil {
				hb.Programs = src.programs()
			}
			if src.remote != nil {
				hb.RemoteAccess = src.remote()
			}
			if src.recordings != nil {
				hb.Recordings = src.recordings()
				hb.Clips = src.clips()
			}
			res, err := client.Heartbeat(hbCtx, hb)
			cancel()
			if err != nil {
				slog.Warn("heartbeat failed", "err", err)
			} else {
				src.link.heartbeatOK.Store(true)
				src.desired.seen(res.DesiredVersion)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// pollDesired reads the desired state again every cfg.Poll, or when a heartbeat answer names a new version, for a
// new agent build, the programs to run, the full-logs request, the remote access session and the clip requests.
// Sampling settings take effect on the next start.
func pollDesired(ctx context.Context, client *uplink.Client, cfg Config, desired *desiredVersion, clips *recorder.Manager) {
	t := time.NewTicker(cfg.Poll)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-desired.wake:
		}
		fetchCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		ds, err := client.DesiredState(fetchCtx)
		cancel()
		if err != nil {
			slog.Debug("desired state poll failed", "err", err)
			continue
		}
		desired.known.Store(ds.Version)
		if werr := durable.WriteJSON(filepath.Join(cfg.DataDir, "desired.json"), ds); werr != nil {
			slog.Warn("cache desired state", "err", werr)
		}
		setLogRequest(cfg.Logs, ds.Logs)
		setRemoteAccess(cfg.RemoteAccess, ds.RemoteAccess)
		if cfg.Update != nil {
			cfg.Update.Offer(ctx, ds.Agent)
		}
		if cfg.Programs != nil {
			cfg.Programs.Reconcile(ds.Programs)
		}
		if clips != nil {
			clips.Set(ds.Clips)
		}
	}
}

func setLogRequest(s *logship.Shipper, r *wire.LogRequest) {
	if s == nil {
		return
	}
	_, wasUntil, was := s.Full()
	if was && (r == nil || !time.Now().Before(r.Until)) {
		slog.Info("full logs stopped") // while they are still sent
	}
	s.SetRequest(r)
	if level, until, now := s.Full(); now && (!was || !until.Equal(wasUntil)) {
		slog.Info("full logs requested", "level", level, "until", until)
	}
}

func setRemoteAccess(m *remoteaccess.Manager, r *wire.RemoteAccessRequest) {
	if m != nil {
		m.Set(r)
	}
}

// loadDesiredState reports known=false when it falls back to defaults: nothing then says which programs to stop.
func loadDesiredState(ctx context.Context, client *uplink.Client, cfg Config) (ds wire.DesiredState, known bool) {
	cachePath := filepath.Join(cfg.DataDir, "desired.json")

	fetchCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	ds, err := client.DesiredState(fetchCtx)
	if err == nil {
		if werr := durable.WriteJSON(cachePath, ds); werr != nil {
			slog.Warn("cache desired state", "err", werr)
		}
		return ds, true
	}
	slog.Warn("desired state unavailable; using cache or defaults", "err", err)

	var cached wire.DesiredState
	if rerr := durable.ReadJSON(cachePath, &cached); rerr == nil {
		return cached, true
	}
	return wire.DesiredState{StationID: cfg.StationID, SampleIntervalMS: int(cfg.Tick / time.Millisecond)}, false
}

// backoff is exponential with jitter, capped at max.
type backoff struct {
	base, max, cur time.Duration
}

func newBackoff(base, max time.Duration) *backoff {
	return &backoff{base: base, max: max, cur: base}
}

func (b *backoff) next() time.Duration {
	d := b.cur
	if b.cur < b.max {
		b.cur *= 2
		if b.cur > b.max {
			b.cur = b.max
		}
	}
	jitter := time.Duration(rand.Int63n(int64(d)/4 + 1))
	return d + jitter
}

func (b *backoff) reset() { b.cur = b.base }

// collectSegments: files stay where the receiver wrote them, so nothing is lost while the link is down.
func collectSegments(ctx context.Context, col *segments.Collector, up segments.Uploader) {
	t := time.NewTicker(col.Interval())
	defer t.Stop()
	for {
		n, err := col.Scan(ctx, up, time.Now())
		if err != nil && ctx.Err() == nil {
			slog.Warn("segments: upload failed; retrying next pass", "sid", col.SID, "err", err)
		} else if n > 0 {
			slog.Info("segments uploaded", "sid", col.SID, "files", n)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// openDrivers builds each named driver from the registry. One that cannot open yet (an instrument not answering)
// still runs: its Read reconnects and its health says why.
func openDrivers(ctx context.Context, names []string, env driver.Env) ([]driver.Driver, error) {
	var out []driver.Driver
	for _, name := range names {
		f, ok := driver.Lookup(name)
		if !ok {
			return nil, fmt.Errorf("unknown driver %q (registered: %s)", name, strings.Join(driver.Names(), ", "))
		}
		d, err := f(env)
		if err != nil {
			return nil, fmt.Errorf("driver %s: %w", name, err)
		}
		if err := d.Open(ctx, env.Config); err != nil {
			slog.Warn("driver did not open; it retries on every read", "driver", name, "err", err)
		}
		out = append(out, d)
	}
	return out, nil
}

// drainSpool uploads files handed over through the local API, on every new file and at least once a minute.
func drainSpool(ctx context.Context, spool *segments.Spool, client *uplink.Client, wake <-chan struct{}) {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	permanent := func(err error) bool {
		var se *uplink.StatusError
		return errors.As(err, &se) && se.Permanent()
	}
	for {
		n, err := spool.Drain(ctx, client.UploadSegment, permanent)
		if err != nil && ctx.Err() == nil {
			slog.Warn("spool: upload failed; retrying", "err", err)
		} else if n > 0 {
			slog.Info("spool: files uploaded", "files", n)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-wake:
		}
	}
}

// throttled sends video at the capped rate, pausing while observations wait, with a timeout that grows with size.
func throttled(client *uplink.Client, t *bandwidth.Throttle) segments.Uploader {
	return func(ctx context.Context, sid string, start, end time.Time, sha, contentType string, body io.Reader, size int64) error {
		return client.UploadSegmentWithin(ctx, t.Timeout(size), sid, start, end, sha, contentType, t.Reader(ctx, body), size)
	}
}

func isVideo(c *segments.Collector) bool {
	if strings.HasPrefix(c.ContentType, "video/") {
		return true
	}
	for _, p := range c.Patterns {
		switch strings.ToLower(filepath.Ext(p)) {
		case ".mp4", ".mov", ".mkv", ".ts":
			return true
		}
	}
	return false
}
