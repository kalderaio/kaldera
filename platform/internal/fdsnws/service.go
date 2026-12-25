package fdsnws

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/archive"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Limits protect the service from requests that would read the whole archive.
const (
	MaxWindow        = 31 * 24 * time.Hour // per selection
	MaxResponseBytes = 512 << 20
	maxPostBytes     = 1 << 20
)

// Service holds what the handlers need.
type Service struct {
	Inventory *inventory.Inventory
	Store     archive.Store // the waveform archive (SDS or S3)
	Auth      *auth.Store
	// Access answers which stations and streams the caller may read.
	Access *dataaccess.Lists
	Source string
	Now    func() time.Time
	// Region is this region's ID; Remote fetches records from another region's dataselect. With both set,
	// dataselect forwards a stream owned by another region when this archive holds nothing for the window: the
	// federated query.
	Region string
	Remote RemoteFetcher
	// ChartCacheBytes bounds the cache of settled chart responses; 0 means 256 MiB, negative disables.
	ChartCacheBytes int

	mu        sync.RWMutex
	cacheOnce sync.Once
	charts    *chartCache
}

// RemoteFetcher reads one stream's stored records from its home region.
type RemoteFetcher interface {
	Fetch(ctx context.Context, region, sid string, start, end time.Time) ([]*mseed3.Record, error)
}

// SetInventory replaces the inventory, for a merged inventory that changes while the service runs.
func (s *Service) SetInventory(inv *inventory.Inventory) {
	s.mu.Lock()
	s.Inventory = inv
	s.mu.Unlock()
}

func (s *Service) inv() *inventory.Inventory {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.Inventory
}

// Handler mounts the FDSN endpoints.
func (s *Service) Handler(mux *http.ServeMux) {
	s.mountJSON(mux)
	mux.HandleFunc("GET /fdsnws/dataselect/1/query", s.dataselect)
	mux.HandleFunc("POST /fdsnws/dataselect/1/query", s.dataselect)
	mux.HandleFunc("GET /fdsnws/station/1/query", s.station)
	mux.HandleFunc("POST /fdsnws/station/1/query", s.station)
	mux.HandleFunc("GET /fdsnws/availability/1/query", s.availability(false))
	mux.HandleFunc("GET /fdsnws/availability/1/extent", s.availability(true))
	for _, svc := range []string{"dataselect", "station", "availability"} {
		mux.HandleFunc("GET /fdsnws/"+svc+"/1/version", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/plain")
			io.WriteString(w, "1.1.0\n")
		})
	}
}

func (s *Service) parse(service, permission string, w http.ResponseWriter, r *http.Request) (Request, auth.Token, dataaccess.Set, bool) {
	tok, readable, ok := s.Access.Require(w, r, s.Auth, permission)
	if !ok {
		return Request{}, tok, nil, false
	}
	var req Request
	var err error
	if r.Method == http.MethodPost {
		body, rerr := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPostBytes))
		if rerr != nil {
			fdsnError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return req, tok, nil, false
		}
		req, err = ParsePOST(service, string(body), s.Now())
	} else {
		req, err = ParseGET(service, r.URL.Query(), s.Now())
	}
	if err != nil {
		fdsnError(w, http.StatusBadRequest, err.Error())
		return req, tok, nil, false
	}
	return req, tok, readable, true
}

func (s *Service) dataselect(w http.ResponseWriter, r *http.Request) {
	req, _, readable, ok := s.parse("dataselect", "fdsnws.streams.read", w, r)
	if !ok {
		return
	}
	for _, sel := range req.Selections {
		if sel.End.Sub(sel.Start) > MaxWindow {
			fdsnError(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("a selection may span at most %s", MaxWindow))
			return
		}
	}
	matches := Select(s.inv(), req.Selections, streamReader(readable))
	var out []byte
	seq := 1
	sent := map[string]bool{}
	for _, m := range matches {
		if !inventory.Sampled(m.Stream.Kind) && m.Stream.Kind != inventory.KindLog {
			continue
		}
		recs, err := s.Store.ReadRange(r.Context(), m.Stream.SID, m.Sel.Start, m.Sel.End)
		if err != nil {
			slog.Error("fdsnws: archive read", "sid", m.Stream.SID, "err", err)
			fdsnError(w, http.StatusInternalServerError, "archive read failed")
			return
		}
		if home := m.Station.HomeRegion; len(recs) == 0 && home != "" && home != s.Region && s.Remote != nil {
			remote, err := s.Remote.Fetch(r.Context(), home, m.Stream.SID, m.Sel.Start, m.Sel.End)
			if err != nil {
				// The rest of the answer is still right; say which region could not be reached.
				slog.Warn("fdsnws: home region unreachable", "region", home, "sid", m.Stream.SID, "err", err)
				w.Header().Add("X-Kaldera-Unreachable-Region", home)
			}
			recs = remote
		}
		for _, rec := range recs {
			k := fmt.Sprintf("%s|%d|%d", rec.SID, rec.Start.UnixNano(), rec.CRC)
			if sent[k] {
				continue // two selections or epochs overlapping the same record
			}
			sent[k] = true
			if req.Format == "miniseed3" {
				b, err := mseed3.Encode(rec)
				if err != nil {
					fdsnError(w, http.StatusInternalServerError, "encode failed")
					return
				}
				out = append(out, b...)
			} else {
				v2, next, err := mseed3.EncodeV2(rec, mseed3.V2RecordLength, seq)
				if err != nil {
					slog.Warn("fdsnws: record not representable as miniSEED 2.4", "sid", rec.SID, "err", err)
					continue
				}
				seq = next
				for _, b := range v2 {
					out = append(out, b...)
				}
			}
			if len(out) > MaxResponseBytes {
				fdsnError(w, http.StatusRequestEntityTooLarge, "result too large; ask for a shorter window")
				return
			}
		}
	}
	if len(out) == 0 {
		noData(w, req.NoData)
		return
	}
	ctype := "application/vnd.fdsn.mseed"
	if req.Format == "miniseed3" {
		ctype = "application/vnd.fdsn.mseed3"
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Content-Disposition", `attachment; filename="kaldera.mseed"`)
	w.Write(out)
}

func (s *Service) station(w http.ResponseWriter, r *http.Request) {
	req, tok, readable, ok := s.parse("station", "fdsnws.stations.read", w, r)
	if !ok {
		return
	}
	matches := Select(s.inv(), req.Selections, stationReader(readable))
	if len(matches) == 0 {
		noData(w, req.NoData)
		return
	}
	restricted := false
	for _, m := range matches {
		restricted = restricted || m.Station.Restricted
	}
	precise, ok := s.precise(w, r, tok, restricted)
	if !ok {
		return
	}
	for i := range matches {
		matches[i].Station = precise(matches[i].Station)
	}
	doc, err := StationXML(matches, req.Level, s.Source, s.Now())
	if err != nil {
		fdsnError(w, http.StatusInternalServerError, "encode failed")
		return
	}
	w.Header().Set("Content-Type", "application/xml")
	w.Write(doc)
}

func noData(w http.ResponseWriter, code int) {
	if code == http.StatusNotFound {
		fdsnError(w, http.StatusNotFound, "no data matches the request")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// fdsnError writes the plain-text error body the FDSN specification describes.
func fdsnError(w http.ResponseWriter, code int, detail string) {
	w.Header().Set("Content-Type", "text/plain")
	w.WriteHeader(code)
	detail = strings.TrimPrefix(detail, ErrBadRequest.Error()+": ")
	fmt.Fprintf(w, "Error %d: %s\n\n%s\n\nUsage details are available from /fdsnws/{service}/1/\n\nService version: 1.1.0\n",
		code, http.StatusText(code), detail)
}

func streamReader(readable dataaccess.Set) func(inventory.Station, inventory.Stream) bool {
	return func(_ inventory.Station, x inventory.Stream) bool { return readable.Has(dataaccess.StreamID(x.SID)) }
}

func stationReader(readable dataaccess.Set) func(inventory.Station, inventory.Stream) bool {
	return func(st inventory.Station, _ inventory.Stream) bool { return readable.Has(st.Code) }
}

// precise returns how to show a station to the caller: a restricted station's position is rounded to about 10 km
// unless the caller may read its precise location. It asks the authorization service only when the answer
// includes a restricted station, and writes the error when it cannot answer.
func (s *Service) precise(w http.ResponseWriter, r *http.Request, tok auth.Token, restricted bool) (func(inventory.Station) inventory.Station, bool) {
	if !restricted {
		return func(st inventory.Station) inventory.Station { return st }, true
	}
	exact, err := s.Access.ObjectsToken(r.Context(), tok, "fdsnws.stations.readPreciseLocation")
	if err != nil {
		dataaccess.Unavailable(w, err)
		return nil, false
	}
	return func(st inventory.Station) inventory.Station {
		if st.Restricted && !exact.Has(st.Code) {
			st = Coarse(st)
		}
		return st
	}, true
}

// Coarse returns the station with its position rounded to 0.1 degree and its elevation to 100 m.
func Coarse(st inventory.Station) inventory.Station {
	st.Latitude = math.Round(st.Latitude*10) / 10
	st.Longitude = math.Round(st.Longitude*10) / 10
	st.ElevationM = math.Round(st.ElevationM/100) * 100
	return st
}
