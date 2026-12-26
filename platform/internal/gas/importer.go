package gas

import (
	"encoding/csv"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/audittrail"
)

var importKinds = []string{"flux", "multigas", "results"}

type RowError struct {
	Line    int    `json:"line"`
	Message string `json:"message"`
}

type ImportResult struct {
	Kind    string     `json:"kind"`
	DryRun  bool       `json:"dry_run"`
	Rows    int        `json:"rows"`
	Valid   int        `json:"valid"`
	Written int        `json:"written"`
	Errors  []RowError `json:"errors"`
	Columns []string   `json:"columns"`
	Preview []any      `json:"preview"`
	Unknown []string   `json:"unknown_columns"`
}

// Column names an import understands, NOVAC flux-log names among them, with the factor to the stored unit.
var fluxColumns = map[string]struct {
	field  string
	factor float64
}{
	"starttime": {"time", 0}, "scanstarttime": {"time", 0}, "start_time": {"time", 0}, "time": {"time", 0}, "datetime": {"time", 0}, "date": {"date", 0},
	"flux_[kg/s]": {"flux", 1}, "flux_kg_s": {"flux", 1}, "flux": {"flux", 1}, "flux_[t/d]": {"flux", 1 / 86.4}, "flux_t_d": {"flux", 1 / 86.4},
	"fluxerror_[kg/s]": {"err", 1}, "flux_err_kg_s": {"err", 1}, "fluxerror": {"err", 1}, "flux_err_t_d": {"err", 1 / 86.4},
	"windspeed": {"speed", 1}, "windspeed_[m/s]": {"speed", 1}, "plume_speed_ms": {"speed", 1}, "wind_speed": {"speed", 1},
	"winddirection": {"dir", 1}, "winddirection_[deg]": {"dir", 1}, "plume_direction_deg": {"dir", 1}, "wind_direction": {"dir", 1},
	"plumeheight": {"height", 1}, "plumeheight_[m]": {"height", 1}, "plume_height_m": {"height", 1},
	"plumecompleteness": {"complete", 1}, "completeness": {"complete", 1},
	"fluxok": {"ok", 0}, "quality": {"quality", 0}, "windspeedsource": {"source", 0}, "speed_source": {"source", 0},
}

var readingColumns = []string{"time", "at", "window_s", "so2_peak_ppm", "so2_ppm", "co2_so2", "h2s_so2", "h2o_so2", "r2_co2", "r2_h2s", "r2_h2o", "flags"}

func parseTime(s string) (time.Time, error) {
	s = strings.TrimSpace(s)
	for _, f := range []string{time.RFC3339Nano, "2006-01-02 15:04:05", "2006-01-02T15:04:05", "2006-01-02 15:04", "2006.01.02 15:04:05"} {
		if t, err := time.Parse(f, s); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("%q is not a time (use ISO 8601, UTC)", s)
}

// readCSV reads comma, semicolon or tab separated text with a header row; lines starting with # are skipped.
func readCSV(text string) ([]string, [][]string, []int, error) {
	var lines []string
	var nums []int
	for i, l := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
		if t := strings.TrimSpace(l); t != "" && !strings.HasPrefix(t, "#") {
			lines = append(lines, l)
			nums = append(nums, i+1)
		}
	}
	if len(lines) < 2 {
		return nil, nil, nil, fmt.Errorf("the file needs a header row and at least one data row")
	}
	sep := ','
	if strings.Count(lines[0], "\t") > strings.Count(lines[0], ",") {
		sep = '\t'
	} else if strings.Count(lines[0], ";") > strings.Count(lines[0], ",") {
		sep = ';'
	}
	r := csv.NewReader(strings.NewReader(strings.Join(lines, "\n")))
	r.Comma, r.FieldsPerRecord, r.TrimLeadingSpace = sep, -1, true
	var rows [][]string
	for {
		rec, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, nil, nil, err
		}
		rows = append(rows, rec)
	}
	head := make([]string, len(rows[0]))
	for i, h := range rows[0] {
		head[i] = strings.ToLower(strings.TrimSpace(h))
	}
	return head, rows[1:], nums[1:], nil
}

type rowFn func(cell func(name string) string) (any, error)

func num(s string) (*float64, error) {
	s = strings.TrimSpace(s)
	if s == "" || strings.EqualFold(s, "na") || strings.EqualFold(s, "nan") {
		return nil, nil
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return nil, fmt.Errorf("%q is not a number", s)
	}
	return &f, nil
}

func (s *Service) importRoutes(mux *http.ServeMux) {
	s.handle(mux, "POST /v1/import", pImport, func(c *call) {
		b := c.Object(false)
		kind := *b.OneOf("kind", importKinds, true)
		text := *b.Text("csv", 3<<20, true)
		dry := b.Bool("dry_run", false)
		if dry {
			audittrail.Unchanged(c.R.Context())
		}
		head, rows, nums, err := readCSV(text)
		if err != nil {
			api.BadField("csv", "%s", err.Error())
		}
		if len(rows) > 20000 {
			api.BadField("csv", "an import may have at most 20000 rows")
		}
		res := ImportResult{Kind: kind, DryRun: dry, Rows: len(rows), Columns: head, Errors: []RowError{}, Preview: []any{}, Unknown: []string{}}
		c.write(func(t tx) {
			var parse rowFn
			var write func(v any)
			switch kind {
			case "flux":
				in := getInstrument(t, *b.Text("instrument_id", 63, true))
				if in.Kind != "scanning_doas" {
					api.BadField("kind", "flux is imported for a scanning DOAS")
				}
				for _, h := range head {
					if _, ok := fluxColumns[h]; !ok {
						res.Unknown = append(res.Unknown, h)
					}
				}
				parse = func(cell func(string) string) (any, error) { return fluxRow(in, cell, c.Now) }
				write = func(v any) { putScan(t, v.(Scan), nil) }
			case "multigas":
				in := getInstrument(t, *b.Text("instrument_id", 63, true))
				if in.Kind != "multigas" {
					api.BadField("kind", "readings are imported for a MultiGAS station")
				}
				for _, h := range head {
					if !slices.Contains(readingColumns, h) {
						res.Unknown = append(res.Unknown, h)
					}
				}
				parse = func(cell func(string) string) (any, error) { return readingRow(in, cell, c.Now) }
				write = func(v any) { putReading(t, v.(Reading)) }
			case "results":
				camp := getCampaign(t, *b.Text("campaign_id", 63, true))
				samples := samplesOf(t, camp.ID, "")
				for _, h := range head {
					if !slices.Contains([]string{"code", "sample", "lab", "analysed_on", "analyst", "notes"}, h) && speciesOf(h) == "" {
						res.Unknown = append(res.Unknown, h)
					}
				}
				parse = func(cell func(string) string) (any, error) { return resultRow(samples, cell, c.Actor, c.Now) }
				write = func(v any) { x := v.(Sample); t.Put(kSamples, x.ID, &x) }
			}
			var ok []any
			for i, row := range rows {
				cell := func(name string) string {
					for j, h := range head {
						if h == name && j < len(row) {
							return strings.TrimSpace(row[j])
						}
					}
					return ""
				}
				v, err := parse(cell)
				if err != nil {
					if len(res.Errors) < 200 {
						res.Errors = append(res.Errors, RowError{Line: nums[i], Message: err.Error()})
					}
					continue
				}
				ok = append(ok, v)
				if len(res.Preview) < 20 {
					res.Preview = append(res.Preview, v)
				}
			}
			res.Valid = len(ok)
			if dry {
				return
			}
			if len(res.Errors) > 0 {
				api.Refuse(apierr.GasImportHasErrors, "%d row(s) have errors; fix them and import again (the first: line %d, %s)", res.Rows-res.Valid, res.Errors[0].Line, res.Errors[0].Message)
			}
			for _, v := range ok {
				write(v)
			}
			res.Written = len(ok)
		})
		if !dry {
			c.Audit("import", kind, "rows", res.Written)
		}
		c.Reply(200, res)
	})
}

func fluxRow(in Instrument, cell func(string) string, now time.Time) (any, error) {
	val := map[string]string{}
	factor := map[string]float64{}
	for col, def := range fluxColumns {
		if v := cell(col); v != "" {
			if _, seen := val[def.field]; !seen {
				val[def.field], factor[def.field] = v, def.factor
			}
		}
	}
	ts := val["time"]
	if d := val["date"]; d != "" && ts != "" && !strings.Contains(ts, "-") {
		ts = d + " " + ts
	}
	if ts == "" {
		return nil, fmt.Errorf("no start time")
	}
	at, err := parseTime(ts)
	if err != nil {
		return nil, err
	}
	if at.After(now.Add(5 * time.Minute)) {
		return nil, fmt.Errorf("the time is in the future")
	}
	nums := map[string]*float64{}
	for _, f := range []string{"flux", "err", "speed", "dir", "height", "complete"} {
		v, err := num(val[f])
		if err != nil {
			return nil, fmt.Errorf("%s: %v", f, err)
		}
		if v != nil && factor[f] != 0 {
			*v *= factor[f]
		}
		nums[f] = v
	}
	if nums["flux"] == nil || *nums["flux"] < 0 {
		return nil, fmt.Errorf("no flux")
	}
	if nums["speed"] == nil || *nums["speed"] <= 0 || *nums["speed"] > 60 {
		return nil, fmt.Errorf("the plume speed must be 0 to 60 m/s")
	}
	dir, height := 0.0, 1000.0
	if nums["dir"] != nil {
		dir = *nums["dir"]
	}
	if nums["height"] != nil {
		height = *nums["height"]
	}
	if nums["complete"] != nil && *nums["complete"] > 1 {
		*nums["complete"] /= 100
	}
	src := strings.ToLower(val["source"])
	if _, ok := speedSources[src]; !ok {
		src = "wind_model"
	}
	quality := ""
	switch strings.ToLower(val["ok"]) {
	case "0", "false", "no":
		quality = "poor"
	}
	if q := strings.ToLower(val["quality"]); slices.Contains(qualities, q) {
		quality = q
	}
	sc, _ := buildScan(in, ScanInput{StartedAt: at, HeightM: height, SpeedMS: *nums["speed"], DirDeg: dir, SpeedSource: src,
		FluxKgS: nums["flux"], FluxErrKgS: nums["err"], Complete: nums["complete"], Quality: quality, Origin: "import"}, now)
	return sc, nil
}

func readingRow(in Instrument, cell func(string) string, now time.Time) (any, error) {
	ts := cell("time")
	if ts == "" {
		ts = cell("at")
	}
	at, err := parseTime(ts)
	if err != nil {
		return nil, err
	}
	if at.After(now.Add(5 * time.Minute)) {
		return nil, fmt.Errorf("the time is in the future")
	}
	x := ReadingInput{At: at, Origin: "import"}
	get := func(names ...string) (*float64, error) {
		for _, n := range names {
			if v := cell(n); v != "" {
				f, err := num(v)
				if err != nil {
					return nil, fmt.Errorf("%s: %v", n, err)
				}
				return f, nil
			}
		}
		return nil, nil
	}
	fields := []struct {
		dst   **float64
		names []string
	}{{&x.CO2SO2, []string{"co2_so2"}}, {&x.H2SSO2, []string{"h2s_so2"}}, {&x.H2OSO2, []string{"h2o_so2"}}, {&x.R2CO2, []string{"r2_co2"}}, {&x.R2H2S, []string{"r2_h2s"}}, {&x.R2H2O, []string{"r2_h2o"}}}
	for _, f := range fields {
		v, err := get(f.names...)
		if err != nil {
			return nil, err
		}
		*f.dst = v
	}
	so2, err := get("so2_peak_ppm", "so2_ppm")
	if err != nil {
		return nil, err
	}
	if so2 == nil {
		return nil, fmt.Errorf("no SO2 (so2_peak_ppm)")
	}
	x.SO2PeakPPM = *so2
	if w, _ := get("window_s"); w != nil {
		x.WindowS = int(*w)
	}
	if x.CO2SO2 == nil && x.H2SSO2 == nil && x.H2OSO2 == nil {
		return nil, fmt.Errorf("no ratio (co2_so2, h2s_so2 or h2o_so2)")
	}
	for _, f := range strings.FieldsFunc(cell("flags"), func(r rune) bool { return r == '|' || r == ' ' }) {
		if !slices.Contains(instrumentFlags, f) {
			return nil, fmt.Errorf("unknown flag %s", f)
		}
		x.Flags = append(x.Flags, f)
	}
	return buildReading(in, x), nil
}

func speciesOf(h string) string {
	h = strings.TrimSuffix(strings.TrimSuffix(h, "_mol%"), "_molpct")
	for _, s := range species {
		if strings.EqualFold(s, h) {
			return s
		}
	}
	return ""
}

func resultRow(samples []Sample, cell func(string) string, by string, now time.Time) (any, error) {
	code := cell("code")
	if code == "" {
		code = cell("sample")
	}
	var x *Sample
	for i := range samples {
		if strings.EqualFold(samples[i].Code, code) {
			x = &samples[i]
		}
	}
	if x == nil {
		return nil, fmt.Errorf("no sample %q in the campaign", code)
	}
	if x.Status != "at_lab" {
		return nil, fmt.Errorf("sample %s is %s; results are entered once the lab has received it", code, strings.ReplaceAll(x.Status, "_", " "))
	}
	res := Results{Lab: cell("lab"), AnalysedOn: cell("analysed_on"), Analyst: cell("analyst"), Notes: cell("notes"), MolPct: map[string]float64{}}
	if res.Lab == "" {
		return nil, fmt.Errorf("no lab")
	}
	if _, err := time.Parse("2006-01-02", res.AnalysedOn); err != nil {
		return nil, fmt.Errorf("analysed_on must be a date (YYYY-MM-DD)")
	}
	for _, s := range species {
		for _, h := range []string{strings.ToLower(s), strings.ToLower(s) + "_mol%"} {
			if v := cell(h); v != "" {
				f, err := num(v)
				if err != nil || (f != nil && (*f < 0 || *f > 100)) {
					return nil, fmt.Errorf("%s must be mol%% from 0 to 100", s)
				}
				if f != nil {
					res.MolPct[s] = *f
					res.Total += *f
				}
			}
		}
	}
	res.Total = round(res.Total, 3)
	if res.Total < 90 || res.Total > 110 {
		return nil, fmt.Errorf("the species add up to %s mol%%; a full analysis is 90 to 110", fnum(res.Total))
	}
	return applyResults(*x, res, by, now, ""), nil
}
