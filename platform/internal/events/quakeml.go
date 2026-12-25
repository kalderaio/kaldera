package events

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// QuakeML 1.2 BED export: each event with its origins (the preferred first) and their arrivals, picks with
// polarities (each with its own id, which arrivals refer to), amplitudes, station magnitudes and magnitudes on the
// origin they were computed on, the polarity focal mechanism and the moment tensors. An event without an origin is allowed by QuakeML; its
// station magnitudes, which must name an origin, are then comments on their amplitudes.

// quakemlType maps the observatory's types to QuakeML 1.2 event types; the local code is kept in a description.
var quakemlType = map[string]string{
	"VTA": "earthquake", "VTB": "earthquake", "MP": "earthquake", "LF": "earthquake", "TECT": "earthquake",
	"TELE": "earthquake", "ROCKFALL": "rockslide", "LAHAR": "landslide", "EXPLOSION": "volcanic eruption",
	"SOUND": "acoustic noise", "AUTO": "not reported",
}

var qmlEventTypes = map[string]bool{}

func init() {
	for _, t := range strings.Split("not existing|not reported|earthquake|anthropogenic event|collapse|cavity collapse|"+
		"mine collapse|building collapse|explosion|accidental explosion|chemical explosion|controlled explosion|"+
		"experimental explosion|industrial explosion|mining explosion|quarry blast|road cut|blasting levee|nuclear explosion|"+
		"induced or triggered event|rock burst|reservoir loading|fluid injection|fluid extraction|crash|plane crash|"+
		"train crash|boat crash|other event|atmospheric event|sonic boom|sonic blast|acoustic noise|thunder|avalanche|"+
		"snow avalanche|debris avalanche|hydroacoustic event|ice quake|slide|landslide|rockslide|meteorite|volcanic eruption", "|") {
		qmlEventTypes[t] = true
	}
}

// qmlTypeOf is an event's QuakeML type: an imported event keeps its source's.
func qmlTypeOf(e Event) string {
	if e.Source != nil && qmlEventTypes[e.Source.QuakeMLType] {
		return e.Source.QuakeMLType
	}
	if t := quakemlType[e.Type]; t != "" {
		return t
	}
	return "other event"
}

// QuakeMLOptions narrow what an export includes, as the FDSN event service's parameters do.
type QuakeMLOptions struct {
	PreferredOriginOnly    bool
	PreferredMagnitudeOnly bool
	NoArrivals             bool // without picks, arrivals, amplitudes and station magnitudes
}

type qmlWriter struct {
	b         bytes.Buffer
	authority string
	opt       QuakeMLOptions
}

func (w *qmlWriter) text(s string) {
	_ = xml.EscapeText(&w.b, []byte(s))
}

// el writes <name>value</name>.
func (w *qmlWriter) el(name, value string) {
	fmt.Fprintf(&w.b, "<%s>", name)
	w.text(value)
	fmt.Fprintf(&w.b, "</%s>", name)
}

func (w *qmlWriter) comment(id, text string) {
	fmt.Fprintf(&w.b, `<comment id="%s">`, attr(id))
	w.el("text", text)
	w.b.WriteString("</comment>")
}

// idUnsafe matches what a QuakeML resource identifier's path may not contain (its pattern allows letters, digits
// and -.*()_~'+?=,;#&).
var idUnsafe = regexp.MustCompile(`[^\w\-.*()~'+?=,;#&]+`)

// id is a QuakeML resource identifier. Its path may not contain ":", so a source identifier loses its "FDSN:".
func (w *qmlWriter) id(kind string, parts ...string) string {
	clean := make([]string, len(parts))
	for i, p := range parts {
		clean[i] = idUnsafe.ReplaceAllString(strings.TrimPrefix(p, "FDSN:"), "_")
	}
	return "smi:" + w.authority + "/" + kind + "/" + strings.Join(clean, "/")
}

func qtime(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000000Z") }

func num(v float64) string { return strconv.FormatFloat(v, 'g', 10, 64) }

func (w *qmlWriter) waveformID(sid string) {
	net, sta, loc, cha := sidCodes(sid)
	fmt.Fprintf(&w.b, `<waveformID networkCode="%s" stationCode="%s" locationCode="%s" channelCode="%s"/>`,
		attr(net), attr(sta), attr(loc), attr(cha))
}

func attr(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

// sidCodes splits an FDSN source identifier into SEED codes.
func sidCodes(sid string) (net, sta, loc, cha string) {
	p := strings.Split(strings.TrimPrefix(sid, "FDSN:"), "_")
	if len(p) != 6 {
		return "", sid, "", ""
	}
	return p[0], p[1], p[2], p[3] + p[4] + p[5]
}

// creation writes creationInfo; agency defaults to this catalogue's authority.
func (w *qmlWriter) creation(agency, author string, at time.Time, version int) {
	w.b.WriteString("<creationInfo>")
	w.el("agencyID", orDefault(agency, w.authority))
	if author != "" {
		w.el("author", author)
	}
	w.el("creationTime", qtime(at))
	if version > 0 {
		w.el("version", strconv.Itoa(version))
	}
	w.b.WriteString("</creationInfo>")
}

func qmlStatus(s string) string {
	switch s {
	case "reviewed", "final", "rejected", "confirmed", "preliminary":
		return s
	}
	return "preliminary"
}

func qmlMode(s string) string {
	if s == "manual" {
		return "manual"
	}
	return "automatic"
}

func (w *qmlWriter) pickID(id string) string { return w.id("pick", id) }

func (w *qmlWriter) originID(e Event, o Origin) string { return w.id("origin", e.ID, o.ID) }

func (w *qmlWriter) event(e Event, types map[string]Type, v Volcano) {
	fmt.Fprintf(&w.b, `<event publicID="%s">`, attr(w.id("event", e.ID)))
	w.el("type", qmlTypeOf(e))
	w.el("typeCertainty", e.Certainty)
	name := e.Type
	if t, ok := types[e.Type]; ok {
		name = e.Type + ": " + t.NameEN
	}
	w.b.WriteString("<description>")
	w.el("text", name)
	w.el("type", "earthquake name")
	w.b.WriteString("</description>")
	if v.DisplayName != "" {
		w.b.WriteString("<description>")
		w.el("text", v.DisplayName)
		w.el("type", "region name")
		w.b.WriteString("</description>")
	}
	comment := fmt.Sprintf("kaldera type %s; duration %s s; evaluation %s, %s; method %s", e.Type, num(e.DurationS),
		e.EvaluationMode, e.EvaluationStatus, e.Method)
	if e.EnergyJ != nil {
		comment += fmt.Sprintf("; seismic energy %s J (%s)", num(*e.EnergyJ), e.EnergyMethod)
	}
	if e.Note != "" {
		comment += "; note: " + e.Note
	}
	w.comment(w.id("comment", e.ID, "summary"), comment)
	if c := e.Classification; c != nil {
		w.comment(w.id("comment", e.ID, "classification"), fmt.Sprintf("suggested type %s, confidence %s (%s %s)",
			c.SuggestedType, num(c.Confidence), c.Method, c.Model))
	}
	if d := e.DerivedFrom; d != nil {
		w.comment(w.id("comment", e.ID, "derived"), fmt.Sprintf("derived from event %s version %d of catalogue %s", d.Event, d.Version, d.Catalogue))
	}
	agency := ""
	if s := e.Source; s != nil {
		agency = s.Agency
		w.comment(w.id("comment", e.ID, "source"), fmt.Sprintf("imported from %s, event %s", s.Agency, s.PublicID))
	}

	origins := e.Origins
	if len(origins) == 0 && e.Origin != nil {
		origins = []Origin{*e.Origin}
	}
	if w.opt.PreferredOriginOnly && len(origins) > 1 {
		origins = origins[:1]
	}
	picked := map[string]bool{}
	if !w.opt.NoArrivals {
		for _, p := range e.Picks {
			picked[p.ID] = true
			w.pick(e, p, agency)
		}
		for _, o := range origins {
			for _, a := range o.Arrivals {
				if a.pick != nil && !picked[a.PickID] {
					picked[a.PickID] = true
					w.pick(e, *a.pick, agency)
				}
			}
		}
	}
	oid := ""
	exported := map[string]string{}
	for i, o := range origins {
		id := w.originID(e, o)
		if i == 0 && (o.Preferred || e.Origin != nil) {
			oid = id
		}
		exported[o.ID] = id
		w.origin(e, o, id, picked, agency)
	}
	originOf := func(originID string) string {
		if id, ok := exported[originID]; ok {
			return id
		}
		return oid
	}

	// Station magnitudes, by magnitude type, for the magnitudes' contributions.
	staMags := map[string][]string{}
	staCount := map[string]int{}
	staWeight := map[string]string{}
	if !w.opt.NoArrivals {
		for _, a := range e.Amplitudes {
			aid := w.id("amplitude", e.ID, a.SID, a.Type)
			if a.OriginID != "" {
				aid = w.id("amplitude", e.ID, a.SID, a.Type, a.OriginID)
			}
			smOrigin := originOf(a.OriginID)
			magType, staMag := a.MagnitudeType, a.StationMagnitude
			value, unit := a.Value, a.Unit
			if unit == "um" || unit == "µm" {
				value, unit = a.Value*1e-6, "m"
			}
			if staMag == nil && v.Magnitude.MLDistance == nil && e.Magnitude != nil && e.MagnitudeType == "ML" && unit == "m" && a.Value > 0 {
				ml := math.Round((math.Log10(a.Value)+v.Magnitude.MLConstant)*1000) / 1000
				magType, staMag = "ML", &ml
			}
			fmt.Fprintf(&w.b, `<amplitude publicID="%s">`, attr(aid))
			w.b.WriteString("<genericAmplitude>")
			w.el("value", num(value))
			w.b.WriteString("</genericAmplitude>")
			w.el("type", a.Type)
			w.el("category", "duration")
			if unit == "m" || unit == "s" || unit == "m/s" || unit == "m/(s*s)" || unit == "m*s" || unit == "dimensionless" {
				w.el("unit", unit)
			} else {
				w.el("unit", "other")
			}
			if a.Method != "" {
				w.el("methodID", w.id("method", a.Method))
			}
			if a.PeriodS != nil {
				w.b.WriteString("<period>")
				w.el("value", num(*a.PeriodS))
				w.b.WriteString("</period>")
			}
			if a.SNR != nil {
				w.el("snr", num(*a.SNR))
			}
			w.b.WriteString("<timeWindow>")
			w.el("begin", "0")
			w.el("end", num(a.End.Sub(a.Begin).Seconds()))
			w.el("reference", qtime(a.Begin))
			w.b.WriteString("</timeWindow>")
			w.waveformID(a.SID)
			if magType != "" {
				w.el("magnitudeHint", magType)
			}
			w.el("evaluationMode", qmlMode(a.EvaluationMode))
			staKey := magType + "|" + smOrigin
			if staMag != nil && !a.Excluded {
				staCount[staKey]++
			}
			if staMag != nil && smOrigin == "" {
				w.comment(w.id("comment", e.ID, a.SID, a.Type, magType), fmt.Sprintf("station %s %s (%s)", magType, num(*staMag), e.MagnitudeMethod))
			}
			if a.Excluded {
				w.comment(w.id("comment", e.ID, a.SID, a.Type, "excluded"), "left out of the event magnitude")
			}
			w.creation(agency, orDefault(a.Author, "app:magnitude"), derefTime(e.MeasuredAt, e.UpdatedAt), 0)
			w.b.WriteString("</amplitude>")
			if smOrigin != "" && staMag != nil {
				sid := w.id("stationmagnitude", e.ID, a.SID, magType)
				if a.OriginID != "" {
					sid = w.id("stationmagnitude", e.ID, a.SID, magType, a.OriginID)
				}
				staMags[staKey] = append(staMags[staKey], sid)
				staWeight[sid] = "1"
				if a.Excluded {
					staWeight[sid] = "0"
				}
				fmt.Fprintf(&w.b, `<stationMagnitude publicID="%s">`, attr(sid))
				w.el("originID", smOrigin)
				w.b.WriteString("<mag>")
				w.el("value", num(*staMag))
				w.b.WriteString("</mag>")
				w.el("type", magType)
				w.el("amplitudeID", aid)
				if a.Method != "" {
					w.el("methodID", w.id("method", a.Method))
				}
				w.waveformID(a.SID)
				w.b.WriteString("</stationMagnitude>")
			}
		}
	}

	mags := e.Magnitudes
	isPref := func(m MagnitudeEntry) bool { return m.Type == e.MagnitudeType && m.OriginID == e.MagnitudeOriginID }
	if e.Magnitude != nil && !slices.ContainsFunc(mags, isPref) {
		mags = append([]MagnitudeEntry{{Type: e.MagnitudeType, Value: *e.Magnitude, Method: e.MagnitudeMethod, OriginID: e.MagnitudeOriginID}}, mags...)
	}
	preferred := ""
	for _, m := range mags {
		isPreferred := e.Magnitude != nil && isPref(m) && preferred == ""
		if w.opt.PreferredMagnitudeOnly && !isPreferred {
			continue
		}
		mid := w.id("magnitude", e.ID, m.Type)
		if m.OriginID != "" {
			mid = w.id("magnitude", e.ID, m.Type, m.EvaluationMode, m.OriginID)
		}
		if isPreferred {
			mid, preferred, m.Value = w.id("magnitude", e.ID), w.id("magnitude", e.ID), *e.Magnitude
		}
		fmt.Fprintf(&w.b, `<magnitude publicID="%s">`, attr(mid))
		w.b.WriteString("<mag>")
		w.el("value", num(m.Value))
		if m.Uncertainty != nil {
			w.el("uncertainty", num(*m.Uncertainty))
		}
		w.b.WriteString("</mag>")
		w.el("type", m.Type)
		if o := originOf(m.OriginID); o != "" {
			w.el("originID", o)
		}
		if m.Method != "" {
			w.el("methodID", w.id("method", m.Method))
		}
		count := m.StationCount
		if count == 0 {
			count = staCount[m.Type+"|"+originOf(m.OriginID)]
		}
		w.el("stationCount", strconv.Itoa(count))
		w.el("evaluationMode", qmlMode(m.EvaluationMode))
		if m.EvaluationMode == "manual" {
			w.el("evaluationStatus", qmlStatus(e.EvaluationStatus))
		} else {
			w.el("evaluationStatus", "preliminary")
		}
		for _, s := range staMags[m.Type+"|"+originOf(m.OriginID)] {
			w.b.WriteString("<stationMagnitudeContribution>")
			w.el("stationMagnitudeID", s)
			w.el("weight", staWeight[s])
			w.b.WriteString("</stationMagnitudeContribution>")
		}
		author := "app:magnitude"
		if m.EvaluationMode == "manual" || e.Source != nil {
			author = e.Author
		}
		w.creation(agency, author, derefTime(e.MeasuredAt, e.UpdatedAt), 0)
		w.b.WriteString("</magnitude>")
	}
	prefFM := ""
	for _, mt := range e.MomentTensors {
		if d := originOf(mt.OriginID); d != "" {
			id := w.momentTensor(e, mt, d, agency)
			if mt.ID == e.PreferredMomentTensorID {
				prefFM = id
			}
		}
	}
	if f := e.FocalMechanism; f != nil {
		id := w.focalMechanism(e, *f, origins, agency)
		if prefFM == "" {
			prefFM = id
		}
	}
	if prefFM != "" {
		w.el("preferredFocalMechanismID", prefFM)
	}
	if preferred != "" {
		w.el("preferredMagnitudeID", preferred)
	}
	if oid != "" {
		w.el("preferredOriginID", oid)
	}
	w.creation(agency, e.Author, e.CreatedAt, e.Version)
	w.b.WriteString("</event>")
}

// focalMechanism writes the analyst's mechanism with both nodal planes, triggered by the origin its takeoff angles
// came from when that origin is exported, and names it the preferred one.
func (w *qmlWriter) focalMechanism(e Event, f FocalMechanism, origins []Origin, agency string) string {
	id := w.id("focalmechanism", e.ID)
	fmt.Fprintf(&w.b, `<focalMechanism publicID="%s">`, attr(id))
	for i, o := range origins {
		if o.Method == f.OriginMethod || (f.OriginMethod == "" && i == 0) {
			w.el("triggeringOriginID", w.originID(e, o))
			break
		}
	}
	if f.PreferredPlane > 0 {
		fmt.Fprintf(&w.b, `<nodalPlanes preferredPlane="%d">`, f.PreferredPlane)
	} else {
		w.b.WriteString("<nodalPlanes>")
	}
	for i, p := range []NodalPlane{f.NodalPlane1, f.NodalPlane2} {
		fmt.Fprintf(&w.b, "<nodalPlane%d>", i+1)
		var u string
		if f.PlaneUncertaintyDeg != nil {
			u = num(*f.PlaneUncertaintyDeg)
		}
		for _, q := range []struct {
			name string
			v    float64
		}{{"strike", p.Strike}, {"dip", p.Dip}, {"rake", p.Rake}} {
			w.b.WriteString("<" + q.name + ">")
			w.el("value", num(q.v))
			if u != "" {
				w.el("uncertainty", u)
			}
			w.b.WriteString("</" + q.name + ">")
		}
		fmt.Fprintf(&w.b, "</nodalPlane%d>", i+1)
	}
	w.b.WriteString("</nodalPlanes>")
	if f.AzimuthalGapDeg != nil {
		w.el("azimuthalGap", num(*f.AzimuthalGapDeg))
	}
	w.el("stationPolarityCount", strconv.Itoa(f.StationPolarityCount))
	w.el("misfit", num(f.Misfit))
	if f.StationDistributionRatio != nil {
		w.el("stationDistributionRatio", num(*f.StationDistributionRatio))
	}
	w.el("methodID", w.id("method", f.Method))
	w.el("evaluationMode", qmlMode(f.EvaluationMode))
	w.el("evaluationStatus", qmlStatus(e.EvaluationStatus))
	// QuakeML's principal axes need lengths, which first motions do not give.
	var note []string
	if f.Quality != "" {
		note = append(note, "quality "+f.Quality)
	}
	if f.PAxis != nil && f.TAxis != nil {
		note = append(note, fmt.Sprintf("P axis trend %s plunge %s, T axis trend %s plunge %s", num(f.PAxis.Trend),
			num(f.PAxis.Plunge), num(f.TAxis.Trend), num(f.TAxis.Plunge)))
	}
	if len(note) > 0 {
		w.comment(w.id("comment", e.ID, "focalmechanism"), strings.Join(note, "; "))
	}
	w.creation(agency, f.Author, f.CreatedAt, 0)
	w.b.WriteString("</focalMechanism>")
	return id
}

var qmlInversionType = map[string]string{"full": "general", "deviatoric": "zero trace", "double_couple": "double couple"}

func (w *qmlWriter) realQ(name string, v float64, u *float64) {
	w.b.WriteString("<" + name + ">")
	w.el("value", num(v))
	if u != nil {
		w.el("uncertainty", num(*u))
	}
	w.b.WriteString("</" + name + ">")
}

func (w *qmlWriter) axis(name string, a *PrincipalAxis) {
	w.b.WriteString("<" + name + ">")
	w.realQ("azimuth", a.Trend, nil)
	w.realQ("plunge", a.Plunge, nil)
	w.realQ("length", a.Length, nil)
	w.b.WriteString("</" + name + ">")
}

// momentTensor writes a focal mechanism holding a moment tensor derived from origin derived, and returns its id.
func (w *qmlWriter) momentTensor(e Event, m MomentTensor, derived, agency string) string {
	id := w.id("focalmechanism", e.ID, m.ID)
	fmt.Fprintf(&w.b, `<focalMechanism publicID="%s">`, attr(id))
	fmt.Fprintf(&w.b, `<momentTensor publicID="%s">`, attr(w.id("momenttensor", e.ID, m.ID)))
	comps := map[rune]int{}
	stations := map[string]bool{}
	for _, s := range m.Stations {
		stations[s.SID] = true
		for _, c := range s.Components {
			comps[c]++
		}
	}
	w.b.WriteString("<dataUsed>")
	w.el("waveType", "combined")
	w.el("stationCount", strconv.Itoa(len(stations)))
	n := 0
	for _, c := range comps {
		n += c
	}
	w.el("componentCount", strconv.Itoa(n))
	if m.BandHz[0] > 0 && m.BandHz[1] > 0 {
		w.el("shortestPeriod", num(1/m.BandHz[1]))
		w.el("longestPeriod", num(1/m.BandHz[0]))
	}
	w.b.WriteString("</dataUsed>")
	if m.Uncertainty != nil && m.Uncertainty.Mw != nil {
		w.comment(w.id("comment", e.ID, m.ID, "mw"), fmt.Sprintf("Mw %s ± %s", num(m.Mw), num(*m.Uncertainty.Mw)))
	} else {
		w.comment(w.id("comment", e.ID, m.ID, "mw"), "Mw "+num(m.Mw))
	}
	w.el("derivedOriginID", derived)
	var u0 *float64
	if m.Uncertainty != nil && len(m.Uncertainty.Components) == 6 {
		u0 = &m.Uncertainty.Components[0]
	}
	w.realQ("scalarMoment", m.ScalarMomentNm, nil)
	w.b.WriteString("<tensor>")
	vals := []float64{m.Tensor.Mrr, m.Tensor.Mtt, m.Tensor.Mpp, m.Tensor.Mrt, m.Tensor.Mrp, m.Tensor.Mtp}
	for i, name := range []string{"Mrr", "Mtt", "Mpp", "Mrt", "Mrp", "Mtp"} {
		var u *float64
		if u0 != nil {
			v := m.Uncertainty.Components[i] * m.Scale
			u = &v
		}
		w.realQ(name, vals[i]*m.Scale, u)
	}
	w.b.WriteString("</tensor>")
	w.el("varianceReduction", num(m.VarianceReduction))
	w.el("doubleCouple", num(m.DoubleCouple))
	w.el("clvd", num(m.CLVD))
	w.el("iso", num(m.ISO))
	if m.GreensFunctionModel != "" {
		w.el("greensFunctionID", w.id("greensfunction", m.GreensFunctionModel))
	}
	w.b.WriteString("<sourceTimeFunction>")
	w.el("type", m.SourceTimeFunction.Type)
	w.el("duration", num(m.SourceTimeFunction.DurationS))
	if m.SourceTimeFunction.RiseTimeS != nil {
		w.el("riseTime", num(*m.SourceTimeFunction.RiseTimeS))
	}
	w.b.WriteString("</sourceTimeFunction>")
	w.el("methodID", w.id("method", m.Method))
	w.el("inversionType", qmlInversionType[m.InversionType])
	w.creation(agency, m.Author, m.CreatedAt, 0)
	w.b.WriteString("</momentTensor>")
	w.el("triggeringOriginID", derived)
	w.b.WriteString("<nodalPlanes>")
	for i, p := range []NodalPlane{m.NodalPlane1, m.NodalPlane2} {
		fmt.Fprintf(&w.b, "<nodalPlane%d>", i+1)
		w.realQ("strike", p.Strike, nil)
		w.realQ("dip", p.Dip, nil)
		w.realQ("rake", p.Rake, nil)
		fmt.Fprintf(&w.b, "</nodalPlane%d>", i+1)
	}
	w.b.WriteString("</nodalPlanes>")
	if m.TAxis != nil && m.PAxis != nil {
		w.b.WriteString("<principalAxes>")
		w.axis("tAxis", m.TAxis)
		w.axis("pAxis", m.PAxis)
		if m.NAxis != nil {
			w.axis("nAxis", m.NAxis)
		}
		w.b.WriteString("</principalAxes>")
	}
	w.el("misfit", num(m.Misfit))
	w.el("methodID", w.id("method", m.Method))
	w.el("evaluationMode", qmlMode(m.EvaluationMode))
	w.el("evaluationStatus", qmlStatus(m.EvaluationStatus))
	w.creation(agency, m.Author, m.CreatedAt, 0)
	w.b.WriteString("</focalMechanism>")
	return id
}

func (w *qmlWriter) pick(e Event, p Pick, agency string) {
	fmt.Fprintf(&w.b, `<pick publicID="%s">`, attr(w.pickID(p.ID)))
	w.b.WriteString("<time>")
	w.el("value", qtime(p.Time))
	if p.UncertaintyS != nil {
		w.el("uncertainty", num(*p.UncertaintyS))
	}
	w.b.WriteString("</time>")
	w.waveformID(p.SID)
	if p.Method != "" {
		w.el("methodID", w.id("method", p.Method))
	}
	if p.Onset != "" {
		w.el("onset", p.Onset)
	}
	switch p.Polarity {
	case "up":
		w.el("polarity", "positive")
	case "down":
		w.el("polarity", "negative")
	case "uncertain":
		w.el("polarity", "undecidable")
	}
	w.el("evaluationMode", qmlMode(p.Mode))
	w.el("evaluationStatus", qmlStatus(e.EvaluationStatus))
	w.el("phaseHint", map[string]string{"P": "P", "S": "S", "end": "END"}[p.Phase])
	if p.Probability != nil { // QuakeML 1.2 has no element for it
		w.comment(w.id("comment", p.ID, "probability"), "probability "+num(*p.Probability))
	}
	w.creation(agency, p.Author, e.UpdatedAt, 0)
	w.b.WriteString("</pick>")
}

const kmPerDeg = 111.195

// origin writes a QuakeML origin: depth in metres below sea level, the uncertainty ellipse, quality, and arrivals
// referring to the event's picks.
func (w *qmlWriter) origin(e Event, o Origin, oid string, picked map[string]bool, agency string) {
	fmt.Fprintf(&w.b, `<origin publicID="%s">`, attr(oid))
	w.b.WriteString("<time>")
	w.el("value", qtime(o.Time))
	if o.TimeUncertaintyS != nil {
		w.el("uncertainty", num(*o.TimeUncertaintyS))
	}
	w.b.WriteString("</time>")
	w.b.WriteString("<latitude>")
	w.el("value", num(o.Latitude))
	w.b.WriteString("</latitude><longitude>")
	w.el("value", num(o.Longitude))
	w.b.WriteString("</longitude><depth>")
	w.el("value", num(math.Round(o.DepthKm*1000)))
	if o.DepthUncertaintyKm != nil {
		w.el("uncertainty", num(math.Round(*o.DepthUncertaintyKm*1000)))
	}
	w.b.WriteString("</depth>")
	w.el("depthType", o.DepthType)
	w.el("methodID", w.id("method", o.Method))
	if o.EarthModel != "" {
		w.el("earthModelID", w.id("earthmodel", o.EarthModel))
	}
	var arrivals []Arrival
	stations, used := map[string]bool{}, map[string]bool{}
	var dists []float64
	for _, a := range o.Arrivals {
		if !picked[a.PickID] {
			continue // an arrival must refer to a pick in the document
		}
		arrivals = append(arrivals, a)
		stations[stationOf(a.SID)] = true
		if a.Weight > 0 {
			used[stationOf(a.SID)] = true
		}
		dists = append(dists, a.DistanceKm/kmPerDeg)
	}
	w.b.WriteString("<quality>")
	if len(arrivals) > 0 {
		w.el("associatedPhaseCount", strconv.Itoa(len(arrivals)))
	}
	w.el("usedPhaseCount", strconv.Itoa(o.UsedPhaseCount))
	if len(stations) > 0 {
		w.el("associatedStationCount", strconv.Itoa(len(stations)))
	}
	w.el("usedStationCount", strconv.Itoa(o.UsedStationCount))
	if o.RMSS != nil {
		w.el("standardError", num(*o.RMSS))
	}
	if o.AzimuthalGapDeg != nil {
		w.el("azimuthalGap", num(*o.AzimuthalGapDeg))
	}
	if len(dists) > 0 {
		slices.Sort(dists)
		w.el("maximumDistance", num(dists[len(dists)-1]))
	}
	if o.MinDistanceKm != nil {
		w.el("minimumDistance", num(*o.MinDistanceKm/kmPerDeg))
	}
	if len(dists) > 0 {
		w.el("medianDistance", num(median(dists)))
	}
	w.b.WriteString("</quality>")
	if o.SemiMajorKm != nil && o.SemiMinorKm != nil {
		w.b.WriteString("<originUncertainty>")
		w.el("minHorizontalUncertainty", num(math.Round(*o.SemiMinorKm*1000)))
		w.el("maxHorizontalUncertainty", num(math.Round(*o.SemiMajorKm*1000)))
		if o.AzimuthDeg != nil {
			w.el("azimuthMaxHorizontalUncertainty", num(*o.AzimuthDeg))
		}
		w.el("preferredDescription", "uncertainty ellipse")
		w.b.WriteString("</originUncertainty>")
	}
	w.el("evaluationMode", qmlMode(o.EvaluationMode))
	w.el("evaluationStatus", qmlStatus(o.EvaluationStatus))
	for _, a := range arrivals {
		fmt.Fprintf(&w.b, `<arrival publicID="%s">`, attr(w.id("arrival", o.ID, a.PickID)))
		w.el("pickID", w.pickID(a.PickID))
		w.el("phase", a.Phase)
		w.el("azimuth", num(a.AzimuthDeg))
		w.el("distance", num(a.DistanceKm/kmPerDeg))
		w.el("timeResidual", num(a.ResidualS))
		w.el("timeWeight", num(a.Weight))
		w.b.WriteString("</arrival>")
	}
	w.creation(agency, o.Author, o.CreatedAt, 0)
	w.b.WriteString("</origin>")
}

func derefTime(t *time.Time, def time.Time) time.Time {
	if t != nil {
		return *t
	}
	return def
}

// QuakeML renders events as one QuakeML 1.2 document; volcanoes give each event's region name and magnitude
// settings, and scope names the document.
func QuakeML(evs []Event, types []Type, volcanoes map[string]Volcano, scope, authority string, now time.Time, opt QuakeMLOptions) []byte {
	w := &qmlWriter{authority: authority, opt: opt}
	tm := map[string]Type{}
	for _, t := range types {
		tm[t.Code] = t
	}
	w.b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n")
	w.b.WriteString(`<q:quakeml xmlns:q="http://quakeml.org/xmlns/quakeml/1.2" xmlns="http://quakeml.org/xmlns/bed/1.2">`)
	fmt.Fprintf(&w.b, `<eventParameters publicID="%s">`, attr(w.id("eventParameters", scope, now.UTC().Format("20060102T150405Z"))))
	for _, e := range evs {
		w.event(e, tm, volcanoes[e.Volcano])
	}
	w.creation("", "", now, 0)
	w.b.WriteString("</eventParameters></q:quakeml>\n")
	return w.b.Bytes()
}

func (a *API) writeQuakeML(w http.ResponseWriter, r *http.Request, evs []Event, v Volcano, filename string) {
	types, err := a.Store.Types(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	body := QuakeML(evs, types, a.cfg().byID(), v.ID, a.QuakeMLAuthority, time.Now(), QuakeMLOptions{})
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func (a *API) quakemlOne(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	e, _, _, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventGet)
	if err == nil && e.DeletedAt != nil {
		err = ErrNotFound
	}
	if err != nil {
		fail(w, err)
		return
	}
	v, err := a.volcano(e.Volcano)
	if err != nil {
		fail(w, err)
		return
	}
	a.writeQuakeML(w, r, []Event{e}, v, "event-"+e.ID+".xml")
}

// quakemlList exports a selection (the same filters as GET /v1/events), at most 20 000 events.
func (a *API) quakemlList(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	q := r.URL.Query()
	c, _, err := a.permit(r.Context(), t, q.Get("catalogue"), permCatalogueGet)
	if err != nil {
		fail(w, err)
		return
	}
	v, err := a.volcano(q.Get("volcano"))
	if err != nil {
		fail(w, err)
		return
	}
	end, err := timeParam(q.Get("end"), time.Now().UTC())
	if err != nil {
		fail(w, err)
		return
	}
	start, err := timeParam(q.Get("start"), end.AddDate(0, 0, -7))
	if err != nil {
		fail(w, err)
		return
	}
	query := Query{Catalogue: c.ID, Volcano: v.ID, Start: start, End: end, Types: list(q.Get("type")), Statuses: list(q.Get("status")),
		Mode: q.Get("mode"), Limit: 1000}
	var all []Event
	for {
		evs, next, err := a.Store.List(r.Context(), query)
		if err != nil {
			fail(w, err)
			return
		}
		all = append(all, evs...)
		if next == "" {
			break
		}
		if len(all) >= 20_000 {
			fail(w, invalid("more than 20 000 events; narrow the selection"))
			return
		}
		query.Before = next
	}
	// Oldest first, as catalogues are read.
	for i, j := 0, len(all)-1; i < j; i, j = i+1, j-1 {
		all[i], all[j] = all[j], all[i]
	}
	a.writeQuakeML(w, r, all, v, fmt.Sprintf("%s-%s-%s.xml", v.ID, start.UTC().Format("20060102"), end.UTC().Format("20060102")))
}
