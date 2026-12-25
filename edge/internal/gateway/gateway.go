// Package gateway is the acquisition layer: it reads data servers on the office network (its sources) and delivers
// their streams as miniSEED 3 records with FDSN Source Identifiers. Sources are pluggable; a gateway may read
// several, of these kinds:
//
//   - Scream! (GCF blocks): a live connection receives every block (command 0xf9); gaps in its 16-bit
//     sequence numbers are recovered on a control connection (0xff).
//   - SeedLink 3.1 (miniSEED 2.4 records): one connection for the source's stations; each station resumes after
//     the last sequence number stored. Numbers wrap at 2^24.
//
// Data path and durability, the same for every kind:
//
//  1. Each block or record is decoded, mapped to a stream and converted to a miniSEED 3 record. The record is
//     fsynced to the durable buffer before anything else happens.
//  2. Sequence numbers advance only after the data they describe is durable. Packets the server no longer holds
//     are counted as unrecoverable gaps, never skipped silently.
//  3. The uplink sends buffered records to ingest and advances the buffer cursor only on a 200.
//
// State (sequence numbers, pending recoveries) is written after the data it describes. If the state file lags
// after a crash, the gateway asks again for data it already holds; the archive removes the duplicates. It can never
// skip a gap.
//
// Data from streams that are not in the mapping is kept in a separate buffer and listed by the discovery endpoint,
// so the mapping can be completed without losing data.
//
// Configuration: the local file names the gateway, its sources (each a data server, its kind and its address), its
// data directory and the platform's addresses. Everything else comes from the registry through the device service
// as the gateway's desired state (desired.go): each source's stream mapping (and a SeedLink source's stations), the
// canary and the link probes. A new desired state is applied live, without a restart, and the data kept for
// streams it maps is delivered then. The last desired state is kept in the data directory, so the gateway starts
// with it when the platform is away.
package gateway

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/buffer"
	"github.com/openkaldera/kaldera/edge/internal/linkprobe"
	"github.com/openkaldera/kaldera/edge/internal/scream"
	"github.com/openkaldera/kaldera/shared/durable"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Source is a data server the gateway reads, as its local file names it. Its stream mapping comes from the desired
// state's source of the same id.
type Source struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	Addr string `json:"addr"`
}

// Config is the gateway configuration: the local file, and the credentials from the environment.
type Config struct {
	GatewayID string   `json:"gateway_id"`
	Sources   []Source `json:"sources"`
	DataDir   string   `json:"data_dir"`
	IngestURL string   `json:"ingest_url"`
	Token     string   `json:"-"`
	// TLS, when set, is the device mTLS client configuration: the gateway authenticates with its
	// certificate, and Token may be empty. ingest_url and fleet_url then point at the mTLS listeners.
	TLS        *tls.Config `json:"-"`
	StatusAddr string      `json:"status_addr"`
	// FleetURL is the device service: the gateway pushes its status there every 10 s and reads its desired state.
	FleetURL    string        `json:"fleet_url"`
	DesiredPoll time.Duration `json:"-"`            // how often the desired state is read; default 10 s
	MaxBackfill int           `json:"max_backfill"` // most blocks to recover after one gap
	// NoInitialBackfill turns off collecting what Scream! already holds when the gateway starts with no state.
	NoInitialBackfill bool          `json:"no_initial_backfill"`
	BatchMax          int           `json:"batch_max"`       // records per upload
	ResendAttempts    int           `json:"resend_attempts"` // timeouts before a block counts as lost
	IdleTimeout       time.Duration `json:"-"`
	DrainTimeout      time.Duration `json:"-"`
	CanaryCatchup     time.Duration `json:"-"` // how far back the canary fills windows missed while down
	SeedLinkTimeout   time.Duration `json:"-"` // silence before a SeedLink connection counts as lost
	SNMPCommunity     string        `json:"-"` // from GATEWAY_SNMP_COMMUNITY
}

const (
	canaryWindow = 10 * time.Second // one canary record per window, 1 sample per second
	stateFile    = "state.json"
	maxBatchSize = 4 << 20
)

// CanarySystem is the synthetic system ID whose signal the canary carries.
const CanarySystem = "CANARY"

type state struct {
	CanaryDone time.Time                    `json:"canary_done"` // end of the last canary window written
	Scream     map[string]*screamState      `json:"scream,omitempty"`
	SeedLink   map[string]map[string]uint32 `json:"seedlink,omitempty"`
}

// skey names a stream of a source.
type skey struct{ src, stream string }

// StreamStats is the per-stream accounting for hop B/C.
type StreamStats struct {
	SID         string    `json:"sid"`
	Records     int64     `json:"records"`
	Samples     int64     `json:"samples"`
	LastEnd     time.Time `json:"last_end"`
	LastArrival time.Time `json:"last_arrival"`
	LatencySec  float64   `json:"latency_seconds"`
}

// Discovered is a stream seen on the wire but not in the mapping. Scream! names it by system and stream ID,
// SeedLink by its SEED codes.
type Discovered struct {
	Source     string    `json:"source"`
	SystemID   string    `json:"system_id,omitempty"`
	StreamID   string    `json:"stream_id,omitempty"`
	Network    string    `json:"network,omitempty"`
	Station    string    `json:"station,omitempty"`
	Location   string    `json:"location,omitempty"`
	Channel    string    `json:"channel,omitempty"`
	Kind       string    `json:"kind"`
	SampleRate float64   `json:"sample_rate"`
	Blocks     int64     `json:"blocks"`
	First      time.Time `json:"first"`
	Last       time.Time `json:"last"`
}

// Counters for the status endpoint.
type Counters struct {
	PacketsLive      int64 `json:"packets_live"`
	PacketsRecovered int64 `json:"packets_recovered"`
	DuplicateLive    int64 `json:"duplicate_live"`
	DecodeErrors     int64 `json:"decode_errors"`
	StatusBlocks     int64 `json:"status_blocks"`
	OtherBlocks      int64 `json:"other_blocks"`
	UnmappedBlocks   int64 `json:"unmapped_blocks"`
	RecordsBuffered  int64 `json:"records_buffered"`
	RecordsUploaded  int64 `json:"records_uploaded"`
	GapsDetected     int64 `json:"gaps_detected"`
	BlocksLost       int64 `json:"blocks_lost"` // the server no longer held them
	SequenceResets   int64 `json:"sequence_resets"`
	UploadFailures   int64 `json:"upload_failures"`
	Reconnects       int64 `json:"reconnects"`
	CanaryRecords    int64 `json:"canary_records"`
}

// Condition follows the platform's status convention: a false condition names its cause and layer.
type Condition struct {
	Type    string    `json:"type"`
	Status  bool      `json:"status"`
	Reason  string    `json:"reason,omitempty"`
	Cause   string    `json:"cause,omitempty"`
	Layer   string    `json:"layer,omitempty"`
	Message string    `json:"message,omitempty"`
	Since   time.Time `json:"since"`
}

// Gateway is one running gateway.
type Gateway struct {
	cfg      Config
	sources  []source
	byID     map[string]source
	wf       *buffer.Log
	unmapped *buffer.Log
	http     *http.Client

	mu sync.Mutex
	// What the desired state sets, replaced as a whole when a new one is applied. Probes check the links between
	// the office and the field; their results are part of the status the gateway pushes, so the health service
	// can blame a link rather than the stations behind it.
	desired    wire.GatewayDesiredState
	mapping    map[string]map[string]string // source id -> stream -> SID
	canarySID  string
	prober     *linkprobe.Prober
	stopProbes context.CancelFunc
	probeCtx   context.Context
	replayMu   sync.Mutex // one replay of the unmapped buffer at a time
	st         state
	counters   Counters
	streams    map[string]*StreamStats
	discovered map[skey]*Discovered
	statusText map[string]string
	conds      map[string]*Condition
	quar       map[string]*os.File
}

// Run starts the gateway and blocks until ctx is cancelled and the buffer has drained (or DrainTimeout passed).
func Run(ctx context.Context, cfg Config) error {
	g, err := open(cfg)
	if err != nil {
		return err
	}
	return run(ctx, g)
}

func run(ctx context.Context, g *Gateway) error {
	defer g.close()

	if g.cfg.StatusAddr != "" {
		srv := &http.Server{Addr: g.cfg.StatusAddr, Handler: g.handler(), ReadHeaderTimeout: 5 * time.Second}
		go func() {
			if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				slog.Error("status server", "err", err)
			}
		}()
		defer srv.Close()
	}

	g.mu.Lock()
	g.probeCtx = ctx
	g.mu.Unlock()
	defer g.stopProbing()
	if ds, ok := g.loadDesired(); ok {
		if err := g.apply(ds); err != nil {
			slog.Warn("gateway: the kept desired state is not applied", "err", err)
		}
	}

	loops := []func(context.Context) error{g.canaryLoop, g.stateLoop, g.reportLoop, g.desiredLoop}
	for _, s := range g.sources {
		loops = append(loops, s.run)
	}
	errc := make(chan error, len(loops))
	var acq sync.WaitGroup
	for _, loop := range loops {
		acq.Add(1)
		go func(f func(context.Context) error) {
			defer acq.Done()
			if err := f(ctx); err != nil && !errors.Is(err, context.Canceled) {
				errc <- err
			}
		}(loop)
	}
	upCtx, stopUp := context.WithCancel(context.Background())
	upDone := make(chan error, 1)
	go func() { upDone <- g.uplinkLoop(upCtx) }()

	var fatal error
	select {
	case <-ctx.Done():
	case fatal = <-errc:
		slog.Error("gateway: fatal", "err", fatal)
	}
	// Acquisition stops first, so the buffer stops growing. Then the uplink drains what it can.
	acq.Wait()
	if err := g.saveState(); err != nil && fatal == nil {
		fatal = err
	}
	if fatal == nil {
		g.drain()
	}
	stopUp()
	<-upDone
	return fatal
}

// newHTTPClient returns the client for ingest and the fleet service, presenting the device certificate when one
// is configured.
func newHTTPClient(tlsCfg *tls.Config) *http.Client {
	c := &http.Client{Timeout: 20 * time.Second}
	if tlsCfg != nil {
		tr := http.DefaultTransport.(*http.Transport).Clone()
		tr.TLSClientConfig = tlsCfg
		c.Transport = tr
	}
	return c
}

// authorize adds the bearer token when the gateway has one. With a device certificate it may have none.
func (g *Gateway) authorize(req *http.Request) {
	if g.cfg.Token != "" {
		req.Header.Set("Authorization", "Bearer "+g.cfg.Token)
	}
}

func open(cfg Config) (*Gateway, error) {
	if cfg.GatewayID == "" || cfg.DataDir == "" || cfg.IngestURL == "" {
		return nil, errors.New("gateway: gateway_id, data_dir and ingest_url are required")
	}
	if err := checkSources(cfg.Sources); err != nil {
		return nil, err
	}
	if cfg.MaxBackfill <= 0 {
		cfg.MaxBackfill = 20000
	}
	if cfg.MaxBackfill > 30000 {
		cfg.MaxBackfill = 30000 // keep well inside half the 16-bit sequence space
	}
	if cfg.BatchMax <= 0 {
		cfg.BatchMax = 500
	}
	if cfg.ResendAttempts <= 0 {
		cfg.ResendAttempts = 3
	}
	if cfg.IdleTimeout <= 0 {
		cfg.IdleTimeout = 60 * time.Second
	}
	if cfg.DrainTimeout <= 0 {
		cfg.DrainTimeout = 30 * time.Second
	}
	if cfg.CanaryCatchup <= 0 {
		cfg.CanaryCatchup = time.Hour
	}
	if cfg.DesiredPoll <= 0 {
		cfg.DesiredPoll = 10 * time.Second
	}
	g := &Gateway{
		cfg:        cfg,
		byID:       make(map[string]source),
		mapping:    make(map[string]map[string]string),
		http:       newHTTPClient(cfg.TLS),
		streams:    make(map[string]*StreamStats),
		discovered: make(map[skey]*Discovered),
		statusText: make(map[string]string),
		conds:      make(map[string]*Condition),
		quar:       make(map[string]*os.File),
	}
	var err error
	if g.wf, err = buffer.Open(filepath.Join(cfg.DataDir, "waveform"), 0); err != nil {
		return nil, err
	}
	if g.unmapped, err = buffer.Open(filepath.Join(cfg.DataDir, "unmapped"), 0); err != nil {
		g.wf.Close()
		return nil, err
	}
	if err := durable.ReadJSON(filepath.Join(cfg.DataDir, stateFile), &g.st); err != nil && !errors.Is(err, os.ErrNotExist) {
		g.close()
		return nil, fmt.Errorf("gateway: state: %w", err)
	}
	if g.st.Scream == nil {
		g.st.Scream = map[string]*screamState{}
	}
	if g.st.SeedLink == nil {
		g.st.SeedLink = map[string]map[string]uint32{}
	}
	for _, src := range cfg.Sources {
		s := g.newSource(src)
		g.sources = append(g.sources, s)
		g.byID[src.ID] = s
	}
	for _, s := range g.sources {
		g.setConnected(s, false, "Starting", "")
	}
	g.setCond("PlatformReachable", true, "", "", "", "")
	g.setCond("DesiredStateApplied", false, "Starting", "", "", "")
	addrs := make([]string, 0, len(cfg.Sources))
	for _, s := range cfg.Sources {
		addrs = append(addrs, s.Kind+":"+s.Addr)
	}
	slog.Info("gateway: started", "id", cfg.GatewayID, "sources", strings.Join(addrs, " "))
	return g, nil
}

func (g *Gateway) close() {
	g.wf.Close()
	g.unmapped.Close()
	g.mu.Lock()
	for _, f := range g.quar {
		f.Close()
	}
	g.mu.Unlock()
}

// quarantine keeps data the gateway could not decode, by format, for a later look.
func (g *Gateway) quarantine(format string, raw []byte) {
	g.mu.Lock()
	defer g.mu.Unlock()
	f := g.quar[format]
	if f == nil {
		var err error
		if f, err = os.OpenFile(filepath.Join(g.cfg.DataDir, "quarantine."+format), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644); err != nil {
			slog.Warn("gateway: quarantine file", "err", err)
			return
		}
		g.quar[format] = f
	}
	_, _ = f.Write(raw)
}

// --- data path ------------------------------------------------------------------------------

// lookup returns the SID a source's stream is mapped to.
func (g *Gateway) lookup(src, stream string) (string, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	sid, ok := g.mapping[src][stream]
	return sid, ok
}

// keep stores the raw data of an unmapped stream, so it is delivered once the stream is mapped.
func (g *Gateway) keep(src string, raw []byte) error {
	if _, err := g.unmapped.Append(unmappedEntry(src, raw)); err != nil {
		return fmt.Errorf("gateway: unmapped buffer: %w", err)
	}
	g.count(func(c *Counters) { c.UnmappedBlocks++ })
	return nil
}

func (g *Gateway) store(rec *mseed3.Record, samples int) error {
	data, err := mseed3.Encode(rec)
	if err != nil {
		g.count(func(c *Counters) { c.DecodeErrors++ })
		slog.Warn("gateway: cannot encode record", "sid", rec.SID, "err", err)
		return nil
	}
	if _, err := g.wf.Append(data); err != nil {
		return fmt.Errorf("gateway: buffer: %w", err)
	}
	now := time.Now().UTC()
	g.mu.Lock()
	defer g.mu.Unlock()
	g.counters.RecordsBuffered++
	s := g.streams[rec.SID]
	if s == nil {
		s = &StreamStats{SID: rec.SID}
		g.streams[rec.SID] = s
	}
	s.Records++
	s.Samples += int64(samples)
	if end := rec.End(); end.After(s.LastEnd) {
		s.LastEnd = end
		s.LastArrival = now
		s.LatencySec = now.Sub(end).Seconds()
	}
	return nil
}

func (g *Gateway) discover(src, stream string, d Discovered, at time.Time) {
	g.mu.Lock()
	defer g.mu.Unlock()
	k := skey{src, stream}
	cur := g.discovered[k]
	if cur == nil {
		d.Source, d.First = src, at
		cur = &d
		g.discovered[k] = cur
		slog.Info("gateway: unmapped stream", "source", src, "stream", stream, "kind", d.Kind, "rate", d.SampleRate)
	}
	cur.Blocks++
	cur.Last = at
}

// canaryLoop writes the canary stream: one record per 10-second window, one sample per second, values from
// the synthetic signal of (CANARY, gateway ID). Windows missed while the gateway was down are filled on start,
// so the canary is complete end to end and any loss downstream is visible exactly.
func (g *Gateway) canaryLoop(ctx context.Context) error {
	for {
		now := time.Now().UTC()
		g.mu.Lock()
		done, sid := g.st.CanaryDone, g.canarySID
		g.mu.Unlock()
		if sid == "" {
			if !sleep(ctx, time.Second) {
				return ctx.Err()
			}
			continue
		}
		if oldest := now.Add(-g.cfg.CanaryCatchup).Truncate(canaryWindow); done.Before(oldest) {
			done = oldest
		}
		for w := done; !w.Add(canaryWindow).After(now); w = w.Add(canaryWindow) {
			n := int(canaryWindow / time.Second)
			rec := &mseed3.Record{SID: sid, Start: w, SampleRate: 1,
				Samples: scream.SynthBlock(CanarySystem, g.cfg.GatewayID, w.Unix(), n)}
			if err := g.store(rec, n); err != nil {
				return err
			}
			g.mu.Lock()
			g.st.CanaryDone = w.Add(canaryWindow)
			g.counters.CanaryRecords++
			g.mu.Unlock()
		}
		next := now.Truncate(canaryWindow).Add(canaryWindow).Sub(now) + 50*time.Millisecond
		if !sleep(ctx, next) {
			return ctx.Err()
		}
	}
}

func (g *Gateway) stateLoop(ctx context.Context) error {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-t.C:
			if err := g.saveState(); err != nil {
				return err
			}
		}
	}
}

func (g *Gateway) saveState() error {
	g.mu.Lock()
	body, err := json.Marshal(g.st)
	g.mu.Unlock()
	if err != nil {
		return err
	}
	return durable.WriteJSON(filepath.Join(g.cfg.DataDir, stateFile), json.RawMessage(body))
}

// reportLoop pushes the gateway's status to the fleet service, so the platform sees acquisition without reaching
// into the office LAN. A failed push is logged and retried on the next tick; it never affects data delivery.
func (g *Gateway) reportLoop(ctx context.Context) error {
	if g.cfg.FleetURL == "" {
		return nil
	}
	url := strings.TrimRight(g.cfg.FleetURL, "/") + "/v1/gateways/" + g.cfg.GatewayID + "/status"
	t := time.NewTicker(10 * time.Second)
	defer t.Stop()
	failing := false
	for {
		body, _ := json.Marshal(g.status())
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
		if err == nil {
			g.authorize(req)
			req.Header.Set("Content-Type", "application/json")
			var resp *http.Response
			resp, err = g.http.Do(req)
			if err == nil {
				resp.Body.Close()
				if resp.StatusCode/100 != 2 {
					err = fmt.Errorf("fleet: status %d", resp.StatusCode)
				}
			}
		}
		if err != nil && ctx.Err() == nil && !failing {
			slog.Warn("gateway: status report to fleet failed; will retry", "err", err)
		}
		failing = err != nil
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-t.C:
		}
	}
}

// --- uplink -----------------------------------------------------------------------------------

func (g *Gateway) uplinkLoop(ctx context.Context) error {
	bo := newBackoff(500*time.Millisecond, 30*time.Second)
	for ctx.Err() == nil {
		recs, err := g.wf.ReadFrom(g.wf.Cursor(), g.cfg.BatchMax)
		if err != nil {
			return fmt.Errorf("gateway: read buffer: %w", err)
		}
		if len(recs) == 0 {
			if !sleep(ctx, 200*time.Millisecond) {
				return nil
			}
			continue
		}
		var body bytes.Buffer
		n := 0
		for _, r := range recs {
			if n > 0 && body.Len()+len(r.Payload) > maxBatchSize {
				break
			}
			body.Write(r.Payload)
			n++
		}
		if err := g.upload(ctx, body.Bytes()); err != nil {
			g.count(func(c *Counters) { c.UploadFailures++ })
			g.setCond("PlatformReachable", false, "UploadFailed", "ingest", "data-services", err.Error())
			if !sleep(ctx, bo.next()) {
				return nil
			}
			continue
		}
		if err := g.wf.Ack(recs[n-1].Next); err != nil {
			return fmt.Errorf("gateway: ack: %w", err)
		}
		bo.reset()
		g.setCond("PlatformReachable", true, "", "", "", "")
		g.count(func(c *Counters) { c.RecordsUploaded += int64(n) })
	}
	return nil
}

func (g *Gateway) upload(ctx context.Context, body []byte) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(g.cfg.IngestURL, "/")+"/v1/waveforms:upload", bytes.NewReader(body))
	if err != nil {
		return err
	}
	g.authorize(req)
	req.Header.Set("Content-Type", "application/vnd.fdsn.mseed")
	req.Header.Set("X-Gateway-Id", g.cfg.GatewayID)
	resp, err := g.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("ingest: status %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return nil
}

// drain waits until every buffered record is uploaded or DrainTimeout passes.
func (g *Gateway) drain() {
	deadline := time.Now().Add(g.cfg.DrainTimeout)
	for time.Now().Before(deadline) {
		p, err := g.wf.Pending()
		if err != nil || p == 0 {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	p, _ := g.wf.Pending()
	slog.Warn("gateway: drain timeout, records stay buffered for the next start", "pending_bytes", p)
}

// --- status -----------------------------------------------------------------------------------

// Status is the body of GET /v1/status.
type Status struct {
	GatewayID      string             `json:"gateway_id"`
	DesiredVersion string             `json:"desired_version,omitempty"` // the desired state applied
	Sources        []SourceStatus     `json:"sources"`
	Conditions     []Condition        `json:"conditions"`
	Counters       Counters           `json:"counters"`
	BufferPending  int64              `json:"buffer_pending_bytes"`
	Streams        []StreamStats      `json:"streams"`
	Unmapped       []Discovered       `json:"unmapped"`
	StatusText     map[string]string  `json:"status_text"`
	Links          []linkprobe.Status `json:"links,omitempty"`
}

func (g *Gateway) status() Status {
	pend, _ := g.wf.Pending()
	g.mu.Lock()
	defer g.mu.Unlock()
	s := Status{
		GatewayID:      g.cfg.GatewayID,
		DesiredVersion: g.desired.Version,
		Sources:        []SourceStatus{},
		Conditions:     []Condition{},
		Streams:        []StreamStats{},
		Unmapped:       []Discovered{},
		Counters:       g.counters,
		BufferPending:  pend,
		StatusText:     make(map[string]string, len(g.statusText)),
	}
	for _, src := range g.sources {
		c, h := src.conf(), src.health()
		ss := SourceStatus{ID: c.ID, Kind: c.Kind, Addr: c.Addr, Mapped: len(g.mapping[c.ID]), Connected: h.connected, Since: h.since,
			Message: h.message, LagSec: h.lagSec, Packets: h.packets, Gaps: h.gaps, Lost: h.lost}
		if !h.lastPacket.IsZero() {
			t := h.lastPacket
			ss.LastPacket = &t
		}
		src.fill(&ss)
		s.Sources = append(s.Sources, ss)
	}
	for _, c := range g.conds {
		s.Conditions = append(s.Conditions, *c)
	}
	sort.Slice(s.Conditions, func(i, j int) bool { return s.Conditions[i].Type < s.Conditions[j].Type })
	for _, st := range g.streams {
		s.Streams = append(s.Streams, *st)
	}
	sort.Slice(s.Streams, func(i, j int) bool { return s.Streams[i].SID < s.Streams[j].SID })
	keys := make([]skey, 0, len(g.discovered))
	for k := range g.discovered {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].src != keys[j].src {
			return keys[i].src < keys[j].src
		}
		return keys[i].stream < keys[j].stream
	})
	for _, k := range keys {
		s.Unmapped = append(s.Unmapped, *g.discovered[k])
	}
	for k, v := range g.statusText {
		s.StatusText[k] = v
	}
	if g.prober != nil {
		s.Links = g.prober.Statuses()
	}
	return s
}

// Discovery is the body of GET /v1/discovery: each source's unmapped streams as its mapping, ready to fill in with
// SIDs and put to the registry.
type Discovery struct {
	Sources []wire.GatewaySource `json:"sources"`
}

func (g *Gateway) discovery() Discovery {
	st := g.status()
	out := Discovery{Sources: []wire.GatewaySource{}}
	for _, src := range g.sources {
		c := src.conf()
		ws := wire.GatewaySource{ID: c.ID, Kind: c.Kind, Streams: []wire.GatewayStream{}}
		for _, d := range st.Unmapped {
			if d.Source == c.ID {
				ws.Streams = append(ws.Streams, wire.GatewayStream{SystemID: d.SystemID, StreamID: d.StreamID,
					Network: d.Network, Station: d.Station, Location: d.Location, Channel: d.Channel})
			}
		}
		out.Sources = append(out.Sources, ws)
	}
	return out
}

func (g *Gateway) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok\n")) })
	mux.HandleFunc("GET /v1/status", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(g.status())
	})
	mux.HandleFunc("GET /v1/discovery", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		enc.Encode(g.discovery())
	})
	return mux
}

func (g *Gateway) setCond(typ string, ok bool, reason, cause, layer, msg string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	c := g.conds[typ]
	if c == nil || c.Status != ok {
		c = &Condition{Type: typ, Since: time.Now().UTC()}
		g.conds[typ] = c
		if !ok && reason != "Starting" {
			slog.Warn("gateway: condition false", "type", typ, "reason", reason, "layer", layer, "msg", msg)
		}
	}
	c.Status, c.Reason, c.Cause, c.Layer, c.Message = ok, reason, cause, layer, msg
}

func (g *Gateway) count(f func(*Counters)) {
	g.mu.Lock()
	f(&g.counters)
	g.mu.Unlock()
}

// --- helpers ----------------------------------------------------------------------------------

type backoff struct{ base, max, cur time.Duration }

func newBackoff(base, max time.Duration) *backoff { return &backoff{base: base, max: max, cur: base} }

func (b *backoff) next() time.Duration {
	d := b.cur
	b.cur *= 2
	if b.cur > b.max {
		b.cur = b.max
	}
	return d
}

func (b *backoff) reset() { b.cur = b.base }

func sleep(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}
