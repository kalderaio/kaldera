// Command dataapi serves station data to researchers and tenant apps. Every request needs a bearer token whose
// principal may read the station or stream it asks for. Results come from the deduplicated observations table.
//
// Endpoints:
//
//	GET /v1/observations?station=&channel=&from=&to=&limit=
//	GET /v1/channels/{station}/{channel}/gaps
//	GET /v1/catalog                          registered tenant apps
//
// Environment:
//
//	DATAAPI_ADDR        default :8085
//	TOKENS_FILE         default deploy/local/config/tokens.json, development only
//	STATIONS_REGISTRY_URL, STATIONS_REGISTRY_TOKEN  required: the stations (internal/stations)
//	INVENTORY_REGISTRY_URL, INVENTORY_REGISTRY_TOKEN   the registry's stream inventory: the segment streams
//	                    /v1/segments/streams lists (required in production)
//	CLICKHOUSE_URL      default http://localhost:18123
//	CLICKHOUSE_USER / CLICKHOUSE_PASSWORD
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE  the authorization service (internal/authz)
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/platform/internal/segments"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/stations"
	"github.com/openkaldera/kaldera/platform/internal/telemetry"
)

const (
	defaultLimit = 1000
	maxLimit     = 10000
)

type api struct {
	auth   *auth.Store
	authz  *authz.Authorizer
	access *dataaccess.Lists
	reg    *stations.Registry
	ch     *clickhouse.Client
	segs   segments.Store // nil when segment storage is not configured
	inv    atomic.Pointer[inventory.Inventory]
}

type observationOut struct {
	StationID string  `json:"station_id"`
	ChannelID string  `json:"channel_id"`
	Seq       uint64  `json:"seq"`
	Time      string  `json:"time"`
	Value     float64 `json:"value"`
	Unit      string  `json:"unit"`
	Quality   uint32  `json:"quality"`
}

type observationRow struct {
	StationID string  `json:"station_id"`
	ChannelID string  `json:"channel_id"`
	Seq       uint64  `json:"seq"`
	TSMicros  int64   `json:"ts_us"`
	Value     float64 `json:"value"`
	Unit      string  `json:"unit"`
	Quality   uint32  `json:"quality"`
}

type gapsRow struct {
	N      uint64 `json:"n"`
	MinSeq uint64 `json:"min_seq"`
	MaxSeq uint64 `json:"max_seq"`
}

func main() {
	server.SetupLogging("dataapi")

	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)
	reg, err := stations.FromEnv(context.Background())
	must(err)

	a := &api{
		auth:   authStore,
		authz:  az,
		access: dataaccess.New(az),
		reg:    reg,
		ch: clickhouse.New(env("CLICKHOUSE_URL", "http://localhost:18123"),
			env("CLICKHOUSE_USER", "kaldera"), chPassword()),
	}
	// The inventory names the segment streams (cameras among them) that /v1/segments/streams lists.
	if err := inventory.FollowFromEnv(context.Background(), func(inv *inventory.Inventory) { a.inv.Store(inv) }); err != nil {
		if server.Production() {
			slog.Error("fatal", "err", err)
			os.Exit(2)
		}
		slog.Warn("no stream inventory: segment streams are not listed", "err", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/observations", a.observations)
	mux.HandleFunc("GET /v1/observations/export", a.exportObservations)
	mux.HandleFunc("GET /v1/channels/{station}/{channel}/gaps", a.gaps)
	mux.HandleFunc("GET /v1/catalog", a.catalog)
	if st, _, err := segments.FromEnv(context.Background()); err == nil {
		a.segs = st
	} else {
		slog.Warn("segment storage unavailable; segment content is not served", "err", err)
	}
	mux.HandleFunc("GET /v1/segments", a.listSegments)
	mux.HandleFunc("GET /v1/segments/content", a.segmentContent)
	mux.HandleFunc("GET /v1/segments/completeness", a.segmentCompleteness)
	mux.HandleFunc("GET /v1/segments/streams", a.segmentStreams)
	mux.HandleFunc("GET /v1/segments/histogram", a.segmentHistogram)
	mux.HandleFunc("GET /v1/segments/usage", a.segmentUsage)
	must(server.RunWith(server.Options{Name: "dataapi", Addr: server.Addr("DATAAPI_ADDR", ":8085"),
		Ready: []server.Check{{Name: "authz", Func: az.Ready}}}, mux))
}

// exportObservations streams every observation of one channel in a time range as CSV, with no row limit.
// The window may span at most 366 days.
func (a *api) exportObservations(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	station, channel := q.Get("station"), q.Get("channel")
	if station == "" || channel == "" {
		http.Error(w, "station and channel are required", http.StatusBadRequest)
		return
	}
	if f := q.Get("format"); f != "" && f != "csv" {
		http.Error(w, "format must be csv", http.StatusBadRequest)
		return
	}
	if !a.canReadStation(w, r, station) {
		return
	}
	from, to, ok := timeRange(w, q.Get("from"), q.Get("to"))
	if !ok {
		return
	}
	if to.Sub(from) > 366*24*time.Hour {
		http.Error(w, "an export may span at most 366 days", http.StatusRequestEntityTooLarge)
		return
	}
	const sql = `
SELECT concat(replaceOne(toString(ts), ' ', 'T'), 'Z') AS time, station_id AS station, channel_id AS channel,
       seq, value, unit, quality
FROM observations FINAL
WHERE station_id = {station:String} AND channel_id = {channel:String}
  AND ts >= {from:DateTime64(6)} AND ts < {to:DateTime64(6)}
ORDER BY seq`
	// ClickHouse finishes the query before answering (wait_end_of_query), so a failure arrives as a status before
	// any data. Headers go out with the first bytes of a successful result, and the rows stream straight through.
	out := &lazyWriter{w: w, header: func(h http.Header) {
		h.Set("Content-Type", "text/csv; charset=utf-8")
		h.Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s-%s-%s.csv"`, station, channel, from.Format("20060102T150405Z")))
	}}
	err := a.ch.QueryTo(r.Context(), sql, map[string]string{
		"station": station, "channel": channel,
		"from": from.Format(telemetry.TSLayout), "to": to.Format(telemetry.TSLayout),
	}, "CSVWithNames", out)
	if err != nil {
		slog.Error("export observations", "err", err)
		if !out.started {
			http.Error(w, "export failed", http.StatusBadGateway)
		}
	}
}

// lazyWriter sets response headers on the first write, so an error before any data can still be reported.
type lazyWriter struct {
	w       http.ResponseWriter
	header  func(http.Header)
	started bool
}

func (l *lazyWriter) Write(p []byte) (int, error) {
	if !l.started {
		l.header(l.w.Header())
		l.started = true
	}
	return l.w.Write(p)
}

func (a *api) observations(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	station, channel := q.Get("station"), q.Get("channel")
	if station == "" || channel == "" {
		http.Error(w, "station and channel are required", http.StatusBadRequest)
		return
	}
	if !a.canReadStation(w, r, station) {
		return
	}
	from, to, ok := timeRange(w, q.Get("from"), q.Get("to"))
	if !ok {
		return
	}
	limit, err := parseLimit(q.Get("limit"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	const sql = `
SELECT station_id, channel_id, seq, toUnixTimestamp64Micro(ts) AS ts_us, value, unit, quality
FROM observations FINAL
WHERE station_id = {station:String} AND channel_id = {channel:String}
  AND ts >= {from:DateTime64(6)} AND ts < {to:DateTime64(6)}
ORDER BY seq
LIMIT {limit:UInt32}`
	raw, err := a.ch.Query(r.Context(), sql, map[string]string{
		"station": station,
		"channel": channel,
		"from":    from.Format(telemetry.TSLayout),
		"to":      to.Format(telemetry.TSLayout),
		"limit":   strconv.Itoa(limit),
	})
	if err != nil {
		slog.Error("query observations", "err", err)
		http.Error(w, "query failed", http.StatusBadGateway)
		return
	}

	items := []observationOut{}
	for _, line := range splitLines(raw) {
		var row observationRow
		if err := json.Unmarshal(line, &row); err != nil {
			http.Error(w, "decode row", http.StatusInternalServerError)
			return
		}
		items = append(items, observationOut{
			StationID: row.StationID,
			ChannelID: row.ChannelID,
			Seq:       row.Seq,
			Time:      time.UnixMicro(row.TSMicros).UTC().Format(time.RFC3339Nano),
			Value:     row.Value,
			Unit:      row.Unit,
			Quality:   row.Quality,
		})
	}
	writeJSON(w, map[string]any{"station_id": station, "channel_id": channel, "count": len(items), "items": items})
}

// gaps reports missing sequence numbers for a channel. A channel with no gaps has count == max-min+1.
func (a *api) gaps(w http.ResponseWriter, r *http.Request) {
	station, channel := r.PathValue("station"), r.PathValue("channel")
	if !a.canReadStation(w, r, station) {
		return
	}
	if _, ok := a.reg.Channel(station, channel); !ok {
		http.Error(w, "unknown station or channel", http.StatusNotFound)
		return
	}

	const sql = `
SELECT count() AS n, min(seq) AS min_seq, max(seq) AS max_seq
FROM observations FINAL
WHERE station_id = {station:String} AND channel_id = {channel:String}`
	raw, err := a.ch.Query(r.Context(), sql, map[string]string{"station": station, "channel": channel})
	if err != nil {
		slog.Error("query gaps", "err", err)
		http.Error(w, "query failed", http.StatusBadGateway)
		return
	}
	var row gapsRow
	lines := splitLines(raw)
	if len(lines) == 1 {
		if err := json.Unmarshal(lines[0], &row); err != nil {
			http.Error(w, "decode row", http.StatusInternalServerError)
			return
		}
	}
	var missing uint64
	if row.N > 0 {
		missing = row.MaxSeq - row.MinSeq + 1 - row.N
	}
	writeJSON(w, map[string]any{
		"station_id": station,
		"channel_id": channel,
		"count":      row.N,
		"min_seq":    row.MinSeq,
		"max_seq":    row.MaxSeq,
		"missing":    missing,
	})
}

// canReadStation authorizes a read of one station's observations.
func (a *api) canReadStation(w http.ResponseWriter, r *http.Request, station string) bool {
	_, readable, ok := a.access.Require(w, r, a.auth, "dataapi.observations.read")
	if ok && !readable.Has(station) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return false
	}
	return ok
}

func timeRange(w http.ResponseWriter, fromS, toS string) (time.Time, time.Time, bool) {
	now := time.Now().UTC().Truncate(time.Microsecond)
	from, to := now.Add(-time.Hour), now
	var err error
	if fromS != "" {
		if from, err = time.Parse(time.RFC3339Nano, fromS); err != nil {
			http.Error(w, "from must be RFC3339", http.StatusBadRequest)
			return time.Time{}, time.Time{}, false
		}
	}
	if toS != "" {
		if to, err = time.Parse(time.RFC3339Nano, toS); err != nil {
			http.Error(w, "to must be RFC3339", http.StatusBadRequest)
			return time.Time{}, time.Time{}, false
		}
	}
	if !from.Before(to) {
		http.Error(w, "from must be before to", http.StatusBadRequest)
		return time.Time{}, time.Time{}, false
	}
	return from.UTC(), to.UTC(), true
}

func parseLimit(s string) (int, error) {
	if s == "" {
		return defaultLimit, nil
	}
	n, err := strconv.Atoi(s)
	if err != nil || n < 1 || n > maxLimit {
		return 0, errLimit
	}
	return n, nil
}

var errLimit = errors.New("limit must be between 1 and 10000")

func splitLines(b []byte) [][]byte {
	var out [][]byte
	sc := bufio.NewScanner(bytes.NewReader(b))
	sc.Buffer(make([]byte, 1<<20), 16<<20)
	for sc.Scan() {
		if len(sc.Bytes()) > 0 {
			out = append(out, append([]byte(nil), sc.Bytes()...))
		}
	}
	return out
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func must(err error) {
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

// chPassword returns CLICKHOUSE_PASSWORD, defaulting to the local development password outside production.
func chPassword() string {
	pw := env("CLICKHOUSE_PASSWORD", "kaldera-dev")
	if err := server.RefuseDevSecret("CLICKHOUSE_PASSWORD", pw); err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(2)
	}
	return pw
}
