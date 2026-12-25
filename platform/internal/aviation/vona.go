package aviation

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// The notice is the ICAO Volcano Observatory Notice for Aviation in the PANS-MET template (Table A7-1). The console
// renders the same text for its preview; the service renders the text that is sent.

var (
	colourCodes   = []string{"green", "yellow", "orange", "red", "unassigned"}
	codesOrNil    = append(slices.Clone(colourCodes), "nil")
	activities    = []string{"eruption_occurred", "eruption_ongoing", "heightened_unrest", "decreased_unrest", "last_va_emission", "resuspended_va", "unknown", "nil"}
	directions    = []string{"N", "NE", "E", "SE", "S", "SW", "W", "NW"}
	movements     = append(slices.Clone(directions), "vertical", "obscd", "unknown", "no_cloud")
	durationKinds = []string{"min", "hr", "day", "ongoing_episodic", "ongoing_cons", "unknown", "nil"}
	cloudKinds    = []string{"height", "unknown", "none"}
	heightUnits   = []string{"M", "KM", "FT"}
	heightRefs    = []string{"amsl", "abv_source"}
	indicators    = []string{"", "TEST", "EXER"}
	onsetKinds    = []string{"time", "unknown", "nil"}
	nextKinds     = []string{"conditional", "by"}
	elevUnits     = []string{"M", "FT"}
)

const (
	maxVolcanoName  = 19
	maxArea         = 32
	maxSVO          = 256
	maxHeightSource = 32
	maxContacts     = 128
	maxRemarks      = 256
	ftPerM          = 3.28084
	nextConditional = "A NEW VONA WILL BE ISSUED IF COND CHANGE SIGNIFICANTLY OR IF THE COLOUR CODE CHANGES"
)

// Fields are the elements a person writes. The service adds the time of origin, the number and the previous code.
type Fields struct {
	Volcano         string     `json:"volcano"`
	StatusIndicator string     `json:"status_indicator"`
	VolcanoName     string     `json:"volcano_name"`
	VolcanoNumber   string     `json:"volcano_number"`
	Lat             *float64   `json:"lat"`
	Lon             *float64   `json:"lon"`
	Area            string     `json:"area"`
	SourceElevM     *float64   `json:"source_elev_m"`
	SourceElevUnit  string     `json:"source_elev_unit"`
	CurrentCode     string     `json:"current_code"`
	SVO             string     `json:"svo"`
	Activity        string     `json:"activity"`
	LastEmissionAt  *time.Time `json:"last_emission_at"`
	OnsetKind       string     `json:"onset_kind"`
	OnsetAt         *time.Time `json:"onset_at"`
	DurationKind    string     `json:"duration_kind"`
	DurationValue   *float64   `json:"duration_value"`
	CloudKind       string     `json:"cloud_kind"`
	CloudHeightM    *float64   `json:"cloud_height_m"`
	CloudUnit       string     `json:"cloud_unit"`
	CloudRef        string     `json:"cloud_ref"`
	CloudAbove      bool       `json:"cloud_above"`
	HeightSource    string     `json:"height_source"`
	Movement        string     `json:"movement"`
	Contacts        string     `json:"contacts"`
	Remarks         string     `json:"remarks"`
	NextKind        string     `json:"next_kind"`
	NextAt          *time.Time `json:"next_at"`
}

func emptyFields() Fields {
	return Fields{SourceElevUnit: "M", CurrentCode: "green", Activity: "nil", OnsetKind: "nil", DurationKind: "nil", CloudKind: "none",
		CloudUnit: "M", CloudRef: "amsl", Movement: "no_cloud", NextKind: "conditional"}
}

func reportsEruption(a string) bool {
	return a == "eruption_occurred" || a == "eruption_ongoing" || a == "last_va_emission" || a == "resuspended_va"
}

// dtg is the ICAO date-time group: 20261205/0130Z.
func dtg(t time.Time) string { return t.UTC().Format("20060102/1504Z") }

// psn is degrees and whole minutes, rounded to the nearest minute: S0732 E10027.
func psn(lat, lon float64) string {
	part := func(v float64, width int, pos, neg string) string {
		total := int(math.Round(math.Abs(v) * 60))
		hemi := pos
		if v < 0 {
			hemi = neg
		}
		return fmt.Sprintf("%s%0*d%02d", hemi, width, total/60, total%60)
	}
	return part(lat, 2, "N", "S") + " " + part(lon, 3, "E", "W")
}

func sourceElev(m *float64, unit string) string {
	if m == nil {
		return "UNKNOWN"
	}
	v := math.Abs(*m)
	if unit == "FT" {
		v *= ftPerM
	}
	ref := "AMSL"
	if *m < 0 {
		ref = "BLW MSL"
	}
	return fmt.Sprintf("%d%s %s", int(math.Round(v)), unit, ref)
}

// cloudValue is the height in the notice's unit: metres to 100 M, feet to 1000 FT (100 FT below 1000), whole km.
func cloudValue(m float64, unit string) string {
	switch unit {
	case "KM":
		return fmt.Sprintf("%dKM", max(1, int(math.Round(m/1000))))
	case "FT":
		ft := m * ftPerM
		if ft >= 1000 {
			return fmt.Sprintf("%dFT", int(math.Round(ft/1000))*1000)
		}
		return fmt.Sprintf("%dFT", max(100, int(math.Round(ft/100))*100))
	}
	return fmt.Sprintf("%dM", max(100, int(math.Round(m/100))*100))
}

var actText = map[string]string{
	"eruption_occurred": "ERUPTION OCCURRED", "eruption_ongoing": "ERUPTION ONGOING", "heightened_unrest": "HEIGHTENED UNREST",
	"decreased_unrest": "DECREASED UNREST", "last_va_emission": "LAST VA EMISSION", "resuspended_va": "RE-SUSPENDED VA",
	"unknown": "UNKNOWN", "nil": "NIL",
}

func up(s string) string { return strings.ToUpper(strings.Join(strings.Fields(s), " ")) }

func durText(f *Fields) string {
	n := 0
	if f.DurationValue != nil {
		n = int(*f.DurationValue)
	}
	switch f.DurationKind {
	case "min":
		return fmt.Sprintf("%d MIN", n)
	case "hr":
		return fmt.Sprintf("%d HR", n)
	case "day":
		if n == 1 {
			return "1 DAY"
		}
		return fmt.Sprintf("%d DAYS", n)
	case "ongoing_episodic":
		return "ONGOING EPISODIC"
	case "ongoing_cons":
		return "ONGOING CONS"
	case "unknown":
		return "UNKNOWN"
	}
	return "NIL"
}

func cloudText(f *Fields) string {
	if f.CloudKind == "none" {
		return "NO VA CLD PRODUCED"
	}
	if f.CloudKind == "unknown" || f.CloudHeightM == nil {
		return "UNKNOWN"
	}
	abv, ref := "", "AMSL"
	if f.CloudAbove {
		abv = "ABV "
	}
	if f.CloudRef != "amsl" {
		ref = "ABV SOURCE"
	}
	return abv + cloudValue(*f.CloudHeightM, f.CloudUnit) + " " + ref
}

func movText(m string) string {
	if m == "no_cloud" {
		return "NO VA CLD PRODUCED"
	}
	return strings.ToUpper(m)
}

// issue is what the service assigns when a notice is issued.
type issue struct {
	At           time.Time
	Number       string
	PreviousCode string
}

// render is the text bulletin exactly as sent: VONA, then one element per line, heading and colon first.
func render(f *Fields, is issue) string {
	type row struct{ h, v string }
	var rows []row
	if f.StatusIndicator != "" {
		rows = append(rows, row{"STATUS", f.StatusIndicator})
	}
	name := up(f.VolcanoName)
	if name == "" {
		name = "UNKNOWN"
	}
	if name != "UNKNOWN" && name != "UNNAMED" && strings.TrimSpace(f.VolcanoNumber) != "" {
		name += " " + strings.TrimSpace(f.VolcanoNumber)
	}
	pos := "UNKNOWN"
	if f.Lat != nil && f.Lon != nil {
		pos = psn(*f.Lat, *f.Lon)
	}
	act := actText[f.Activity]
	if f.Activity == "last_va_emission" && f.LastEmissionAt != nil {
		act = "LAST VA EMISSION " + dtg(*f.LastEmissionAt)
	}
	onset := "NIL"
	if f.OnsetKind == "time" && f.OnsetAt != nil {
		onset = dtg(*f.OnsetAt)
	} else if f.OnsetKind == "unknown" {
		onset = "UNKNOWN"
	}
	hgtSource, mov := up(f.HeightSource), movText(f.Movement)
	if hgtSource == "" {
		hgtSource = "UNKNOWN"
	}
	if f.CloudKind == "none" {
		hgtSource, mov = "NO VA CLD PRODUCED", "NO VA CLD PRODUCED"
	}
	rmk := up(f.Remarks)
	if rmk == "" {
		rmk = "NIL"
	}
	next := nextConditional
	if f.NextKind == "by" && f.NextAt != nil {
		next = "WILL BE ISSUED BY " + dtg(*f.NextAt)
	}
	rows = append(rows,
		row{"DTG", dtg(is.At)},
		row{"VOLCANO", name},
		row{"PSN", pos},
		row{"AREA", up(f.Area)},
		row{"SOURCE ELEV", sourceElev(f.SourceElevM, f.SourceElevUnit)},
		row{"NOTICE NR", is.Number},
		row{"CURRENT COLOUR CODE", strings.ToUpper(f.CurrentCode)},
		row{"PREVIOUS COLOUR CODE", strings.ToUpper(is.PreviousCode)},
		row{"SVO", up(f.SVO)},
		row{"ACT STS", act},
		row{"ONSET", onset},
		row{"DUR", durText(f)},
		row{"VA CLD HGT", cloudText(f)},
		row{"HGT SOURCE", hgtSource},
		row{"MOV", mov},
		row{"CTC", up(f.Contacts)},
		row{"RMK", rmk},
		row{"NXT NOTICE", next},
	)
	lines := []string{"VONA"}
	for _, r := range rows {
		lines = append(lines, r.h+": "+r.v)
	}
	return strings.Join(lines, "\n")
}

func subject(f *Fields, number string) string {
	name := up(f.VolcanoName)
	if name == "" {
		name = "UNKNOWN"
	}
	parts := []string{}
	if f.StatusIndicator != "" {
		parts = append(parts, f.StatusIndicator)
	}
	return strings.Join(append(parts, "VONA", name, number, strings.ToUpper(f.CurrentCode)), " ")
}

// aftnOK is what the AFTN (ITA-2) carries, plus the brackets of [AT] in addresses.
var aftnOK = regexp.MustCompile(`^[A-Z0-9 \n\-?:().,'=/+\[\]]*$`)

// problem is a rule a notice breaks; errors stop it being issued, warnings ask the duty officer to look again.
type problem struct {
	Field string `json:"field"`
	Code  string `json:"code"`
	Level string `json:"level"`
}

var sixDigits = regexp.MustCompile(`^\d{6}$`)

func runes(s string) int { return utf8.RuneCountInString(strings.TrimSpace(s)) }

func validate(f *Fields, now time.Time, aftn bool) []problem {
	var out []problem
	e := func(field, code string) { out = append(out, problem{field, code, "error"}) }
	w := func(field, code string) { out = append(out, problem{field, code, "warning"}) }
	eruption := reportsEruption(f.Activity)
	limit := func(field, v string, max int, required bool) {
		switch {
		case required && strings.TrimSpace(v) == "":
			e(field, "required")
		case runes(v) > max:
			e(field, "tooLong")
		}
	}
	if f.Volcano == "" {
		e("volcano", "required")
	}
	limit("volcano_name", f.VolcanoName, maxVolcanoName, true)
	if n := strings.TrimSpace(f.VolcanoNumber); n != "" && !sixDigits.MatchString(n) {
		e("volcano_number", "numberFormat")
	}
	if f.Lat != nil && (*f.Lat < -90 || *f.Lat > 90) {
		e("lat", "latRange")
	}
	if f.Lon != nil && (*f.Lon < -180 || *f.Lon > 180) {
		e("lon", "lonRange")
	}
	if (f.Lat == nil) != (f.Lon == nil) {
		if f.Lat == nil {
			e("lat", "required")
		} else {
			e("lon", "required")
		}
	}
	limit("area", f.Area, maxArea, true)
	limit("svo", f.SVO, maxSVO, true)
	limit("contacts", f.Contacts, maxContacts, true)
	limit("remarks", f.Remarks, maxRemarks, false)
	if f.Activity == "last_va_emission" && f.LastEmissionAt == nil {
		e("last_emission_at", "required")
	}
	if f.OnsetKind == "time" {
		if f.OnsetAt == nil {
			e("onset_at", "onsetMissing")
		} else if f.OnsetAt.After(now.Add(time.Minute)) {
			e("onset_at", "onsetFuture")
		}
	}
	if f.Activity == "resuspended_va" && f.OnsetKind != "nil" {
		w("onset_kind", "onsetNilOnlyResuspended")
	}
	if f.Activity != "resuspended_va" && eruption && f.OnsetKind == "nil" {
		e("onset_kind", "onsetMissing")
	}
	if slices.Contains([]string{"min", "hr", "day"}, f.DurationKind) {
		v := f.DurationValue
		if v == nil || *v != math.Trunc(*v) || *v <= 0 || *v >= 1000 {
			e("duration_value", "durationValue")
		}
	}
	if !eruption && f.DurationKind != "nil" {
		e("duration_kind", "durationNilNoEruption")
	}
	if f.CloudKind == "height" {
		if !eruption {
			e("cloud_kind", "cloudNeedsEruption")
		}
		switch h := f.CloudHeightM; {
		case h == nil || *h <= 0:
			e("cloud_height_m", "cloudHeightMissing")
		case *h > 40000:
			e("cloud_height_m", "cloudHeightRange")
		case f.CloudRef == "amsl" && f.SourceElevM != nil && *h <= *f.SourceElevM:
			w("cloud_height_m", "cloudBelowSummit")
		}
		if strings.TrimSpace(f.HeightSource) == "" {
			e("height_source", "required")
		}
	}
	if runes(f.HeightSource) > maxHeightSource {
		e("height_source", "tooLong")
	}
	if f.CloudKind != "none" && f.Movement == "no_cloud" {
		e("movement", "required")
	}
	if f.NextKind == "by" {
		if f.NextAt == nil {
			e("next_at", "nextMissing")
		} else if !f.NextAt.After(now) {
			e("next_at", "nextInPast")
		}
	}
	if f.CurrentCode == "red" && !eruption {
		w("current_code", "redWithoutEruption")
	}
	if aftn {
		for _, x := range []struct{ k, v string }{{"volcano_name", f.VolcanoName}, {"area", f.Area}, {"svo", f.SVO}, {"height_source", f.HeightSource}, {"contacts", f.Contacts}, {"remarks", f.Remarks}} {
			if !aftnOK.MatchString(up(x.v)) {
				w(x.k, "aftnChars")
			}
		}
	}
	return out
}

func errorsOf(ps []problem) []problem {
	var out []problem
	for _, p := range ps {
		if p.Level == "error" {
			out = append(out, p)
		}
	}
	return out
}

// numberOf splits 2026/4 into its year and sequence.
func numberOf(s string) (year, seq int, ok bool) {
	y, n, found := strings.Cut(s, "/")
	if !found {
		return 0, 0, false
	}
	var err1, err2 error
	year, err1 = strconv.Atoi(y)
	seq, err2 = strconv.Atoi(n)
	return year, seq, err1 == nil && err2 == nil
}

// nextNumber is one past the highest number the volcano's notices with the same indicator hold that year (tests and
// exercises count apart from operational notices), or past the number carried over from an earlier system.
func nextNumber(all []*Notice, n *Notice, year, carried int) string {
	highest := 0
	if n.StatusIndicator == "" {
		highest = carried
	}
	for _, x := range all {
		if x.ID == n.ID || x.Volcano != n.Volcano || x.Number == nil || x.Status == "draft" || x.StatusIndicator != n.StatusIndicator {
			continue
		}
		if y, seq, ok := numberOf(*x.Number); ok && y == year && seq > highest {
			highest = seq
		}
	}
	return fmt.Sprintf("%d/%d", year, highest+1)
}

// Due is when the next notice is due under the re-issue policy.
type Due struct {
	State  string     `json:"state"`
	DueAt  *time.Time `json:"due_at"`
	Reason *string    `json:"reason"`
}

func intervalOf(code string, p Reissue) time.Duration {
	switch {
	case code == "yellow" && p.YellowDays != nil:
		return time.Duration(*p.YellowDays) * 24 * time.Hour
	case code == "orange" && p.OrangeDays != nil:
		return time.Duration(*p.OrangeDays) * 24 * time.Hour
	case code == "red" && p.RedHours != nil:
		return time.Duration(*p.RedHours) * time.Hour
	}
	return 0
}

// due: a change of colour code always needs a notice (issuing it is how the code changes); between changes the
// policy re-issues per code, more often while an eruption goes on, and by the time a notice promised.
func due(last *Notice, p Reissue, now time.Time) Due {
	if last == nil || last.SentAt == nil {
		return Due{State: "none"}
	}
	sent := *last.SentAt
	type cand struct {
		at     time.Time
		reason string
		span   time.Duration
	}
	var cands []cand
	if iv := intervalOf(last.CurrentCode, p); iv > 0 {
		cands = append(cands, cand{sent.Add(iv), "interval", iv})
	}
	if p.EruptionHours != nil && last.Activity == "eruption_ongoing" {
		iv := time.Duration(*p.EruptionHours) * time.Hour
		cands = append(cands, cand{sent.Add(iv), "eruption", iv})
	}
	if p.HonourNextBy && last.NextKind == "by" && last.NextAt != nil {
		cands = append(cands, cand{*last.NextAt, "next_by", max(time.Hour, last.NextAt.Sub(sent))})
	}
	if len(cands) == 0 {
		return Due{State: "ok"}
	}
	first := cands[0]
	for _, c := range cands[1:] {
		if c.at.Before(first.at) {
			first = c
		}
	}
	warn := min(24*time.Hour, first.span/4)
	state := "ok"
	if !now.Before(first.at) {
		state = "overdue"
	} else if !now.Before(first.at.Add(-warn)) {
		state = "soon"
	}
	at, reason := first.at.UTC(), first.reason
	return Due{State: state, DueAt: &at, Reason: &reason}
}
