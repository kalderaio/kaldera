// Package federate pulls realtime waveforms from another region's SeedLink 4 server and delivers them to this
// region's ingest. The national region runs one puller per observatory region.
//
// Delivery: records go to ingest as producer federation-<region>, through the same validation, Kafka and archive
// path as gateway uploads. The last sequence number per station is saved only after ingest accepted the batch, so a
// reconnect or a restart resumes from it, and any record delivered twice is stored once by the archive.
//
// Resume: on each connection, every station already seen gets its own STATION with DATA <last+1>; then the
// configured patterns follow with DATA (ALL or next), which in SeedLink 4 only take stations no earlier STATION
// matched. New stations are therefore picked up without a restart.
package federate

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/shared/durable"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Config describes one source region.
type Config struct {
	Region      string      // e.g. id-obs1
	Addr        string      // host:port of the region's SeedLink (18500 with TLS)
	TLS         *tls.Config // nil for plaintext (development only)
	Stations    []string    // NET_STA patterns, e.g. XX_*
	Selects     []string    // LOC_B_S_SS patterns; empty means every stream
	FromAll     bool        // first connection: start at the oldest packet the source holds, not the next new one
	IngestURL   string
	Token       string // for ingest: of service:<Producer>, a writer of the federated streams
	SourceToken string // for the source SeedLink: sent with AUTH JWT, of a principal that reads the federated streams
	Producer    string // default federation-<Region>
	StateFile   string
	BatchMax    int
	Flush       time.Duration
}

type state struct {
	Last map[string]uint64 `json:"last_seq"` // per NET_STA
}

// Stats counts what the puller did.
type Stats struct {
	Records   int64
	Batches   int64
	Reconnect int64
}

// Puller is one running source.
type Puller struct {
	cfg   Config
	http  *http.Client
	mu    sync.Mutex
	st    state
	stats Stats
}

// New loads the saved state.
func New(cfg Config) (*Puller, error) {
	if cfg.Region == "" || cfg.Addr == "" || cfg.IngestURL == "" || len(cfg.Stations) == 0 {
		return nil, errors.New("federate: region, source address, ingest URL and station patterns are required")
	}
	if cfg.Producer == "" {
		cfg.Producer = "federation-" + cfg.Region
	}
	if cfg.BatchMax <= 0 {
		cfg.BatchMax = 500
	}
	if cfg.Flush <= 0 {
		cfg.Flush = 500 * time.Millisecond
	}
	p := &Puller{cfg: cfg, http: &http.Client{Timeout: 30 * time.Second}, st: state{Last: map[string]uint64{}}}
	if cfg.StateFile != "" {
		if err := durable.ReadJSON(cfg.StateFile, &p.st); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		if p.st.Last == nil {
			p.st.Last = map[string]uint64{}
		}
	}
	return p, nil
}

func (p *Puller) Stats() Stats {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.stats
}

// LastSeq returns the saved sequence per station.
func (p *Puller) LastSeq() map[string]uint64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := map[string]uint64{}
	for k, v := range p.st.Last {
		out[k] = v
	}
	return out
}

// Run connects, streams and reconnects until ctx is cancelled.
func (p *Puller) Run(ctx context.Context) error {
	backoff := time.Second
	for ctx.Err() == nil {
		err := p.session(ctx)
		if ctx.Err() != nil {
			return nil
		}
		p.mu.Lock()
		p.stats.Reconnect++
		p.mu.Unlock()
		slog.Warn("federate: source connection ended; reconnecting", "region", p.cfg.Region, "err", err, "in", backoff)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(backoff):
		}
		if backoff < 30*time.Second {
			backoff *= 2
		}
	}
	return nil
}

type item struct {
	station string
	seq     uint64
	record  []byte
}

func (p *Puller) session(ctx context.Context) error {
	d := net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}
	var conn net.Conn
	var err error
	if p.cfg.TLS != nil {
		conn, err = tls.DialWithDialer(&d, "tcp", p.cfg.Addr, p.cfg.TLS)
	} else {
		conn, err = d.DialContext(ctx, "tcp", p.cfg.Addr)
	}
	if err != nil {
		return err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	r := bufio.NewReaderSize(conn, 256<<10)
	cmd := func(line string) error {
		_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
		if _, err := io.WriteString(conn, line+"\r\n"); err != nil {
			return err
		}
		resp, err := r.ReadString('\n')
		if err != nil {
			return err
		}
		if resp = strings.TrimSpace(resp); resp != "OK" {
			return fmt.Errorf("source refused %q: %s", line, resp)
		}
		return nil
	}
	if err := cmd("SLPROTO 4.0"); err != nil {
		return err
	}
	if err := cmd("USERAGENT kaldera-federate/1.0"); err != nil {
		return err
	}
	if p.cfg.SourceToken != "" {
		if err := cmd("AUTH JWT " + p.cfg.SourceToken); err != nil {
			return err
		}
	}
	selects := func() error {
		for _, s := range p.cfg.Selects {
			if err := cmd("SELECT " + s); err != nil {
				return err
			}
		}
		return nil
	}
	last := p.LastSeq()
	known := make([]string, 0, len(last))
	for sta := range last {
		known = append(known, sta)
	}
	sort.Strings(known)
	for _, sta := range known {
		if err := cmd("STATION " + sta); err != nil {
			return err
		}
		if err := selects(); err != nil {
			return err
		}
		if err := cmd(fmt.Sprintf("DATA %d", last[sta]+1)); err != nil {
			return err
		}
	}
	for _, pat := range p.cfg.Stations {
		if err := cmd("STATION " + pat); err != nil {
			return err
		}
		if err := selects(); err != nil {
			return err
		}
		start := "DATA"
		if p.cfg.FromAll {
			start = "DATA ALL"
		}
		if err := cmd(start); err != nil {
			return err
		}
	}
	_ = conn.SetDeadline(time.Time{})
	if _, err := io.WriteString(conn, "END\r\n"); err != nil {
		return err
	}
	slog.Info("federate: streaming", "region", p.cfg.Region, "source", p.cfg.Addr, "resumed_stations", len(known))

	// One goroutine reads packets; this one batches and uploads, so a slow ingest holds the reader back
	// (TCP backpressure) instead of growing memory.
	items := make(chan item, p.cfg.BatchMax)
	readErr := make(chan error, 1)
	go func() {
		defer close(items)
		for {
			it, err := readPacket(r, conn)
			if err != nil {
				readErr <- err
				return
			}
			if it.record != nil {
				items <- it
			}
		}
	}()
	var batch []item
	timer := time.NewTimer(p.cfg.Flush)
	defer timer.Stop()
	for {
		select {
		case it, ok := <-items:
			if !ok {
				if err := p.upload(ctx, batch); err != nil {
					return err
				}
				return <-readErr
			}
			batch = append(batch, it)
			if len(batch) >= p.cfg.BatchMax {
				if err := p.upload(ctx, batch); err != nil {
					return err
				}
				batch = batch[:0]
			}
		case <-timer.C:
			if err := p.upload(ctx, batch); err != nil {
				return err
			}
			batch = batch[:0]
			timer.Reset(p.cfg.Flush)
		}
	}
}

// readPacket reads one SeedLink 4 packet. INFO and other non-data packets are skipped.
func readPacket(r *bufio.Reader, conn net.Conn) (item, error) {
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Minute)) // a silent source for this long is treated as gone
	h := make([]byte, 17)
	if _, err := io.ReadFull(r, h); err != nil {
		return item{}, err
	}
	if string(h[:2]) != "SE" {
		return item{}, fmt.Errorf("federate: bad packet signature %q", h[:2])
	}
	n := binary.LittleEndian.Uint32(h[4:])
	if n > 16<<20 {
		return item{}, fmt.Errorf("federate: packet of %d bytes", n)
	}
	sta := make([]byte, h[16])
	if _, err := io.ReadFull(r, sta); err != nil {
		return item{}, err
	}
	payload := make([]byte, n)
	if _, err := io.ReadFull(r, payload); err != nil {
		return item{}, err
	}
	if h[2] != '3' {
		return item{}, nil
	}
	return item{station: string(sta), seq: binary.LittleEndian.Uint64(h[8:]), record: payload}, nil
}

// upload sends a batch to ingest, retrying until it is accepted or ctx ends, then saves the sequence numbers.
func (p *Puller) upload(ctx context.Context, batch []item) error {
	if len(batch) == 0 {
		return nil
	}
	var body bytes.Buffer
	for _, it := range batch {
		if _, _, err := mseed3.Decode(it.record); err != nil {
			continue // ingest would dead-letter it; a damaged record from the source is not retried forever
		}
		body.Write(it.record)
	}
	backoff := 500 * time.Millisecond
	for {
		err := p.post(ctx, body.Bytes())
		if err == nil {
			break
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		slog.Warn("federate: ingest refused the batch; retrying", "region", p.cfg.Region, "err", err)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(backoff):
		}
		if backoff < 15*time.Second {
			backoff *= 2
		}
	}
	p.mu.Lock()
	for _, it := range batch {
		if it.seq > p.st.Last[it.station] {
			p.st.Last[it.station] = it.seq
		}
	}
	p.stats.Records += int64(len(batch))
	p.stats.Batches++
	snapshot := state{Last: map[string]uint64{}}
	for k, v := range p.st.Last {
		snapshot.Last[k] = v
	}
	p.mu.Unlock()
	if p.cfg.StateFile != "" {
		return durable.WriteJSON(p.cfg.StateFile, snapshot)
	}
	return nil
}

func (p *Puller) post(ctx context.Context, body []byte) error {
	if len(body) == 0 {
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(p.cfg.IngestURL, "/")+"/v1/waveforms:upload", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+p.cfg.Token)
	req.Header.Set("Content-Type", "application/vnd.fdsn.mseed")
	req.Header.Set("X-Producer-Id", p.cfg.Producer)
	resp, err := p.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("ingest: %d %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return nil
}
