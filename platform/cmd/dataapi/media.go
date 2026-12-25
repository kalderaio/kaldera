package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

//	GET /v1/segments/streams?kind=image,video
//	GET /v1/segments/histogram?sid=&from=&to=&bucket_s=

type streamOut struct {
	SID            string    `json:"sid"`
	Network        string    `json:"network"`
	Station        string    `json:"station"`
	Kind           string    `json:"kind"`
	Format         string    `json:"format"`
	SegmentSeconds int       `json:"segment_seconds"`
	Sensor         string    `json:"sensor,omitempty"`
	Restricted     bool      `json:"restricted"`
	Files          int64     `json:"files"`
	Bytes          int64     `json:"bytes"`
	Files24h       int64     `json:"files_24h"`
	Bytes24h       int64     `json:"bytes_24h"`
	Latest         *latestTo `json:"latest"`
	First          string    `json:"first,omitempty"` // oldest file's start
}

type latestTo struct {
	Start  string `json:"start"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

func (a *api) segmentStreams(w http.ResponseWriter, r *http.Request) {
	_, readable, ok := a.access.Require(w, r, a.auth, "dataapi.segments.read")
	if !ok {
		return
	}
	inv := a.inv.Load()
	if inv == nil {
		writeJSON(w, map[string]any{"streams": []streamOut{}})
		return
	}
	kinds := strings.Split(r.URL.Query().Get("kind"), ",")
	now := time.Now().UTC()
	out := []streamOut{}
	for _, n := range inv.Networks {
		for _, s := range n.Stations {
			if s.End != nil && s.End.Before(now) {
				continue
			}
			for _, st := range s.Streams {
				if !inventory.Segmented(st.Kind) || (st.End != nil && st.End.Before(now)) || !readable.Has(dataaccess.StreamID(st.SID)) {
					continue
				}
				if kinds[0] != "" && !slices.Contains(kinds, st.Kind) {
					continue
				}
				out = append(out, streamOut{SID: st.SID, Network: n.Code, Station: s.Code, Kind: st.Kind, Format: st.Format,
					SegmentSeconds: st.SegmentSeconds, Sensor: st.Sensor, Restricted: s.Restricted})
			}
		}
	}
	if len(out) > 0 {
		if err := a.fillStreamStats(r, out); err != nil {
			http.Error(w, "query failed", http.StatusBadGateway)
			return
		}
	}
	writeJSON(w, map[string]any{"streams": out})
}

func (a *api) fillStreamStats(r *http.Request, out []streamOut) error {
	sids := make([]string, len(out))
	for i, s := range out {
		sids[i] = s.SID
	}
	raw, err := a.ch.Query(r.Context(), `SELECT sid, toString(count()) AS files, toString(sum(size)) AS bytes,
		toString(countIf(start >= now() - INTERVAL 1 DAY)) AS files_24h, toString(sumIf(size, start >= now() - INTERVAL 1 DAY)) AS bytes_24h,
		formatDateTime(max(start), '%Y-%m-%dT%H:%i:%S.%fZ') AS latest_start, argMax(sha256, start) AS latest_sha,
		toString(argMax(size, start)) AS latest_size, formatDateTime(min(start), '%Y-%m-%dT%H:%i:%S.%fZ') AS first_start
		FROM segment_index FINAL WHERE sid IN {sids:Array(String)} GROUP BY sid`,
		map[string]string{"sids": chArray(sids)})
	if err != nil {
		return err
	}
	at := map[string]int{}
	for i, s := range out {
		at[s.SID] = i
	}
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		var row struct {
			SID          string
			Files, Bytes int64  `json:",string"`
			Files24h     int64  `json:"files_24h,string"`
			Bytes24h     int64  `json:"bytes_24h,string"`
			LatestStart  string `json:"latest_start"`
			LatestSHA    string `json:"latest_sha"`
			LatestSize   int64  `json:"latest_size,string"`
			FirstStart   string `json:"first_start"`
		}
		if json.Unmarshal(sc.Bytes(), &row) != nil {
			continue
		}
		i, ok := at[row.SID]
		if !ok {
			continue
		}
		o := &out[i]
		o.Files, o.Bytes, o.Files24h, o.Bytes24h = row.Files, row.Bytes, row.Files24h, row.Bytes24h
		if row.LatestSHA != "" {
			o.First = row.FirstStart
			o.Latest = &latestTo{Start: row.LatestStart, SHA256: row.LatestSHA, Size: row.LatestSize}
		}
	}
	return nil
}

type bucketOut struct {
	Start string `json:"start"`
	Files int64  `json:"files"`
	Bytes int64  `json:"bytes"`
}

// segmentHistogram leaves empty buckets out.
func (a *api) segmentHistogram(w http.ResponseWriter, r *http.Request) {
	sid, ok := a.segmentAccess(w, r)
	if !ok {
		return
	}
	from, to, err := window(r, 24*time.Hour)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	step, err := strconv.Atoi(r.URL.Query().Get("bucket_s"))
	if err != nil || step < 60 {
		step = 3600
	}
	if int(to.Sub(from).Seconds())/step > 5000 {
		http.Error(w, "at most 5000 buckets", http.StatusBadRequest)
		return
	}
	raw, err := a.ch.Query(r.Context(), `SELECT formatDateTime(toStartOfInterval(start, toIntervalSecond({step:UInt32})), '%Y-%m-%dT%H:%i:%SZ') AS bucket,
		toString(count()) AS files, toString(sum(size)) AS bytes
		FROM segment_index FINAL WHERE sid = {sid:String} AND start >= {from:DateTime64(3)} AND start < {to:DateTime64(3)}
		GROUP BY bucket ORDER BY bucket`,
		map[string]string{"sid": sid, "step": strconv.Itoa(step), "from": from.Format(chTime), "to": to.Format(chTime)})
	if err != nil {
		http.Error(w, "query failed", http.StatusBadGateway)
		return
	}
	out := []bucketOut{}
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		var b struct {
			Bucket       string
			Files, Bytes int64 `json:",string"`
		}
		if json.Unmarshal(sc.Bytes(), &b) == nil {
			out = append(out, bucketOut{b.Bucket, b.Files, b.Bytes})
		}
	}
	writeJSON(w, map[string]any{"sid": sid, "bucket_s": step, "from": from, "to": to, "buckets": out})
}

// chArray writes strings as a ClickHouse Array(String) query parameter, quoting and escaping each.
func chArray(vals []string) string {
	esc := strings.NewReplacer(`\`, `\\`, `'`, `\'`)
	q := make([]string, len(vals))
	for i, v := range vals {
		q[i] = "'" + esc.Replace(v) + "'"
	}
	return "[" + strings.Join(q, ",") + "]"
}

type usageOut struct {
	SID     string      `json:"sid"`
	Files   int64       `json:"files"`
	Bytes   int64       `json:"bytes"`
	Buckets []bucketOut `json:"buckets,omitempty"`
}

// GET /v1/segments/usage?sid=&sid=&from=&to=[&bucket_s=86400]
func (a *api) segmentUsage(w http.ResponseWriter, r *http.Request) {
	sids, ok := a.segmentsAccess(w, r)
	if !ok {
		return
	}
	from, to, err := window(r, 30*24*time.Hour)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	step, _ := strconv.Atoi(r.URL.Query().Get("bucket_s"))
	if step != 0 && (step < 3600 || int(to.Sub(from).Seconds())/step > 1000) {
		http.Error(w, "bucket_s must be at least 3600, with at most 1000 buckets", http.StatusBadRequest)
		return
	}
	bucket := "''"
	if step > 0 {
		bucket = "formatDateTime(toStartOfInterval(start, toIntervalSecond({step:UInt32})), '%Y-%m-%dT%H:%i:%SZ')"
	}
	raw, err := a.ch.Query(r.Context(), `SELECT sid, `+bucket+` AS bucket, toString(count()) AS files, toString(sum(size)) AS bytes
		FROM segment_index FINAL WHERE sid IN {sids:Array(String)} AND start >= {from:DateTime64(3)} AND start < {to:DateTime64(3)}
		GROUP BY sid, bucket ORDER BY sid, bucket`,
		map[string]string{"sids": chArray(sids), "step": strconv.Itoa(max(step, 1)), "from": from.Format(chTime), "to": to.Format(chTime)})
	if err != nil {
		http.Error(w, "query failed", http.StatusBadGateway)
		return
	}
	by := map[string]*usageOut{}
	out := make([]*usageOut, len(sids))
	for i, sid := range sids {
		out[i] = &usageOut{SID: sid}
		by[sid] = out[i]
	}
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		var row struct {
			SID, Bucket  string
			Files, Bytes int64 `json:",string"`
		}
		if json.Unmarshal(sc.Bytes(), &row) != nil || by[row.SID] == nil {
			continue
		}
		u := by[row.SID]
		u.Files += row.Files
		u.Bytes += row.Bytes
		if step > 0 {
			u.Buckets = append(u.Buckets, bucketOut{row.Bucket, row.Files, row.Bytes})
		}
	}
	writeJSON(w, map[string]any{"from": from, "to": to, "bucket_s": step, "streams": out})
}
