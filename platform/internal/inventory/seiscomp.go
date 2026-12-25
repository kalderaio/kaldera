package inventory

import (
	"encoding/xml"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

// SeisComP inventory XML (schema versions 0.9 to 0.13 share these elements).
type scDoc struct {
	XMLName   xml.Name `xml:"seiscomp"`
	Inventory struct {
		Sensors     []scSensor     `xml:"sensor"`
		Dataloggers []scDatalogger `xml:"datalogger"`
		PAZ         []scPAZ        `xml:"responsePAZ"`
		FIR         []scFIR        `xml:"responseFIR"`
		IIR         []scOther      `xml:"responseIIR"`
		Polynomial  []scOther      `xml:"responsePolynomial"`
		FAP         []scOther      `xml:"responseFAP"`
		Networks    []scNetwork    `xml:"network"`
	} `xml:"Inventory"`
}

type scSensor struct {
	PublicID     string `xml:"publicID,attr"`
	Name         string `xml:"name,attr"`
	Response     string `xml:"response,attr"`
	Manufacturer string `xml:"manufacturer"`
	Model        string `xml:"model"`
	Description  string `xml:"description"`
	Unit         string `xml:"unit"`
}

type scDatalogger struct {
	PublicID      string         `xml:"publicID,attr"`
	Name          string         `xml:"name,attr"`
	Description   string         `xml:"description"`
	Gain          string         `xml:"gain"`
	GainFrequency string         `xml:"gainFrequency"`
	Decimations   []scDecimation `xml:"decimation"`
}

type scDecimation struct {
	Numerator   string `xml:"sampleRateNumerator,attr"`
	Denominator string `xml:"sampleRateDenominator,attr"`
	Analogue    string `xml:"analogueFilterChain"`
	Digital     string `xml:"digitalFilterChain"`
}

type scPAZ struct {
	PublicID               string `xml:"publicID,attr"`
	Name                   string `xml:"name,attr"`
	Type                   string `xml:"type"`
	Gain                   string `xml:"gain"`
	GainFrequency          string `xml:"gainFrequency"`
	NormalizationFactor    string `xml:"normalizationFactor"`
	NormalizationFrequency string `xml:"normalizationFrequency"`
	Zeros                  string `xml:"zeros"`
	Poles                  string `xml:"poles"`
	DecimationFactor       string `xml:"decimationFactor"`
	Delay                  string `xml:"delay"`
	Correction             string `xml:"correction"`
}

type scFIR struct {
	PublicID         string `xml:"publicID,attr"`
	Name             string `xml:"name,attr"`
	Gain             string `xml:"gain"`
	GainFrequency    string `xml:"gainFrequency"`
	DecimationFactor string `xml:"decimationFactor"`
	Delay            string `xml:"delay"`
	Correction       string `xml:"correction"`
	Symmetry         string `xml:"symmetry"`
	Coefficients     string `xml:"coefficients"`
}

type scOther struct {
	PublicID string `xml:"publicID,attr"`
}

type scNetwork struct {
	Code        string      `xml:"code,attr"`
	Start       string      `xml:"start"`
	End         string      `xml:"end"`
	Description string      `xml:"description"`
	Stations    []scStation `xml:"station"`
}

type scStation struct {
	Code        string       `xml:"code,attr"`
	Start       string       `xml:"start"`
	End         string       `xml:"end"`
	Description string       `xml:"description"`
	Place       string       `xml:"place"`
	Latitude    string       `xml:"latitude"`
	Longitude   string       `xml:"longitude"`
	Elevation   string       `xml:"elevation"`
	Restricted  string       `xml:"restricted"`
	Locations   []scLocation `xml:"sensorLocation"`
}

type scLocation struct {
	Code    string     `xml:"code,attr"`
	Streams []scStream `xml:"stream"`
}

type scStream struct {
	Code          string `xml:"code,attr"`
	Datalogger    string `xml:"datalogger,attr"`
	Sensor        string `xml:"sensor,attr"`
	Start         string `xml:"start"`
	End           string `xml:"end"`
	RateNum       string `xml:"sampleRateNumerator"`
	RateDen       string `xml:"sampleRateDenominator"`
	Depth         string `xml:"depth"`
	Azimuth       string `xml:"azimuth"`
	Dip           string `xml:"dip"`
	Gain          string `xml:"gain"`
	GainFrequency string `xml:"gainFrequency"`
	GainUnit      string `xml:"gainUnit"`
}

// ImportSeisComP reads a SeisComP inventory XML document. Networks without stations (placeholders such as XX
// in some exports) are skipped. Every stream becomes a waveform stream epoch named by its FDSN SID.
func ImportSeisComP(r io.Reader, source string) (*Inventory, error) {
	var doc scDoc
	dec := xml.NewDecoder(r)
	if err := dec.Decode(&doc); err != nil {
		return nil, fmt.Errorf("seiscomp inventory: %w", err)
	}
	sensors := map[string]scSensor{}
	for _, s := range doc.Inventory.Sensors {
		sensors[s.PublicID] = s
	}
	loggers := map[string]scDatalogger{}
	for _, d := range doc.Inventory.Dataloggers {
		loggers[d.PublicID] = d
	}
	reg := responseRegister{paz: map[string]scPAZ{}, fir: map[string]scFIR{}, other: map[string]string{}}
	for _, r := range doc.Inventory.PAZ {
		reg.paz[r.PublicID] = r
	}
	for _, r := range doc.Inventory.FIR {
		reg.fir[r.PublicID] = r
	}
	for kind, list := range map[string][]scOther{"responseIIR": doc.Inventory.IIR, "responsePolynomial": doc.Inventory.Polynomial, "responseFAP": doc.Inventory.FAP} {
		for _, r := range list {
			reg.other[r.PublicID] = kind
		}
	}

	inv := &Inventory{Source: source}
	for _, n := range doc.Inventory.Networks {
		net := Network{Code: n.Code, Description: n.Description}
		var err error
		if net.Start, net.End, err = epoch(n.Start, n.End); err != nil {
			return nil, fmt.Errorf("network %s: %w", n.Code, err)
		}
		for _, s := range n.Stations {
			st := Station{Code: s.Code, Name: firstNonEmpty(s.Description, s.Place), Restricted: s.Restricted == "true"}
			if st.Start, st.End, err = epoch(s.Start, s.End); err != nil {
				return nil, fmt.Errorf("station %s.%s: %w", n.Code, s.Code, err)
			}
			if st.Latitude, err = num(s.Latitude); err != nil {
				return nil, fmt.Errorf("station %s.%s latitude: %w", n.Code, s.Code, err)
			}
			if st.Longitude, err = num(s.Longitude); err != nil {
				return nil, fmt.Errorf("station %s.%s longitude: %w", n.Code, s.Code, err)
			}
			if st.ElevationM, err = num(s.Elevation); err != nil {
				return nil, fmt.Errorf("station %s.%s elevation: %w", n.Code, s.Code, err)
			}
			for _, l := range s.Locations {
				for _, c := range l.Streams {
					x, err := convertStream(n.Code, s.Code, l.Code, c, sensors, loggers)
					if err != nil {
						return nil, err
					}
					resp, warn, err := buildResponse(c, x.SampleRate, sensors, loggers, reg)
					if err != nil {
						return nil, fmt.Errorf("%s response: %w", x.SID, err)
					}
					for _, w := range warn {
						inv.Warnings = append(inv.Warnings, x.SID+": "+w)
					}
					x.Response = resp
					st.Streams = append(st.Streams, x)
				}
			}
			if len(st.Streams) > 0 {
				net.Stations = append(net.Stations, st)
			}
		}
		if len(net.Stations) > 0 {
			inv.Networks = append(inv.Networks, net)
		}
	}
	if err := inv.Check(); err != nil {
		return nil, err
	}
	return inv, nil
}

func convertStream(net, sta, loc string, c scStream, sensors map[string]scSensor, loggers map[string]scDatalogger) (Stream, error) {
	where := fmt.Sprintf("%s.%s.%s.%s", net, sta, loc, c.Code)
	sid, err := mseed3.SID(net, sta, loc, c.Code)
	if err != nil {
		return Stream{}, fmt.Errorf("%s: %w", where, err)
	}
	x := Stream{SID: sid, Kind: KindWaveform, Location: loc, Channel: c.Code, GainUnit: c.GainUnit}
	if x.Start, x.End, err = epoch(c.Start, c.End); err != nil {
		return Stream{}, fmt.Errorf("%s: %w", where, err)
	}
	numr, err := num(c.RateNum)
	if err != nil {
		return Stream{}, fmt.Errorf("%s sample rate: %w", where, err)
	}
	den := 1.0
	if c.RateDen != "" {
		if den, err = num(c.RateDen); err != nil || den == 0 {
			return Stream{}, fmt.Errorf("%s sample rate denominator %q", where, c.RateDen)
		}
	}
	x.SampleRate = numr / den
	for _, f := range []struct {
		dst *float64
		src string
	}{{&x.AzimuthDeg, c.Azimuth}, {&x.DipDeg, c.Dip}, {&x.DepthM, c.Depth}, {&x.Gain, c.Gain}, {&x.GainFrequency, c.GainFrequency}} {
		if f.src == "" {
			continue
		}
		if *f.dst, err = num(f.src); err != nil {
			return Stream{}, fmt.Errorf("%s: %w", where, err)
		}
	}
	if s, ok := sensors[c.Sensor]; ok {
		x.Sensor = strings.TrimSpace(strings.TrimRight(strings.TrimSpace(s.Manufacturer+" "+s.Model), ","))
	}
	if d, ok := loggers[c.Datalogger]; ok {
		x.Datalogger = firstNonEmpty(d.Description, d.Name)
	}
	return x, nil
}

func epoch(start, end string) (*time.Time, *time.Time, error) {
	s, err := parseTime(start)
	if err != nil {
		return nil, nil, err
	}
	e, err := parseTime(end)
	if err != nil {
		return nil, nil, err
	}
	return s, e, nil
}

func parseTime(v string) (*time.Time, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return nil, nil
	}
	t, err := time.Parse(time.RFC3339Nano, v)
	if err != nil {
		return nil, fmt.Errorf("time %q: %w", v, err)
	}
	t = t.UTC()
	return &t, nil
}

func num(v string) (float64, error) {
	return strconv.ParseFloat(strings.TrimSpace(v), 64)
}

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}
