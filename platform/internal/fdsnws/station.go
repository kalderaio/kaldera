package fdsnws

import (
	"encoding/xml"
	"sort"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

// StationXML 1.2 (FDSN). Only the elements the registry can fill are written; the schema makes the rest optional.

type sxRoot struct {
	XMLName       xml.Name    `xml:"FDSNStationXML"`
	Xmlns         string      `xml:"xmlns,attr"`
	SchemaVersion string      `xml:"schemaVersion,attr"`
	Source        string      `xml:"Source"`
	Sender        string      `xml:"Sender"`
	Module        string      `xml:"Module"`
	Created       string      `xml:"Created"`
	Networks      []sxNetwork `xml:"Network"`
}

type sxNetwork struct {
	Code        string       `xml:"code,attr"`
	StartDate   string       `xml:"startDate,attr,omitempty"`
	EndDate     string       `xml:"endDate,attr,omitempty"`
	Description string       `xml:"Description,omitempty"`
	Comments    []sxComment  `xml:"Comment"`
	Operators   []sxOperator `xml:"Operator"`
	Stations    []sxStation  `xml:"Station"`
}

type sxStation struct {
	Code             string       `xml:"code,attr"`
	StartDate        string       `xml:"startDate,attr,omitempty"`
	EndDate          string       `xml:"endDate,attr,omitempty"`
	RestrictedStatus string       `xml:"restrictedStatus,attr,omitempty"`
	Description      string       `xml:"Description,omitempty"`
	Comments         []sxComment  `xml:"Comment"`
	Latitude         float64      `xml:"Latitude"`
	Longitude        float64      `xml:"Longitude"`
	Elevation        float64      `xml:"Elevation"`
	Site             sxSite       `xml:"Site"`
	Vault            string       `xml:"Vault,omitempty"`
	Geology          string       `xml:"Geology,omitempty"`
	Equipment        []sxEquip    `xml:"Equipment"`
	Operators        []sxOperator `xml:"Operator"`
	Channels         []sxChannel  `xml:"Channel"`
}

type sxSite struct {
	Name        string `xml:"Name"`
	Description string `xml:"Description,omitempty"`
	Town        string `xml:"Town,omitempty"`
	County      string `xml:"County,omitempty"`
	Region      string `xml:"Region,omitempty"`
	Country     string `xml:"Country,omitempty"`
}

type sxChannel struct {
	Code         string      `xml:"code,attr"`
	LocationCode string      `xml:"locationCode,attr"`
	StartDate    string      `xml:"startDate,attr,omitempty"`
	EndDate      string      `xml:"endDate,attr,omitempty"`
	Restricted   string      `xml:"restrictedStatus,attr,omitempty"`
	Description  string      `xml:"Description,omitempty"`
	Comments     []sxComment `xml:"Comment"`
	Latitude     float64     `xml:"Latitude"`
	Longitude    float64     `xml:"Longitude"`
	Elevation    float64     `xml:"Elevation"`
	Depth        float64     `xml:"Depth"`
	Azimuth      *float64    `xml:"Azimuth,omitempty"`
	Dip          *float64    `xml:"Dip,omitempty"`
	Types        []string    `xml:"Type"`
	SampleRate   *float64    `xml:"SampleRate,omitempty"`
	Sensor       *sxEquip    `xml:"Sensor,omitempty"`
	PreAmplifier *sxEquip    `xml:"PreAmplifier,omitempty"`
	DataLogger   *sxEquip    `xml:"DataLogger,omitempty"`
	Response     *sxResponse `xml:"Response,omitempty"`
}

type sxEquip struct {
	ResourceID       string   `xml:"resourceId,attr,omitempty"`
	Type             string   `xml:"Type,omitempty"`
	Description      string   `xml:"Description,omitempty"`
	Manufacturer     string   `xml:"Manufacturer,omitempty"`
	Vendor           string   `xml:"Vendor,omitempty"`
	Model            string   `xml:"Model,omitempty"`
	SerialNumber     string   `xml:"SerialNumber,omitempty"`
	InstallationDate string   `xml:"InstallationDate,omitempty"`
	RemovalDate      string   `xml:"RemovalDate,omitempty"`
	CalibrationDates []string `xml:"CalibrationDate"`
}

type sxComment struct {
	ID      *int       `xml:"id,attr,omitempty"`
	Subject string     `xml:"subject,attr,omitempty"`
	Value   string     `xml:"Value"`
	Begin   string     `xml:"BeginEffectiveTime,omitempty"`
	End     string     `xml:"EndEffectiveTime,omitempty"`
	Authors []sxPerson `xml:"Author"`
}

type sxOperator struct {
	Agency   string     `xml:"Agency"`
	Contacts []sxPerson `xml:"Contact"`
	WebSite  string     `xml:"WebSite,omitempty"`
}

type sxPerson struct {
	Names    []string  `xml:"Name"`
	Agencies []string  `xml:"Agency"`
	Emails   []string  `xml:"Email"`
	Phones   []sxPhone `xml:"Phone"`
}

type sxPhone struct {
	Description string `xml:"description,attr,omitempty"`
	CountryCode *int   `xml:"CountryCode,omitempty"`
	AreaCode    int    `xml:"AreaCode"`
	PhoneNumber string `xml:"PhoneNumber"`
}

type sxResponse struct {
	Sensitivity *sxSensitivity `xml:"InstrumentSensitivity,omitempty"`
	Polynomial  *sxPolynomial  `xml:"InstrumentPolynomial,omitempty"`
	Stages      []sxStage      `xml:"Stage"`
}

type sxStage struct {
	Number       int             `xml:"number,attr"`
	PolesZeros   *sxPolesZeros   `xml:"PolesZeros,omitempty"`
	Coefficients *sxCoefficients `xml:"Coefficients,omitempty"`
	ResponseList *struct{}       `xml:"ResponseList,omitempty"`
	FIR          *sxFIR          `xml:"FIR,omitempty"`
	Decimation   *sxDecimation   `xml:"Decimation,omitempty"`
	StageGain    *sxGain         `xml:"StageGain,omitempty"`
	Polynomial   *sxPolynomial   `xml:"Polynomial,omitempty"`
}

type sxPolesZeros struct {
	Name                   string  `xml:"name,attr,omitempty"`
	Description            string  `xml:"Description,omitempty"`
	InputUnits             sxUnits `xml:"InputUnits"`
	OutputUnits            sxUnits `xml:"OutputUnits"`
	Transfer               string  `xml:"PzTransferFunctionType"`
	NormalizationFactor    float64 `xml:"NormalizationFactor"`
	NormalizationFrequency float64 `xml:"NormalizationFrequency"`
	Zeros                  []sxPZ  `xml:"Zero"`
	Poles                  []sxPZ  `xml:"Pole"`
}

type sxPZ struct {
	Number    int     `xml:"number,attr"`
	Real      float64 `xml:"Real"`
	Imaginary float64 `xml:"Imaginary"`
}

type sxCoefficients struct {
	Name         string    `xml:"name,attr,omitempty"`
	Description  string    `xml:"Description,omitempty"`
	InputUnits   sxUnits   `xml:"InputUnits"`
	OutputUnits  sxUnits   `xml:"OutputUnits"`
	Transfer     string    `xml:"CfTransferFunctionType"`
	Numerators   []sxValue `xml:"Numerator"`
	Denominators []sxValue `xml:"Denominator"`
}

type sxFIR struct {
	Name         string    `xml:"name,attr,omitempty"`
	Description  string    `xml:"Description,omitempty"`
	InputUnits   sxUnits   `xml:"InputUnits"`
	OutputUnits  sxUnits   `xml:"OutputUnits"`
	Symmetry     string    `xml:"Symmetry"`
	Coefficients []sxCoeff `xml:"NumeratorCoefficient"`
}

type sxPolynomial struct {
	Name                    string    `xml:"name,attr,omitempty"`
	Description             string    `xml:"Description,omitempty"`
	InputUnits              sxUnits   `xml:"InputUnits"`
	OutputUnits             sxUnits   `xml:"OutputUnits"`
	ApproximationType       string    `xml:"ApproximationType"`
	FrequencyLowerBound     float64   `xml:"FrequencyLowerBound"`
	FrequencyUpperBound     float64   `xml:"FrequencyUpperBound"`
	ApproximationLowerBound float64   `xml:"ApproximationLowerBound"`
	ApproximationUpperBound float64   `xml:"ApproximationUpperBound"`
	MaximumError            float64   `xml:"MaximumError"`
	Coefficients            []sxValue `xml:"Coefficient"`
}

// sxCoeff is an FIR coefficient, numbered by i; sxValue a numerator, denominator or polynomial coefficient.
type sxCoeff struct {
	I     int     `xml:"i,attr"`
	Value float64 `xml:",chardata"`
}

type sxValue struct {
	Number int     `xml:"number,attr"`
	Value  float64 `xml:",chardata"`
}

type sxDecimation struct {
	InputSampleRate float64 `xml:"InputSampleRate"`
	Factor          int     `xml:"Factor"`
	Offset          int     `xml:"Offset"`
	Delay           float64 `xml:"Delay"`
	Correction      float64 `xml:"Correction"`
}

type sxGain struct {
	Value     float64 `xml:"Value"`
	Frequency float64 `xml:"Frequency"`
}

type sxSensitivity struct {
	Value       float64 `xml:"Value"`
	Frequency   float64 `xml:"Frequency"`
	InputUnits  sxUnits `xml:"InputUnits"`
	OutputUnits sxUnits `xml:"OutputUnits"`
}

type sxUnits struct {
	Name        string `xml:"Name"`
	Description string `xml:"Description,omitempty"`
}

func xmlTime(t *time.Time) string {
	if t == nil {
		return ""
	}
	return t.UTC().Format("2006-01-02T15:04:05Z")
}

// StationXML builds the document for the matched stream epochs at a level.
func StationXML(matches []Match, level, source string, now time.Time) ([]byte, error) {
	root := sxRoot{
		Xmlns:         "http://www.fdsn.org/xml/station/1",
		SchemaVersion: "1.2",
		Source:        source,
		Sender:        "kaldera",
		Module:        "kaldera fdsnws-station",
		Created:       now.UTC().Format("2006-01-02T15:04:05Z"),
	}
	netIdx := map[string]int{}
	staIdx := map[string]int{}
	for _, m := range matches {
		ni, ok := netIdx[m.Network.Code]
		if !ok {
			n := m.Network
			root.Networks = append(root.Networks, sxNetwork{Code: n.Code, StartDate: xmlTime(n.Start), EndDate: xmlTime(n.End),
				Description: n.Description, Comments: commentsXML(n.Comments), Operators: operatorsXML(n.Operators)})
			ni = len(root.Networks) - 1
			netIdx[m.Network.Code] = ni
		}
		if level == "network" {
			continue
		}
		net := &root.Networks[ni]
		sk := m.Network.Code + "." + m.Station.Code + "." + xmlTime(m.Station.Start)
		si, ok := staIdx[sk]
		if !ok {
			net.Stations = append(net.Stations, stationXML(m.Station))
			si = len(net.Stations) - 1
			staIdx[sk] = si
		}
		if level == "station" || m.Stream.Kind == inventory.KindLog || inventory.Segmented(m.Stream.Kind) {
			continue
		}
		x := m.Stream
		az, dip, rate := x.AzimuthDeg, x.DipDeg, x.SampleRate
		ch := sxChannel{Code: x.Channel, LocationCode: x.Location, StartDate: xmlTime(x.Start), EndDate: xmlTime(x.End),
			Restricted: restrictedStatus(m.Station), Description: x.Description, Comments: commentsXML(x.Comments), Types: x.Types,
			Latitude: m.Station.Latitude, Longitude: m.Station.Longitude, Elevation: m.Station.ElevationM,
			Depth: x.DepthM, Azimuth: &az, Dip: &dip, SampleRate: &rate,
			Sensor: describedEquipXML(x.Sensor, x.SensorEquipment), DataLogger: describedEquipXML(x.Datalogger, x.DataloggerEquipment)}
		if x.PreAmplifier != nil {
			e := equipXML(*x.PreAmplifier)
			ch.PreAmplifier = &e
		}
		if level == "response" {
			ch.Response = responseXML(x)
		}
		net.Stations[si].Channels = append(net.Stations[si].Channels, ch)
	}
	for i := range root.Networks {
		sort.SliceStable(root.Networks[i].Stations, func(a, b int) bool {
			return root.Networks[i].Stations[a].Code < root.Networks[i].Stations[b].Code
		})
	}
	out, err := xml.MarshalIndent(root, "", "  ")
	if err != nil {
		return nil, err
	}
	return append([]byte(xml.Header), append(out, '\n')...), nil
}

func stationXML(s inventory.Station) sxStation {
	out := sxStation{Code: s.Code, StartDate: xmlTime(s.Start), EndDate: xmlTime(s.End), RestrictedStatus: restrictedStatus(s),
		Description: s.Description, Comments: commentsXML(s.Comments), Latitude: s.Latitude, Longitude: s.Longitude,
		Elevation: s.ElevationM, Site: sxSite{Name: siteName(s)}, Vault: s.Vault, Geology: s.Geology,
		Operators: operatorsXML(s.Operators)}
	if s.Site != nil {
		out.Site.Description, out.Site.Town, out.Site.County = s.Site.Description, s.Site.Town, s.Site.County
		out.Site.Region, out.Site.Country = s.Site.Region, s.Site.Country
	}
	for _, e := range s.Equipment {
		out.Equipment = append(out.Equipment, equipXML(e))
	}
	return out
}

// restrictedStatus is the station's, for the station and each of its channels: access is granted per station.
func restrictedStatus(s inventory.Station) string {
	if s.Restricted {
		return "closed"
	}
	return "open"
}

func siteName(s inventory.Station) string {
	if s.Name != "" {
		return s.Name
	}
	return s.Code
}

func equipXML(e inventory.Equipment) sxEquip {
	out := sxEquip{ResourceID: e.ResourceID, Type: e.Type, Description: e.Description, Manufacturer: e.Manufacturer,
		Vendor: e.Vendor, Model: e.Model, SerialNumber: e.SerialNumber, InstallationDate: xmlTime(e.InstallationDate),
		RemovalDate: xmlTime(e.RemovalDate)}
	for _, t := range e.CalibrationDates {
		out.CalibrationDates = append(out.CalibrationDates, xmlTime(&t))
	}
	return out
}

// describedEquipXML writes a sensor or datalogger: its description string and the rest of its record.
func describedEquipXML(description string, rest *inventory.Equipment) *sxEquip {
	if description == "" && rest == nil {
		return nil
	}
	var e inventory.Equipment
	if rest != nil {
		e = *rest
	}
	e.Description = description
	out := equipXML(e)
	return &out
}

func commentsXML(cs []inventory.Comment) []sxComment {
	var out []sxComment
	for _, c := range cs {
		sc := sxComment{ID: c.ID, Subject: c.Subject, Value: c.Value, Begin: xmlTime(c.Begin), End: xmlTime(c.End)}
		for _, p := range c.Authors {
			sc.Authors = append(sc.Authors, personXML(p))
		}
		out = append(out, sc)
	}
	return out
}

func operatorsXML(ops []inventory.Operator) []sxOperator {
	var out []sxOperator
	for _, o := range ops {
		so := sxOperator{Agency: o.Agency, WebSite: o.WebSite}
		for _, p := range o.Contacts {
			so.Contacts = append(so.Contacts, personXML(p))
		}
		out = append(out, so)
	}
	return out
}

func personXML(p inventory.Person) sxPerson {
	out := sxPerson{Names: p.Names, Agencies: p.Agencies, Emails: p.Emails}
	for _, ph := range p.Phones {
		out.Phones = append(out.Phones, sxPhone{Description: ph.Description, CountryCode: ph.CountryCode,
			AreaCode: ph.AreaCode, PhoneNumber: ph.Number})
	}
	return out
}

// responseXML writes the full response when the registry has its stages, and the overall sensitivity otherwise.
func responseXML(x inventory.Stream) *sxResponse {
	if r := x.Response; r != nil {
		out := &sxResponse{}
		if r.Polynomial != nil {
			out.Polynomial = polynomialXML(*r.Polynomial)
		} else {
			outUnits := r.OutputUnits
			if outUnits == "" {
				outUnits = "COUNTS"
			}
			out.Sensitivity = &sxSensitivity{Value: r.Sensitivity, Frequency: r.Frequency,
				InputUnits:  sxUnits{Name: r.InputUnits, Description: r.InputUnitsDescription},
				OutputUnits: sxUnits{Name: outUnits, Description: r.OutputUnitsDescription}}
		}
		for i, st := range r.Stages {
			out.Stages = append(out.Stages, stageXML(i+1, st))
		}
		return out
	}
	if x.Gain == 0 {
		return nil
	}
	unit := x.GainUnit
	if unit == "" {
		unit = "COUNTS"
	}
	return &sxResponse{Sensitivity: &sxSensitivity{Value: x.Gain, Frequency: x.GainFrequency,
		InputUnits: sxUnits{Name: unit}, OutputUnits: sxUnits{Name: "COUNTS"}}}
}

func stageXML(number int, st inventory.Stage) sxStage {
	s := sxStage{Number: number}
	if st.Kind == inventory.StagePolynomial {
		s.Polynomial = polynomialXML(st)
		return s
	}
	s.StageGain = &sxGain{Value: st.Gain, Frequency: st.GainFrequency}
	in := sxUnits{Name: st.InputUnits, Description: st.InputUnitsDescription}
	out := sxUnits{Name: st.OutputUnits, Description: st.OutputUnitsDescription}
	switch st.Kind {
	case inventory.StagePAZ:
		pz := &sxPolesZeros{Name: st.Name, Description: st.Description, InputUnits: in, OutputUnits: out,
			Transfer: st.Transfer, NormalizationFactor: st.NormalizationFactor, NormalizationFrequency: st.NormalizationFrequency}
		n := 0
		for _, z := range st.Zeros {
			pz.Zeros = append(pz.Zeros, sxPZ{Number: n, Real: z[0], Imaginary: z[1]})
			n++
		}
		for _, p := range st.Poles {
			pz.Poles = append(pz.Poles, sxPZ{Number: n, Real: p[0], Imaginary: p[1]})
			n++
		}
		s.PolesZeros = pz
	case inventory.StageCoefficients:
		transfer := st.Transfer
		if transfer == "" {
			transfer = "DIGITAL"
		}
		s.Coefficients = &sxCoefficients{Name: st.Name, Description: st.Description, InputUnits: in, OutputUnits: out,
			Transfer: transfer, Numerators: valuesXML(st.Numerators), Denominators: valuesXML(st.Denominators)}
	case inventory.StageFIR:
		f := &sxFIR{Name: st.Name, Description: st.Description, InputUnits: in, OutputUnits: out, Symmetry: st.Symmetry}
		for i, c := range st.Coefficients {
			f.Coefficients = append(f.Coefficients, sxCoeff{I: i, Value: c})
		}
		s.FIR = f
	}
	if d := st.Decimation; d != nil {
		s.Decimation = &sxDecimation{InputSampleRate: d.InputSampleRate, Factor: d.Factor, Offset: d.Offset,
			Delay: d.Delay, Correction: d.Correction}
	}
	return s
}

func polynomialXML(st inventory.Stage) *sxPolynomial {
	p := &sxPolynomial{Name: st.Name, Description: st.Description,
		InputUnits:        sxUnits{Name: st.InputUnits, Description: st.InputUnitsDescription},
		OutputUnits:       sxUnits{Name: st.OutputUnits, Description: st.OutputUnitsDescription},
		ApproximationType: "MACLAURIN", Coefficients: valuesXML(st.Coefficients)}
	if a := st.Approximation; a != nil {
		if a.Type != "" {
			p.ApproximationType = a.Type
		}
		p.FrequencyLowerBound, p.FrequencyUpperBound = a.FrequencyLower, a.FrequencyUpper
		p.ApproximationLowerBound, p.ApproximationUpperBound, p.MaximumError = a.Lower, a.Upper, a.MaximumError
	}
	return p
}

func valuesXML(vs []float64) []sxValue {
	var out []sxValue
	for i, v := range vs {
		out = append(out, sxValue{Number: i, Value: v})
	}
	return out
}
