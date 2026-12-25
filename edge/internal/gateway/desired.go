package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/linkprobe"
	"github.com/openkaldera/kaldera/shared/durable"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

const desiredFile = "desired.json"

// loadDesired reads the desired state kept from the last run.
func (g *Gateway) loadDesired() (wire.GatewayDesiredState, bool) {
	var ds wire.GatewayDesiredState
	err := durable.ReadJSON(filepath.Join(g.cfg.DataDir, desiredFile), &ds)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		slog.Warn("gateway: kept desired state unreadable; waiting for the platform's", "err", err)
	}
	return ds, err == nil
}

// apply makes a desired state the running one: each source's mapping and request, the canary and the link probes.
// A desired state that cannot be applied as a whole is refused and the running one stays. Data kept from streams
// that are now mapped is delivered.
func (g *Gateway) apply(ds wire.GatewayDesiredState) error {
	if ds.GatewayID != g.cfg.GatewayID {
		return fmt.Errorf("desired state is for %q", ds.GatewayID)
	}
	mapping := map[string]map[string]string{}
	var unknown []string
	var known []wire.GatewaySource
	for _, src := range ds.Sources {
		s := g.byID[src.ID]
		if s == nil {
			unknown = append(unknown, src.ID)
			continue
		}
		if src.Kind != s.conf().Kind {
			return fmt.Errorf("source %s is %s in the registry and %s in the gateway's file", src.ID, src.Kind, s.conf().Kind)
		}
		if err := checkDesired(src); err != nil {
			return fmt.Errorf("source %s: %w", src.ID, err)
		}
		m := map[string]string{}
		for _, st := range src.Streams {
			k := streamKey(src.Kind, st)
			if _, err := mseed3.ParseSID(st.SID); err != nil {
				return fmt.Errorf("source %s, %s: %w", src.ID, k, err)
			}
			if prev, dup := m[k]; dup && prev != st.SID {
				return fmt.Errorf("source %s: %s mapped twice", src.ID, k)
			}
			m[k] = st.SID
		}
		mapping[src.ID] = m
		known = append(known, src)
	}
	if ds.CanarySID != "" {
		if _, err := mseed3.ParseSID(ds.CanarySID); err != nil {
			return fmt.Errorf("canary: %w", err)
		}
	}

	g.mu.Lock()
	gained := false
	for id, m := range mapping {
		for k := range m {
			if _, had := g.mapping[id][k]; !had {
				gained = true
			}
			delete(g.discovered, skey{id, k})
		}
	}
	probesChanged := !sameProbes(g.desired.Probes, ds.Probes)
	g.desired, g.mapping, g.canarySID = ds, mapping, ds.CanarySID
	g.mu.Unlock()
	for _, src := range known {
		g.byID[src.ID].configure(src)
	}
	if probesChanged {
		g.startProbing(ds.Probes)
	}
	if len(unknown) > 0 {
		g.setCond("DesiredStateApplied", false, "UnknownSource", "gateways/"+g.cfg.GatewayID, "acquisition",
			"the registry names sources this gateway's file does not have: "+strings.Join(unknown, ", "))
	} else {
		g.setCond("DesiredStateApplied", true, "", "", "", "")
	}
	n := 0
	for _, m := range mapping {
		n += len(m)
	}
	slog.Info("gateway: desired state applied", "version", ds.Version, "mapped", n, "canary", ds.CanarySID, "probes", len(ds.Probes))
	if gained {
		if err := g.replayUnmapped(); err != nil {
			return fmt.Errorf("%w: %v", errStorage, err)
		}
	}
	return nil
}

func sameProbes(a, b []wire.GatewayProbe) bool {
	return len(a) == len(b) && (len(a) == 0 || reflect.DeepEqual(a, b))
}

// startProbing replaces the running link probes.
func (g *Gateway) startProbing(probes []wire.GatewayProbe) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.stopProbes != nil {
		g.stopProbes()
		g.stopProbes, g.prober = nil, nil
	}
	if len(probes) == 0 || g.probeCtx == nil {
		return
	}
	ps := make([]linkprobe.Probe, len(probes))
	for i, p := range probes {
		ps[i] = linkprobe.Probe{LinkID: p.LinkID, Target: p.Target, SNMP: p.SNMP, OIDs: p.OIDs}
	}
	ctx, cancel := context.WithCancel(g.probeCtx)
	g.prober = &linkprobe.Prober{Probes: ps, Community: g.cfg.SNMPCommunity}
	g.stopProbes = cancel
	go g.prober.Run(ctx)
}

func (g *Gateway) stopProbing() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.stopProbes != nil {
		g.stopProbes()
	}
}

// replayUnmapped passes the data kept from unmapped streams through the mapping again. Data now mapped is
// stored for upload; the rest is kept again, after what was read. Only after both is the cursor moved, so a crash
// between repeats data (the archive removes the duplicates) but never loses any.
func (g *Gateway) replayUnmapped() error {
	g.replayMu.Lock()
	defer g.replayMu.Unlock()
	end := g.unmapped.End()
	delivered, kept := 0, 0
	for g.unmapped.Cursor().Less(end) {
		recs, err := g.unmapped.ReadFrom(g.unmapped.Cursor(), 500)
		if err != nil {
			return fmt.Errorf("gateway: read unmapped buffer: %w", err)
		}
		if len(recs) == 0 {
			break
		}
		var again [][]byte
		var last int
		for i, r := range recs {
			if end.Less(r.Next) {
				break
			}
			last = i + 1
			id, raw, ok := splitUnmapped(r.Payload)
			if !ok {
				continue
			}
			src := g.byID[id]
			if src == nil {
				again = append(again, r.Payload)
				continue
			}
			stream, rec, ok := src.recordOf(raw)
			if !ok {
				continue
			}
			sid, mapped := g.lookup(id, stream)
			if !mapped {
				again = append(again, r.Payload)
				continue
			}
			rec.SID = sid
			if err := g.store(rec, len(rec.Samples)); err != nil {
				return err
			}
			delivered++
		}
		if last == 0 {
			break
		}
		if len(again) > 0 {
			if _, err := g.unmapped.Append(again...); err != nil {
				return fmt.Errorf("gateway: unmapped buffer: %w", err)
			}
			kept += len(again)
		}
		if err := g.unmapped.Ack(recs[last-1].Next); err != nil {
			return fmt.Errorf("gateway: unmapped ack: %w", err)
		}
	}
	if delivered > 0 {
		slog.Info("gateway: kept data of newly mapped streams delivered", "records", delivered, "still_unmapped", kept)
	}
	return nil
}

// desiredLoop reads the desired state from the device service and applies each new version. The data path never
// waits on it: until a desired state arrives, data of unmapped streams is kept.
func (g *Gateway) desiredLoop(ctx context.Context) error {
	if g.cfg.FleetURL == "" {
		return nil
	}
	url := strings.TrimRight(g.cfg.FleetURL, "/") + "/v1/gateways/" + g.cfg.GatewayID + "/desired-state"
	failing := ""
	for {
		ds, changed, err := g.fetchDesired(ctx, url)
		switch {
		case err != nil:
			if ctx.Err() == nil && err.Error() != failing {
				slog.Warn("gateway: desired state not read; running the one applied", "err", err)
			}
			failing = err.Error()
		case changed:
			failing = ""
			if err := g.apply(ds); err != nil {
				if errors.Is(err, errStorage) {
					return err
				}
				g.setCond("DesiredStateApplied", false, "Refused", "gateways/"+g.cfg.GatewayID, "acquisition", err.Error())
				break
			}
			if err := durable.WriteJSON(filepath.Join(g.cfg.DataDir, desiredFile), ds); err != nil {
				slog.Warn("gateway: desired state not kept for the next start", "err", err)
			}
		default:
			failing = ""
		}
		if !sleep(ctx, g.cfg.DesiredPoll) {
			return ctx.Err()
		}
	}
}

// errStorage marks a failure of the gateway's own buffers, which stops it, unlike a desired state it refuses.
var errStorage = errors.New("gateway storage")

func (g *Gateway) fetchDesired(ctx context.Context, url string) (wire.GatewayDesiredState, bool, error) {
	var ds wire.GatewayDesiredState
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return ds, false, err
	}
	g.authorize(req)
	g.mu.Lock()
	if v := g.desired.Version; v != "" {
		req.Header.Set("If-None-Match", `"`+v+`"`)
	}
	g.mu.Unlock()
	resp, err := g.http.Do(req)
	if err != nil {
		return ds, false, err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusNotModified:
		return ds, false, nil
	case http.StatusOK:
		if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&ds); err != nil {
			return ds, false, fmt.Errorf("desired state: %w", err)
		}
		return ds, true, nil
	case http.StatusNotFound:
		g.setCond("DesiredStateApplied", false, "NotRegistered", "gateways/"+g.cfg.GatewayID, "acquisition",
			"the registry has no gateway "+g.cfg.GatewayID)
	}
	msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
	return ds, false, fmt.Errorf("desired state: status %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
}
