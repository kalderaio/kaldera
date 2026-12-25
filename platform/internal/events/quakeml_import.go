package events

// Reading QuakeML 1.2 BED documents from other catalogues: each event's picks and origins with their arrivals (the
// preferred origin stays preferred), its magnitudes on their origins (the preferred first), and its focal mechanisms
// (the first without a moment tensor as the polarity mechanism, every moment tensor).

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"math"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
)

type qmlValue struct {
	Value       *float64 `xml:"value"`
	Uncertainty *float64 `xml:"uncertainty"`
}

type qmlTimeValue struct {
	Value       string   `xml:"value"`
	Uncertainty *float64 `xml:"uncertainty"`
}

type qmlCreation struct {
	AgencyID     string `xml:"agencyID"`
	Author       string `xml:"author"`
	CreationTime string `xml:"creationTime"`
}

type qmlWaveform struct {
	Net string `xml:"networkCode,attr"`
	Sta string `xml:"stationCode,attr"`
	Loc string `xml:"locationCode,attr"`
	Cha string `xml:"channelCode,attr"`
}

type qmlPick struct {
	PublicID string       `xml:"publicID,attr"`
	Time     qmlTimeValue `xml:"time"`
	Waveform qmlWaveform  `xml:"waveformID"`
	Onset    string       `xml:"onset"`
	Polarity string       `xml:"polarity"`
	Mode     string       `xml:"evaluationMode"`
	Phase    string       `xml:"phaseHint"`
	Creation qmlCreation  `xml:"creationInfo"`
}

type qmlArrival struct {
	PickID   string   `xml:"pickID"`
	Phase    string   `xml:"phase"`
	Azimuth  *float64 `xml:"azimuth"`
	Distance *float64 `xml:"distance"`
	Residual *float64 `xml:"timeResidual"`
	Weight   *float64 `xml:"timeWeight"`
}

type qmlOrigin struct {
	PublicID  string       `xml:"publicID,attr"`
	Time      qmlTimeValue `xml:"time"`
	Latitude  qmlValue     `xml:"latitude"`
	Longitude qmlValue     `xml:"longitude"`
	Depth     qmlValue     `xml:"depth"`
	DepthType string       `xml:"depthType"`
	MethodID  string       `xml:"methodID"`
	Model     string       `xml:"earthModelID"`
	Quality   struct {
		UsedPhases   *int     `xml:"usedPhaseCount"`
		UsedStations *int     `xml:"usedStationCount"`
		StdError     *float64 `xml:"standardError"`
		Gap          *float64 `xml:"azimuthalGap"`
		MinDistance  *float64 `xml:"minimumDistance"`
	} `xml:"quality"`
	Uncertainty struct {
		Horizontal *float64 `xml:"horizontalUncertainty"`
		Min        *float64 `xml:"minHorizontalUncertainty"`
		Max        *float64 `xml:"maxHorizontalUncertainty"`
		Azimuth    *float64 `xml:"azimuthMaxHorizontalUncertainty"`
	} `xml:"originUncertainty"`
	Mode     string       `xml:"evaluationMode"`
	Status   string       `xml:"evaluationStatus"`
	Arrivals []qmlArrival `xml:"arrival"`
	Creation qmlCreation  `xml:"creationInfo"`
}

type qmlMagnitude struct {
	PublicID     string      `xml:"publicID,attr"`
	Mag          qmlValue    `xml:"mag"`
	Type         string      `xml:"type"`
	MethodID     string      `xml:"methodID"`
	OriginID     string      `xml:"originID"`
	StationCount *int        `xml:"stationCount"`
	Mode         string      `xml:"evaluationMode"`
	Creation     qmlCreation `xml:"creationInfo"`
}

type qmlPlane struct {
	Strike qmlValue `xml:"strike"`
	Dip    qmlValue `xml:"dip"`
	Rake   qmlValue `xml:"rake"`
}

type qmlAxis struct {
	Azimuth qmlValue `xml:"azimuth"`
	Plunge  qmlValue `xml:"plunge"`
	Length  qmlValue `xml:"length"`
}

type qmlMomentTensor struct {
	DerivedOrigin string   `xml:"derivedOriginID"`
	ScalarMoment  qmlValue `xml:"scalarMoment"`
	Tensor        struct {
		Mrr qmlValue `xml:"Mrr"`
		Mtt qmlValue `xml:"Mtt"`
		Mpp qmlValue `xml:"Mpp"`
		Mrt qmlValue `xml:"Mrt"`
		Mrp qmlValue `xml:"Mrp"`
		Mtp qmlValue `xml:"Mtp"`
	} `xml:"tensor"`
	VarianceReduction *float64 `xml:"varianceReduction"`
	DoubleCouple      *float64 `xml:"doubleCouple"`
	CLVD              *float64 `xml:"clvd"`
	ISO               *float64 `xml:"iso"`
	GreensFunctionID  string   `xml:"greensFunctionID"`
	STF               struct {
		Type     string   `xml:"type"`
		Duration *float64 `xml:"duration"`
		RiseTime *float64 `xml:"riseTime"`
	} `xml:"sourceTimeFunction"`
	DataUsed []struct {
		ShortestPeriod *float64 `xml:"shortestPeriod"`
		LongestPeriod  *float64 `xml:"longestPeriod"`
	} `xml:"dataUsed"`
	MethodID      string `xml:"methodID"`
	InversionType string `xml:"inversionType"`
}

type qmlFocalMechanism struct {
	PublicID    string `xml:"publicID,attr"`
	Triggering  string `xml:"triggeringOriginID"`
	NodalPlanes struct {
		Preferred int      `xml:"preferredPlane,attr"`
		NP1       qmlPlane `xml:"nodalPlane1"`
		NP2       qmlPlane `xml:"nodalPlane2"`
	} `xml:"nodalPlanes"`
	Axes struct {
		T *qmlAxis `xml:"tAxis"`
		P *qmlAxis `xml:"pAxis"`
		N *qmlAxis `xml:"nAxis"`
	} `xml:"principalAxes"`
	AzimuthalGap         *float64         `xml:"azimuthalGap"`
	StationPolarityCount *int             `xml:"stationPolarityCount"`
	Misfit               *float64         `xml:"misfit"`
	StationRatio         *float64         `xml:"stationDistributionRatio"`
	MethodID             string           `xml:"methodID"`
	MomentTensor         *qmlMomentTensor `xml:"momentTensor"`
	Mode                 string           `xml:"evaluationMode"`
	Status               string           `xml:"evaluationStatus"`
	Creation             qmlCreation      `xml:"creationInfo"`
}

type qmlEvent struct {
	PublicID     string `xml:"publicID,attr"`
	Type         string `xml:"type"`
	Certainty    string `xml:"typeCertainty"`
	Descriptions []struct {
		Text string `xml:"text"`
		Type string `xml:"type"`
	} `xml:"description"`
	Comments   []string            `xml:"comment>text"`
	Picks      []qmlPick           `xml:"pick"`
	Origins    []qmlOrigin         `xml:"origin"`
	Magnitudes []qmlMagnitude      `xml:"magnitude"`
	Mechanisms []qmlFocalMechanism `xml:"focalMechanism"`
	PrefOrigin string              `xml:"preferredOriginID"`
	PrefMag    string              `xml:"preferredMagnitudeID"`
	Creation   qmlCreation         `xml:"creationInfo"`
}

// maxImport bounds one import.
const maxImport = 20_000

// parseQuakeML reads the events of a QuakeML 1.2 document.
func parseQuakeML(r io.Reader) ([]qmlEvent, error) {
	dec := xml.NewDecoder(r)
	var out []qmlEvent
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, invalid("QuakeML: %v", err)
		}
		se, ok := tok.(xml.StartElement)
		if !ok || se.Name.Local != "event" {
			continue
		}
		var e qmlEvent
		if err := dec.DecodeElement(&e, &se); err != nil {
			return nil, invalid("QuakeML event %d: %v", len(out)+1, err)
		}
		if len(out) == maxImport {
			return nil, invalid("more than %d events; narrow the selection", maxImport)
		}
		out = append(out, e)
	}
	return out, nil
}

// isQuakeML reports whether the document's root is a QuakeML 1.2 element.
func isQuakeML(b []byte) bool {
	dec := xml.NewDecoder(bytes.NewReader(b))
	for {
		tok, err := dec.Token()
		if err != nil {
			return false
		}
		if se, ok := tok.(xml.StartElement); ok {
			return se.Name.Local == "quakeml" || se.Name.Local == "eventParameters"
		}
	}
}

func qmlParseTime(s string) (time.Time, error) {
	s = strings.TrimSpace(s)
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05.999999999", "2006-01-02T15:04:05.999999999Z0700"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("bad time %q", s)
}

// phaseOf maps a phase name to the catalogue's P or S ("Pg", "Pn" and "P" are P).
func phaseOf(s string) string {
	switch {
	case strings.HasPrefix(s, "P"):
		return "P"
	case strings.HasPrefix(s, "S"):
		return "S"
	}
	return ""
}

var importSID = regexp.MustCompile(`^FDSN:[A-Z0-9]{1,8}_[A-Z0-9]{1,8}_[A-Z0-9]{0,8}_[A-Z0-9]_[A-Z0-9]_[A-Z0-9]$`)

func sidOf(w qmlWaveform) string {
	if w.Net == "" || w.Sta == "" || len(w.Cha) != 3 {
		return ""
	}
	sid := fmt.Sprintf("FDSN:%s_%s_%s_%c_%c_%c", w.Net, w.Sta, w.Loc, w.Cha[0], w.Cha[1], w.Cha[2])
	if !importSID.MatchString(sid) {
		return ""
	}
	return sid
}

func clip(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

func orDefault(s, def string) string {
	if s == "" {
		return def
	}
	return s
}

// shortID is the last path segment of a resource identifier, for a method name.
func shortID(id string) string {
	if i := strings.LastIndexAny(id, "/#"); i >= 0 {
		id = id[i+1:]
	}
	return idUnsafe.ReplaceAllString(id, "_")
}

// toEvent converts an incoming event into the catalogue's form for volcano, typed localType. The event is not
// yet stored: it has no id.
func (q qmlEvent) toEvent(volcano, localType, agency string) (Event, error) {
	e := Event{Volcano: volcano, Type: localType, Certainty: "known", EvaluationMode: "manual", EvaluationStatus: "reviewed",
		Picks: []Pick{}, Amplitudes: []Amplitude{}, Origins: []Origin{}, Magnitudes: []MagnitudeEntry{}}
	if q.PublicID == "" {
		return e, invalid("an event without a publicID")
	}
	if q.Certainty == "suspected" {
		e.Certainty = "suspected"
	}
	if len(q.PublicID) > 500 {
		return e, invalid("event %.40s…: publicID longer than 500 characters", q.PublicID)
	}
	ag := clip(orDefault(q.Creation.AgencyID, agency), 64)
	q.Creation.Author = clip(q.Creation.Author, 200)
	e.Source = &Source{Agency: ag, PublicID: q.PublicID, Author: q.Creation.Author, QuakeMLType: "other event"}
	if qmlEventTypes[q.Type] {
		e.Source.QuakeMLType = q.Type
	}
	e.Author = orDefault(q.Creation.Author, ag)
	e.Method = "quakeml-import"
	var notes []string
	for _, d := range q.Descriptions {
		if d.Text != "" {
			notes = append(notes, d.Text)
		}
	}
	e.Note = strings.Join(notes, "; ")
	if len(e.Note) > maxNote {
		e.Note = e.Note[:maxNote]
	}

	var prefO *qmlOrigin
	for i := range q.Origins {
		if q.Origins[i].PublicID == q.PrefOrigin || (prefO == nil && q.PrefOrigin == "") {
			prefO = &q.Origins[i]
		}
	}
	if prefO == nil && len(q.Origins) > 0 {
		prefO = &q.Origins[0]
	}
	if prefO == nil {
		return e, invalid("event %s has no origin", q.PublicID)
	}
	if s := qmlStatus(prefO.Status); prefO.Status != "" {
		e.EvaluationStatus = s
	}

	// Picks get ids derived from their public ids, so importing the document again finds them.
	picks := map[string]Pick{}
	for _, p := range q.Picks {
		sid, phase := sidOf(p.Waveform), phaseOf(p.Phase)
		t, err := qmlParseTime(p.Time.Value)
		if sid == "" || phase == "" || err != nil || p.PublicID == "" {
			continue
		}
		if _, dup := picks[p.PublicID]; dup {
			continue
		}
		pk := Pick{ID: importedID("pick", ag, p.PublicID), SID: sid, Phase: phase, Time: t, UncertaintyS: p.Time.Uncertainty,
			Mode: orDefault(p.Mode, "manual"), Author: clip(orDefault(p.Creation.Author, ag), 200), Method: "quakeml-import"}
		if pk.Mode != "manual" && pk.Mode != "automatic" {
			pk.Mode = "manual"
		}
		switch p.Polarity {
		case "positive":
			pk.Polarity = "up"
		case "negative":
			pk.Polarity = "down"
		case "undecidable":
			pk.Polarity = "uncertain"
		}
		if p.Onset == "impulsive" || p.Onset == "emergent" {
			pk.Onset = p.Onset
		}
		picks[p.PublicID] = pk
	}

	originIDs := map[string]string{}
	for i := range q.Origins {
		o := &q.Origins[i]
		origin, err := o.toOrigin(ag, picks)
		if err != nil {
			if o == prefO {
				return e, invalid("event %s: %v", q.PublicID, err)
			}
			continue
		}
		origin.ID = importedID("origin", ag, orDefault(o.PublicID, fmt.Sprint(i)))
		originIDs[o.PublicID] = origin.ID
		if o == prefO {
			origin.Preferred = true
			e.Time, e.EvaluationMode = origin.Time, origin.EvaluationMode
			e.PreferredOriginID = origin.ID
			e.Origins = append([]Origin{origin}, e.Origins...)
		} else {
			e.Origins = append(e.Origins, origin)
		}
	}
	if len(e.Origins) > 10 {
		e.Origins = e.Origins[:10]
	}
	o0 := e.Origins[0]
	e.Origin = &o0

	// The event links one pick per stream and phase, the preferred origin's first; the others stay records its
	// other origins' arrivals refer to.
	inEvent := map[string]bool{}
	var rest []Pick
	add := func(pk Pick) {
		if inEvent[pk.SID+"/"+pk.Phase] || len(e.Picks) == maxPicks {
			rest = append(rest, pk)
			return
		}
		inEvent[pk.SID+"/"+pk.Phase] = true
		e.Picks = append(e.Picks, pk)
	}
	done := map[string]bool{}
	for _, a := range o0.Arrivals {
		for _, pk := range picks {
			if pk.ID == a.PickID && !done[pk.ID] {
				done[pk.ID] = true
				add(pk)
			}
		}
	}
	var others []Pick
	for _, pk := range picks {
		if !done[pk.ID] {
			others = append(others, pk)
		}
	}
	sortPicks(others)
	for _, pk := range others {
		add(pk)
	}
	sortPicks(e.Picks)
	e.extraPicks = rest
	if len(e.Picks) > 0 {
		e.FirstStation = stationOf(e.Picks[0].SID)
	}

	var pref *MagnitudeEntry
	for _, m := range q.Magnitudes {
		if m.Mag.Value == nil || m.Type == "" || len(e.Magnitudes) == maxMagnitudes {
			continue
		}
		me := MagnitudeEntry{Type: m.Type, Value: *m.Mag.Value, Uncertainty: m.Mag.Uncertainty, EvaluationMode: orDefault(m.Mode, "manual"),
			OriginID: originIDs[m.OriginID]}
		if m.OriginID == "" {
			me.OriginID = e.PreferredOriginID
		}
		if m.MethodID != "" {
			me.Method = shortID(m.MethodID)
		} else {
			me.Method = ag
		}
		if m.StationCount != nil {
			me.StationCount = *m.StationCount
		}
		if m.PublicID == q.PrefMag && pref == nil {
			e.Magnitudes = append([]MagnitudeEntry{me}, e.Magnitudes...)
			pref = &e.Magnitudes[0]
			continue
		}
		e.Magnitudes = append(e.Magnitudes, me)
	}
	if len(e.Magnitudes) > 0 {
		m := e.Magnitudes[0]
		e.Magnitude, e.MagnitudeType, e.MagnitudeMethod, e.MagnitudeOriginID = &m.Value, m.Type, m.Method, m.OriginID
	}
	e.MomentTensors = []MomentTensor{}
	for _, f := range q.Mechanisms {
		if f.MomentTensor != nil {
			if mt, ok := f.momentTensor(ag, originIDs); ok && len(e.MomentTensors) < 10 {
				e.MomentTensors = append(e.MomentTensors, mt)
			}
		} else if e.FocalMechanism == nil {
			e.FocalMechanism = f.polarityMechanism(ag, originIDs, e.Origins)
		}
	}
	return e, nil
}

// importedID is a stable id for an imported object, from its agency and public id.
func importedID(kind, agency, publicID string) string {
	return uuid.NewSHA1(uuid.NameSpaceURL, []byte(kind+"|"+agency+"|"+publicID)).String()
}

// toOrigin converts an incoming origin, its arrivals referring to the picks by their ids.
func (o *qmlOrigin) toOrigin(ag string, picks map[string]Pick) (Origin, error) {
	ot, err := qmlParseTime(o.Time.Value)
	if err != nil {
		return Origin{}, fmt.Errorf("origin %v", err)
	}
	if o.Latitude.Value == nil || o.Longitude.Value == nil {
		return Origin{}, fmt.Errorf("origin without latitude or longitude")
	}
	origin := Origin{Method: "external-" + strings.ToLower(idUnsafe.ReplaceAllString(ag, "_")), Time: ot,
		Latitude: *o.Latitude.Value, Longitude: *o.Longitude.Value, DepthType: "from location",
		EvaluationMode: orDefault(o.Mode, "manual"), EvaluationStatus: qmlStatus(o.Status), TimeUncertaintyS: o.Time.Uncertainty,
		Author: clip(orDefault(o.Creation.Author, ag), 200), Arrivals: []Arrival{}}
	if o.MethodID != "" {
		origin.EarthModel = shortID(o.MethodID)
	}
	if o.Model != "" {
		origin.EarthModel = shortID(o.Model)
	}
	if len(origin.EarthModel) > 128 {
		origin.EarthModel = origin.EarthModel[:128]
	}
	if o.Depth.Value != nil {
		origin.DepthKm = *o.Depth.Value / 1000
	}
	if o.DepthType == "operator assigned" {
		origin.DepthType = "operator assigned"
	}
	if o.Depth.Uncertainty != nil {
		v := *o.Depth.Uncertainty / 1000
		origin.DepthUncertaintyKm = &v
	}
	km := func(m *float64) *float64 {
		if m == nil {
			return nil
		}
		v := *m / 1000
		return &v
	}
	switch u := o.Uncertainty; {
	case u.Min != nil && u.Max != nil:
		origin.SemiMinorKm, origin.SemiMajorKm, origin.AzimuthDeg = km(u.Min), km(u.Max), u.Azimuth
	case u.Horizontal != nil:
		origin.SemiMinorKm, origin.SemiMajorKm = km(u.Horizontal), km(u.Horizontal)
	}
	if o.Quality.UsedPhases != nil {
		origin.UsedPhaseCount = *o.Quality.UsedPhases
	}
	if o.Quality.UsedStations != nil {
		origin.UsedStationCount = *o.Quality.UsedStations
	}
	origin.RMSS, origin.AzimuthalGapDeg = o.Quality.StdError, o.Quality.Gap
	if d := o.Quality.MinDistance; d != nil {
		v := *d * kmPerDeg
		origin.MinDistanceKm = &v
	}
	if origin.EvaluationMode != "manual" && origin.EvaluationMode != "automatic" {
		origin.EvaluationMode = "manual"
	}
	if !(origin.Latitude >= -90 && origin.Latitude <= 90 && origin.Longitude >= -180 && origin.Longitude <= 180 &&
		origin.DepthKm >= -10 && origin.DepthKm <= 800) {
		return origin, fmt.Errorf("origin out of range")
	}
	used := map[string]bool{}
	for _, a := range o.Arrivals {
		pk, ok := picks[a.PickID]
		if !ok || used[a.PickID] || len(origin.Arrivals) == maxPicks {
			continue
		}
		used[a.PickID] = true
		ar := Arrival{PickID: pk.ID, SID: pk.SID, Phase: pk.Phase, Weight: 1}
		if a.Residual != nil {
			ar.ResidualS = *a.Residual
		}
		if a.Distance != nil {
			ar.DistanceKm = *a.Distance * kmPerDeg
		}
		if a.Azimuth != nil {
			ar.AzimuthDeg = *a.Azimuth
		}
		if a.Weight != nil && *a.Weight >= 0 {
			ar.Weight = *a.Weight
		}
		if math.IsNaN(ar.ResidualS) || math.Abs(ar.ResidualS) > 1000 {
			continue
		}
		origin.Arrivals = append(origin.Arrivals, ar)
	}
	return origin, nil
}

func (p qmlPlane) plane() (NodalPlane, bool) {
	if p.Strike.Value == nil || p.Dip.Value == nil || p.Rake.Value == nil {
		return NodalPlane{}, false
	}
	np := NodalPlane{Strike: math.Mod(*p.Strike.Value+360, 360), Dip: *p.Dip.Value, Rake: *p.Rake.Value}
	return np, np.check()
}

func (a *qmlAxis) axis() *PrincipalAxis {
	if a == nil || a.Azimuth.Value == nil || a.Plunge.Value == nil {
		return nil
	}
	pa := &PrincipalAxis{Trend: math.Mod(*a.Azimuth.Value+360, 360), Plunge: *a.Plunge.Value}
	if a.Length.Value != nil {
		pa.Length = *a.Length.Value
	}
	if !pa.check() {
		return nil
	}
	return pa
}

var qmlInversionTypes = map[string]string{"general": "full", "zero trace": "deviatoric", "double couple": "double_couple"}

// momentTensor converts an incoming moment tensor; one without a tensor and a scalar moment is left out.
func (f qmlFocalMechanism) momentTensor(ag string, originIDs map[string]string) (MomentTensor, bool) {
	q := f.MomentTensor
	t := q.Tensor
	comps := []*float64{t.Mrr.Value, t.Mtt.Value, t.Mpp.Value, t.Mrt.Value, t.Mrp.Value, t.Mtp.Value}
	if slices.Contains(comps, nil) || q.ScalarMoment.Value == nil || *q.ScalarMoment.Value <= 0 {
		return MomentTensor{}, false
	}
	m0 := *q.ScalarMoment.Value
	scale := math.Pow(10, math.Floor(math.Log10(m0)))
	mt := MomentTensor{ID: importedID("momenttensor", ag, f.PublicID), OriginID: originIDs[orDefault(q.DerivedOrigin, f.Triggering)],
		Tensor: Tensor{*t.Mrr.Value / scale, *t.Mtt.Value / scale, *t.Mpp.Value / scale, *t.Mrt.Value / scale, *t.Mrp.Value / scale,
			*t.Mtp.Value / scale}, Scale: scale, Units: "N·m", ScalarMomentNm: m0, Mw: math.Round((2.0/3.0*(math.Log10(m0)-9.1))*100) / 100,
		DoubleCouple: 1, Stations: []MTStation{}, GreensFunctionModel: clip(shortID(q.GreensFunctionID), 128),
		InversionType: orDefault(qmlInversionTypes[q.InversionType], "full"), Method: clip(orDefault(shortID(orDefault(q.MethodID, f.MethodID)), ag), 64),
		EvaluationMode: orDefault(f.Mode, "manual"), EvaluationStatus: qmlStatus(f.Status), Author: clip(orDefault(f.Creation.Author, ag), 200)}
	if q.DoubleCouple != nil {
		mt.DoubleCouple = *q.DoubleCouple
	}
	if q.CLVD != nil {
		mt.CLVD = *q.CLVD
	}
	if q.ISO != nil {
		mt.ISO = *q.ISO
	}
	if q.VarianceReduction != nil {
		mt.VarianceReduction = *q.VarianceReduction
	}
	if np, ok := f.NodalPlanes.NP1.plane(); ok {
		mt.NodalPlane1 = np
	}
	if np, ok := f.NodalPlanes.NP2.plane(); ok {
		mt.NodalPlane2 = np
	}
	mt.PAxis, mt.TAxis, mt.NAxis = f.Axes.P.axis(), f.Axes.T.axis(), f.Axes.N.axis()
	mt.SourceTimeFunction.Type = "unknown"
	if stfTypes[q.STF.Type] {
		mt.SourceTimeFunction.Type = q.STF.Type
	}
	if q.STF.Duration != nil {
		mt.SourceTimeFunction.DurationS = *q.STF.Duration
	}
	mt.SourceTimeFunction.RiseTimeS = q.STF.RiseTime
	for _, d := range q.DataUsed {
		if d.ShortestPeriod != nil && d.LongestPeriod != nil && *d.ShortestPeriod > 0 && *d.LongestPeriod > *d.ShortestPeriod {
			mt.BandHz = [2]float64{1 / *d.LongestPeriod, 1 / *d.ShortestPeriod}
			break
		}
	}
	if mt.EvaluationMode != "manual" && mt.EvaluationMode != "automatic" {
		mt.EvaluationMode = "manual"
	}
	return mt, true
}

// polarityMechanism converts an incoming focal mechanism without a moment tensor into the event's polarity
// mechanism; nil when it has no nodal planes.
func (f qmlFocalMechanism) polarityMechanism(ag string, originIDs map[string]string, origins []Origin) *FocalMechanism {
	np1, ok1 := f.NodalPlanes.NP1.plane()
	np2, ok2 := f.NodalPlanes.NP2.plane()
	if !ok1 || !ok2 {
		return nil
	}
	fm := &FocalMechanism{NodalPlane1: np1, NodalPlane2: np2, Misfit: 0, AzimuthalGapDeg: f.AzimuthalGap,
		StationDistributionRatio: f.StationRatio, Method: clip(orDefault(shortID(f.MethodID), ag), 64),
		EvaluationMode: orDefault(f.Mode, "manual"), Author: clip(orDefault(f.Creation.Author, ag), 200)}
	if f.NodalPlanes.Preferred == 1 || f.NodalPlanes.Preferred == 2 {
		fm.PreferredPlane = f.NodalPlanes.Preferred
	}
	if f.StationPolarityCount != nil {
		fm.StationPolarityCount = *f.StationPolarityCount
	}
	if f.Misfit != nil && *f.Misfit >= 0 && *f.Misfit <= 1 {
		fm.Misfit = *f.Misfit
	}
	if p := f.Axes.P.axis(); p != nil {
		fm.PAxis = &Axis{Trend: p.Trend, Plunge: p.Plunge}
	}
	if t := f.Axes.T.axis(); t != nil {
		fm.TAxis = &Axis{Trend: t.Trend, Plunge: t.Plunge}
	}
	if id := originIDs[f.Triggering]; id != "" {
		for _, o := range origins {
			if o.ID == id {
				fm.OriginMethod = o.Method
			}
		}
	}
	if t, err := qmlParseTime(f.Creation.CreationTime); err == nil {
		fm.CreatedAt = t
	}
	return fm
}

func sortPicks(ps []Pick) {
	sort.SliceStable(ps, func(i, j int) bool {
		if !ps[i].Time.Equal(ps[j].Time) {
			return ps[i].Time.Before(ps[j].Time)
		}
		return ps[i].SID < ps[j].SID
	})
}
