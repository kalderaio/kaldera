package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"image"
	"net/http"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/segments"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

//	GET /v1/segments?sid=&from=&to=&order=&limit=    sid repeated, at most 50
//	GET /v1/segments/content?sid=&sha256=[&thumb=1][&download=1]
//	GET /v1/segments/completeness?sid=&from=&to=&interval_s=3600

type segRow struct {
	SID        string `json:"sid"`
	Start      string `json:"start"`
	End        string `json:"end"`
	Format     string `json:"format"`
	Size       string `json:"size"`
	SHA256     string `json:"sha256"`
	Key        string `json:"key"`
	Producer   string `json:"producer"`
	ReceivedAt string `json:"received_at"`
}

const chTime = "2006-01-02 15:04:05.000"

func (a *api) segmentAccess(w http.ResponseWriter, r *http.Request) (string, bool) {
	sid := r.URL.Query().Get("sid")
	if _, err := mseed3.ParseSID(sid); err != nil {
		http.Error(w, "sid is required", http.StatusBadRequest)
		return "", false
	}
	if !a.canReadStreams(w, r, sid) {
		return "", false
	}
	return sid, true
}

// canReadStreams authorizes a read of every one of sids.
func (a *api) canReadStreams(w http.ResponseWriter, r *http.Request, sids ...string) bool {
	_, readable, ok := a.access.Require(w, r, a.auth, "dataapi.segments.read")
	if !ok {
		return false
	}
	for _, sid := range sids {
		if !readable.Has(dataaccess.StreamID(sid)) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return false
		}
	}
	return true
}

// segmentsAccess: 1 to 50 sids, and the caller must read every one.
func (a *api) segmentsAccess(w http.ResponseWriter, r *http.Request) ([]string, bool) {
	sids := r.URL.Query()["sid"]
	if len(sids) == 0 || len(sids) > 50 {
		http.Error(w, "one to 50 sid parameters are required", http.StatusBadRequest)
		return nil, false
	}
	for _, sid := range sids {
		if _, err := mseed3.ParseSID(sid); err != nil {
			http.Error(w, "invalid sid "+sid, http.StatusBadRequest)
			return nil, false
		}
	}
	if !a.canReadStreams(w, r, sids...) {
		return nil, false
	}
	return sids, true
}

func window(r *http.Request, def time.Duration) (time.Time, time.Time, error) {
	to := time.Now().UTC()
	from := to.Add(-def)
	var err error
	if v := r.URL.Query().Get("to"); v != "" {
		if to, err = time.Parse(time.RFC3339, v); err != nil {
			return from, to, err
		}
	}
	if v := r.URL.Query().Get("from"); v != "" {
		if from, err = time.Parse(time.RFC3339, v); err != nil {
			return from, to, err
		}
	}
	if !to.After(from) || to.Sub(from) > 400*24*time.Hour {
		return from, to, errors.New("from must be before to, within 400 days")
	}
	return from, to, nil
}

func (a *api) listSegments(w http.ResponseWriter, r *http.Request) {
	sids, ok := a.segmentsAccess(w, r)
	if !ok {
		return
	}
	from, to, err := window(r, 7*24*time.Hour)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	order := "ASC"
	if r.URL.Query().Get("order") == "desc" {
		order = "DESC"
	}
	limit := 10000
	if v, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && v > 0 && v < limit {
		limit = v
	}
	raw, err := a.ch.Query(r.Context(), `SELECT sid, formatDateTime(start, '%Y-%m-%dT%H:%i:%S.%fZ') AS start,
		formatDateTime(end, '%Y-%m-%dT%H:%i:%S.%fZ') AS end, format, toString(size) AS size, sha256, key, producer,
		formatDateTime(received_at, '%Y-%m-%dT%H:%i:%S.%fZ') AS received_at
		FROM segment_index FINAL WHERE sid IN {sids:Array(String)} AND start >= {from:DateTime64(3)} AND start < {to:DateTime64(3)}
		ORDER BY start `+order+`, sid LIMIT {limit:UInt32} SETTINGS prefer_column_name_to_alias = 1`,
		map[string]string{"sids": chArray(sids), "from": from.Format(chTime), "to": to.Format(chTime), "limit": strconv.Itoa(limit)})
	if err != nil {
		http.Error(w, "query failed", http.StatusBadGateway)
		return
	}
	out := []segRow{}
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		var row segRow
		if json.Unmarshal(sc.Bytes(), &row) == nil {
			out = append(out, row)
		}
	}
	writeJSON(w, map[string]any{"sid": sids[0], "segments": out, "limit": limit, "more": len(out) == limit})
}

func (a *api) segmentContent(w http.ResponseWriter, r *http.Request) {
	sid, ok := a.segmentAccess(w, r)
	if !ok {
		return
	}
	if a.segs == nil {
		http.Error(w, "segment storage not configured", http.StatusServiceUnavailable)
		return
	}
	sha := r.URL.Query().Get("sha256")
	raw, err := a.ch.Query(r.Context(), `SELECT key, format, start FROM segment_index FINAL
		WHERE sid = {sid:String} AND sha256 = {sha:String} LIMIT 1`, map[string]string{"sid": sid, "sha": sha})
	if err != nil {
		http.Error(w, "query failed", http.StatusBadGateway)
		return
	}
	var row struct{ Key, Format, Start string }
	if json.Unmarshal(bytes.TrimSpace(raw), &row) != nil || row.Key == "" {
		http.Error(w, "no such segment", http.StatusNotFound) // the hash must belong to this stream
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable") // content-addressed
	if r.URL.Query().Get("thumb") == "1" {
		if !segments.ImageFormats[row.Format] {
			http.Error(w, "only a still has a preview", http.StatusBadRequest)
			return
		}
		b, err := segments.Thumbnail(r.Context(), a.segs, row.Key)
		if err != nil {
			a.segmentError(w, err)
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		_, _ = w.Write(b)
		return
	}
	rs, err := segments.NewSeeker(r.Context(), a.segs, row.Key)
	if err != nil {
		a.segmentError(w, err)
		return
	}
	defer rs.Close()
	ct, media := mediaTypes[row.Format]
	if !media {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("X-Segment-Format", row.Format)
	disposition := "attachment"
	if media && r.URL.Query().Get("download") != "1" {
		disposition = "inline"
	}
	w.Header().Set("Content-Disposition", disposition+`; filename="`+sha+`"`)
	http.ServeContent(w, r, "", time.Time{}, rs)
}

var mediaTypes = map[string]string{"jpeg": "image/jpeg", "png": "image/png", "mp4": "video/mp4"}

func (a *api) segmentError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, segments.ErrNotFound):
		http.Error(w, "segment content is missing", http.StatusNotFound)
	case errors.Is(err, image.ErrFormat):
		http.Error(w, "the still cannot be decoded", http.StatusUnprocessableEntity)
	default:
		http.Error(w, "segment storage unavailable", http.StatusServiceUnavailable)
	}
}

func (a *api) segmentCompleteness(w http.ResponseWriter, r *http.Request) {
	sid, ok := a.segmentAccess(w, r)
	if !ok {
		return
	}
	from, to, err := window(r, 24*time.Hour)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	step, err := strconv.Atoi(r.URL.Query().Get("interval_s"))
	if err != nil || step <= 0 {
		step = 3600
	}
	interval := time.Duration(step) * time.Second
	from, to = from.Truncate(interval), to.Truncate(interval)
	raw, err := a.ch.Query(r.Context(), `SELECT DISTINCT toString(toUnixTimestamp(toStartOfInterval(start, toIntervalSecond({step:UInt32})))) AS t
		FROM segment_index FINAL WHERE sid = {sid:String} AND start >= {from:DateTime64(3)} AND start < {to:DateTime64(3)}`,
		map[string]string{"sid": sid, "step": strconv.Itoa(step), "from": from.Format(chTime), "to": to.Format(chTime)})
	if err != nil {
		http.Error(w, "query failed", http.StatusBadGateway)
		return
	}
	have := map[int64]bool{}
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		var row struct{ T string }
		if json.Unmarshal(sc.Bytes(), &row) == nil {
			v, _ := strconv.ParseInt(row.T, 10, 64)
			have[v] = true
		}
	}
	missing := []time.Time{}
	expected := 0
	for t := from; t.Before(to); t = t.Add(interval) {
		expected++
		if !have[t.Unix()] {
			missing = append(missing, t)
		}
	}
	writeJSON(w, map[string]any{"sid": sid, "interval_s": step, "expected": expected, "present": expected - len(missing),
		"missing": missing})
}
