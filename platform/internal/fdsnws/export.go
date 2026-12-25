package fdsnws

import (
	"bufio"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// export serves GET /v1/export?sid=&start=&end=&format=csv|miniseed|miniseed3: every raw sample of one stream in
// [start, end), never decimated. It reads and writes one day at a time, so a month-long export never sits in memory.
// The console links here instead of building CSV in the browser.
func (s *Service) export(w http.ResponseWriter, r *http.Request) {
	_, readable, ok := s.Access.Require(w, r, s.Auth, "fdsnws.streams.read")
	if !ok {
		return
	}
	q := r.URL.Query()
	sid := q.Get("sid")
	n, err := mseed3.ParseSID(sid)
	if err != nil {
		jsonError(w, http.StatusBadRequest, err.Error())
		return
	}
	start, err1 := time.Parse(time.RFC3339Nano, q.Get("start"))
	end, err2 := time.Parse(time.RFC3339Nano, q.Get("end"))
	if err1 != nil || err2 != nil || !start.Before(end) {
		jsonError(w, http.StatusBadRequest, "start and end must be RFC 3339 times with start before end")
		return
	}
	if end.Sub(start) > MaxWindow {
		jsonError(w, http.StatusRequestEntityTooLarge, "an export may span at most "+MaxWindow.String())
		return
	}
	format := q.Get("format")
	if format == "" {
		format = "csv"
	}
	if format != "csv" && format != "miniseed" && format != "miniseed3" {
		jsonError(w, http.StatusBadRequest, "format must be csv, miniseed or miniseed3")
		return
	}
	if !readable.Has(dataaccess.StreamID(sid)) {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	idx := inventory.NewIndex(s.inv())
	if _, err := idx.Find(sid, start); err != nil {
		if _, err := idx.Find(sid, end.Add(-time.Nanosecond)); err != nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
	}

	ext := map[string]string{"csv": "csv", "miniseed": "mseed", "miniseed3": "mseed3"}[format]
	ctype := map[string]string{"csv": "text/csv; charset=utf-8", "miniseed": "application/vnd.fdsn.mseed",
		"miniseed3": "application/vnd.fdsn.mseed3"}[format]
	name := fmt.Sprintf("%s.%s-%s.%s", n.String(), start.UTC().Format("20060102T150405Z"), end.UTC().Format("20060102T150405Z"), ext)
	bw := bufio.NewWriterSize(w, 256<<10)
	started := false
	begin := func() {
		if !started {
			w.Header().Set("Content-Type", ctype)
			w.Header().Set("Content-Disposition", `attachment; filename="`+strings.ReplaceAll(name, `"`, "")+`"`)
			if format == "csv" {
				bw.WriteString("time,value\n")
			}
			started = true
		}
	}

	var lastSample, lastRecord time.Time
	seq := 1
	for day := start.UTC().Truncate(24 * time.Hour); day.Before(end); day = day.Add(24 * time.Hour) {
		from, to := maxTime(start, day), minTime(end, day.Add(24*time.Hour))
		recs, err := s.Store.ReadRange(r.Context(), sid, from, to)
		if err != nil {
			slog.Error("fdsnws export: archive read", "sid", sid, "err", err)
			if !started {
				jsonError(w, http.StatusInternalServerError, "archive read failed")
			}
			return
		}
		for _, rec := range recs {
			switch format {
			case "csv":
				for i, v := range rec.Samples {
					t := rec.Start.Add(mseed3.SampleOffset(i, rec.SampleRate))
					if t.Before(start) || !t.Before(end) || !t.After(lastSample) && !lastSample.IsZero() {
						continue
					}
					begin()
					bw.WriteString(t.UTC().Format(time.RFC3339Nano))
					bw.WriteByte(',')
					bw.WriteString(strconv.FormatInt(int64(v), 10))
					bw.WriteByte('\n')
					lastSample = t
				}
			default:
				if !rec.Start.After(lastRecord) && !lastRecord.IsZero() {
					continue // already written with the previous day
				}
				lastRecord = rec.Start
				begin()
				if format == "miniseed3" {
					b, err := mseed3.Encode(rec)
					if err == nil {
						bw.Write(b)
					}
					continue
				}
				v2, next, err := mseed3.EncodeV2(rec, mseed3.V2RecordLength, seq)
				if err != nil {
					continue
				}
				seq = next
				for _, b := range v2 {
					bw.Write(b)
				}
			}
		}
		if err := bw.Flush(); err != nil {
			return // the client went away
		}
	}
	if !started {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	bw.Flush()
}

func maxTime(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}
