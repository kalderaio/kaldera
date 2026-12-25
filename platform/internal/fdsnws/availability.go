package fdsnws

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/archive"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

// FDSN availability 1: /fdsnws/availability/1/query (one row per continuous span) and /extent (earliest to latest
// per stream, with the number of spans). With the S3 archive this is answered from the index without reading
// samples; with SDS the records are read. Formats: text (default) and json.

type availRow struct {
	Network, Station, Location, Channel string
	Rate                                float64
	Spans                               []archive.Span
}

func (s *Service) availability(extent bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		_, readable, ok := s.Access.Require(w, r, s.Auth, "fdsnws.streams.read")
		if !ok {
			return
		}
		q := r.URL.Query()
		format := strings.ToLower(q.Get("format"))
		q.Del("format")
		if format == "" {
			format = "text"
		}
		if format != "text" && format != "json" {
			fdsnError(w, http.StatusBadRequest, "format must be text or json")
			return
		}
		for _, k := range []string{"merge", "orderby", "includerestricted", "quality", "limit", "show", "mergegaps"} {
			q.Del(k) // accepted, with the defaults: no merging beyond continuity, ordered by stream and time
		}
		now := s.Now().UTC()
		if q.Get("starttime") == "" && q.Get("start") == "" {
			q.Set("starttime", now.Add(-30*24*time.Hour).Format("2006-01-02T15:04:05"))
		}
		req, err := ParseGET("station", q, now)
		if err != nil {
			fdsnError(w, http.StatusBadRequest, err.Error())
			return
		}
		sel := &req.Selections[0]
		if sel.End.After(now) {
			sel.End = now
		}
		if sel.End.Sub(sel.Start) > 366*24*time.Hour {
			fdsnError(w, http.StatusRequestEntityTooLarge, "availability may span at most 366 days")
			return
		}
		var rows []availRow
		seen := map[string]bool{}
		for _, m := range Select(s.inv(), req.Selections, streamReader(readable)) {
			if !inventory.Sampled(m.Stream.Kind) || seen[m.Stream.SID] {
				continue
			}
			seen[m.Stream.SID] = true
			var spans []archive.Span
			if c, ok := s.Store.(archive.Coverer); ok {
				spans, err = c.Coverage(r.Context(), m.Stream.SID, sel.Start, sel.End)
			} else {
				recs, rerr := s.Store.ReadRange(r.Context(), m.Stream.SID, sel.Start, sel.End)
				spans, err = archive.RecordSpans(recs), rerr
			}
			if err != nil {
				slog.Error("fdsnws availability", "sid", m.Stream.SID, "err", err)
				fdsnError(w, http.StatusInternalServerError, "availability lookup failed")
				return
			}
			if len(spans) == 0 {
				continue
			}
			rows = append(rows, availRow{m.Network.Code, m.Station.Code, m.Stream.Location, m.Stream.Channel, m.Stream.SampleRate, spans})
		}
		if len(rows) == 0 {
			noData(w, req.NoData)
			return
		}
		ts := func(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000000Z") }
		if format == "json" {
			type src struct {
				Network       string      `json:"network"`
				Station       string      `json:"station"`
				Location      string      `json:"location"`
				Channel       string      `json:"channel"`
				Quality       string      `json:"quality"`
				SampleRate    float64     `json:"samplerate"`
				Timespans     [][2]string `json:"timespans,omitempty"`
				Earliest      string      `json:"earliest,omitempty"`
				Latest        string      `json:"latest,omitempty"`
				TimespanCount int         `json:"timespanCount,omitempty"`
			}
			doc := struct {
				Created     string `json:"created"`
				Version     string `json:"version"`
				Datasources []src  `json:"datasources"`
			}{Created: ts(now), Version: "1.0"}
			for _, r := range rows {
				d := src{Network: r.Network, Station: r.Station, Location: r.Location, Channel: r.Channel, Quality: "D", SampleRate: r.Rate}
				if extent {
					d.Earliest, d.Latest, d.TimespanCount = ts(r.Spans[0].Start), ts(r.Spans[len(r.Spans)-1].End), len(r.Spans)
				} else {
					for _, sp := range r.Spans {
						d.Timespans = append(d.Timespans, [2]string{ts(sp.Start), ts(sp.End)})
					}
				}
				doc.Datasources = append(doc.Datasources, d)
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(doc)
			return
		}
		var b strings.Builder
		if extent {
			b.WriteString("#Network Station Location Channel Quality SampleRate Earliest Latest Updated TimeSpans Restriction\n")
		} else {
			b.WriteString("#Network Station Location Channel Quality SampleRate Earliest Latest\n")
		}
		loc := func(l string) string {
			if l == "" {
				return "--"
			}
			return l
		}
		for _, r := range rows {
			if extent {
				fmt.Fprintf(&b, "%-2s %-5s %-2s %-3s D %g %s %s %s %d OPEN\n", r.Network, r.Station, loc(r.Location), r.Channel, r.Rate,
					ts(r.Spans[0].Start), ts(r.Spans[len(r.Spans)-1].End), ts(now), len(r.Spans))
				continue
			}
			for _, sp := range r.Spans {
				fmt.Fprintf(&b, "%-2s %-5s %-2s %-3s D %g %s %s\n", r.Network, r.Station, loc(r.Location), r.Channel, r.Rate, ts(sp.Start), ts(sp.End))
			}
		}
		w.Header().Set("Content-Type", "text/plain")
		w.Write([]byte(b.String()))
	}
}
