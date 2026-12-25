// Package fdsnws serves FDSN web services over the platform's archive and stream registry:
//
//	/fdsnws/dataselect/1/query    miniSEED. format=miniseed (default) is miniSEED 2.4 in 512-byte records, which
//	                              ObsPy, SeisComP and Swarm read today. format=miniseed3 returns the stored records.
//	/fdsnws/station/1/query       StationXML 1.2 from the stream registry, at network, station, channel or response
//	                              level (response is the overall sensitivity only, for now).
//	/fdsnws/{service}/1/version
//
// Requests follow the FDSN web service specification 1.2: long and short parameter names, comma lists, the * and
// ? wildcards, "--" for an empty location code, POST selection lines, and nodata=204 (default) or 404.
//
// Access: every request needs a bearer token. Dataselect and availability include a stream only when the caller may
// read it; the station service includes the stations the caller may read. What the caller may not read is left
// out, as FDSN services do for restricted data.
package fdsnws

import (
	"bufio"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

// ErrBadRequest marks a client error. Handlers answer 400 with its message.
var ErrBadRequest = errors.New("bad request")

// Selection is one network/station/location/channel pattern with a time window.
type Selection struct {
	Net, Sta, Loc, Cha []string // patterns; "" in Loc means an empty location code
	Start, End         time.Time
}

// Request is a parsed dataselect or station request.
type Request struct {
	Selections []Selection
	Format     string
	Level      string
	NoData     int
}

var aliases = map[string]string{
	"net": "network", "sta": "station", "loc": "location", "cha": "channel",
	"start": "starttime", "end": "endtime",
}

func canonical(k string) string {
	k = strings.ToLower(strings.TrimSpace(k))
	if a, ok := aliases[k]; ok {
		return a
	}
	return k
}

var allowedParams = map[string]map[string]bool{
	"dataselect": {"network": true, "station": true, "location": true, "channel": true, "starttime": true,
		"endtime": true, "format": true, "nodata": true, "quality": true, "minimumlength": true, "longestonly": true},
	"station": {"network": true, "station": true, "location": true, "channel": true, "starttime": true,
		"endtime": true, "format": true, "nodata": true, "level": true, "includerestricted": true,
		"includeavailability": true, "updatedafter": true, "matchtimeseries": true},
}

func ParseGET(service string, q url.Values, now time.Time) (Request, error) {
	p := map[string]string{}
	for k, v := range q {
		ck := canonical(k)
		if !allowedParams[service][ck] {
			return Request{}, fmt.Errorf("%w: unknown parameter %q", ErrBadRequest, k)
		}
		if len(v) > 0 {
			p[ck] = v[len(v)-1]
		}
	}
	req, err := options(service, p)
	if err != nil {
		return req, err
	}
	sel, err := selection(p["network"], p["station"], p["location"], p["channel"], p["starttime"], p["endtime"], service, now)
	if err != nil {
		return req, err
	}
	req.Selections = []Selection{sel}
	return req, nil
}

// ParsePOST reads a POST body: key=value option lines, then lines of "NET STA LOC CHA START END".
func ParsePOST(service, body string, now time.Time) (Request, error) {
	p := map[string]string{}
	var lines [][]string
	sc := bufio.NewScanner(strings.NewReader(body))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if k, v, ok := strings.Cut(line, "="); ok && !strings.Contains(k, " ") {
			ck := canonical(k)
			if !allowedParams[service][ck] {
				return Request{}, fmt.Errorf("%w: unknown parameter %q", ErrBadRequest, k)
			}
			p[ck] = strings.TrimSpace(v)
			continue
		}
		f := strings.Fields(line)
		if len(f) != 6 {
			return Request{}, fmt.Errorf("%w: selection line %q needs NET STA LOC CHA START END", ErrBadRequest, line)
		}
		lines = append(lines, f)
	}
	req, err := options(service, p)
	if err != nil {
		return req, err
	}
	if len(lines) == 0 {
		return req, fmt.Errorf("%w: no selection lines", ErrBadRequest)
	}
	for _, f := range lines {
		end := f[5]
		if end == "*" {
			end = "" // open-ended: the station service leaves it open, dataselect reads up to now
			if service == "dataselect" {
				end = now.UTC().Format("2006-01-02T15:04:05.999999999")
			}
		}
		start := f[4]
		if start == "*" {
			start = ""
		}
		sel, err := selection(f[0], f[1], f[2], f[3], start, end, service, now)
		if err != nil {
			return req, err
		}
		req.Selections = append(req.Selections, sel)
	}
	return req, nil
}

func options(service string, p map[string]string) (Request, error) {
	req := Request{NoData: http.StatusNoContent}
	switch p["nodata"] {
	case "", "204":
	case "404":
		req.NoData = http.StatusNotFound
	default:
		return req, fmt.Errorf("%w: nodata must be 204 or 404", ErrBadRequest)
	}
	req.Format = strings.ToLower(p["format"])
	switch service {
	case "dataselect":
		if req.Format == "" {
			req.Format = "miniseed"
		}
		if req.Format != "miniseed" && req.Format != "miniseed3" {
			return req, fmt.Errorf("%w: format must be miniseed or miniseed3", ErrBadRequest)
		}
	case "station":
		if req.Format == "" {
			req.Format = "xml"
		}
		if req.Format != "xml" {
			return req, fmt.Errorf("%w: only format=xml is supported", ErrBadRequest)
		}
		req.Level = strings.ToLower(p["level"])
		if req.Level == "" {
			req.Level = "station"
		}
		switch req.Level {
		case "network", "station", "channel", "response":
		default:
			return req, fmt.Errorf("%w: level must be network, station, channel or response", ErrBadRequest)
		}
	}
	return req, nil
}

func selection(net, sta, loc, cha, start, end, service string, now time.Time) (Selection, error) {
	var s Selection
	var err error
	if s.Net, err = patterns(net); err != nil {
		return s, err
	}
	if s.Sta, err = patterns(sta); err != nil {
		return s, err
	}
	if s.Loc, err = patterns(loc); err != nil {
		return s, err
	}
	for i, l := range s.Loc {
		if l == "--" {
			s.Loc[i] = ""
		}
	}
	if s.Cha, err = patterns(cha); err != nil {
		return s, err
	}
	if s.Start, err = parseTime(start); err != nil {
		return s, err
	}
	if s.End, err = parseTime(end); err != nil {
		return s, err
	}
	if service == "dataselect" && (s.Start.IsZero() || s.End.IsZero()) {
		return s, fmt.Errorf("%w: starttime and endtime are required", ErrBadRequest)
	}
	if s.End.IsZero() {
		s.End = now.Add(100 * 365 * 24 * time.Hour)
	}
	// A station query may name one instant (the epochs open then); data needs a window.
	if s.End.Before(s.Start) || service == "dataselect" && s.End.Equal(s.Start) {
		return s, fmt.Errorf("%w: starttime must be before endtime", ErrBadRequest)
	}
	return s, nil
}

func patterns(v string) ([]string, error) {
	if strings.TrimSpace(v) == "" {
		return []string{"*"}, nil
	}
	var out []string
	for _, p := range strings.Split(v, ",") {
		p = strings.TrimSpace(p)
		for _, c := range p {
			if !(c == '*' || c == '?' || c == '-' || c == '_' || (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) {
				return nil, fmt.Errorf("%w: invalid code pattern %q", ErrBadRequest, p)
			}
		}
		out = append(out, strings.ToUpper(p))
	}
	return out, nil
}

var timeLayouts = []string{"2006-01-02T15:04:05.999999999Z07:00", "2006-01-02T15:04:05.999999999", "2006-01-02T15:04:05", "2006-01-02"}

func parseTime(v string) (time.Time, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return time.Time{}, nil
	}
	for _, l := range timeLayouts {
		if t, err := time.Parse(l, v); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("%w: time %q is not YYYY-MM-DDThh:mm:ss[.ssssss]", ErrBadRequest, v)
}

func matchAny(pats []string, code string) bool {
	for _, p := range pats {
		if p == "*" {
			return true
		}
		if ok, _ := path.Match(p, strings.ToUpper(code)); ok {
			return true
		}
	}
	return false
}

// Match is one selected stream epoch with the station it belongs to.
type Match struct {
	Network inventory.Network
	Station inventory.Station
	Stream  inventory.Stream
	Sel     Selection
}

// Select returns the stream epochs in inv that match a selection, overlap its window, and pass canRead.
func Select(inv *inventory.Inventory, sels []Selection, canRead func(inventory.Station, inventory.Stream) bool) []Match {
	var out []Match
	seen := map[string]bool{}
	for _, sel := range sels {
		for _, n := range inv.Networks {
			if !matchAny(sel.Net, n.Code) {
				continue
			}
			for _, st := range n.Stations {
				if !matchAny(sel.Sta, st.Code) {
					continue
				}
				for _, x := range st.Streams {
					if !matchAny(sel.Loc, x.Location) || !matchAny(sel.Cha, x.Channel) || !canRead(st, x) {
						continue
					}
					if x.Start != nil && !x.Start.Before(sel.End) || x.End != nil && !x.End.After(sel.Start) {
						continue
					}
					k := x.SID + "|" + sel.Start.String() + "|" + sel.End.String() + "|" + startKey(x)
					if seen[k] {
						continue
					}
					seen[k] = true
					out = append(out, Match{Network: n, Station: st, Stream: x, Sel: sel})
				}
			}
		}
	}
	return out
}

func startKey(s inventory.Stream) string {
	if s.Start == nil {
		return ""
	}
	return strconv.FormatInt(s.Start.Unix(), 10)
}
