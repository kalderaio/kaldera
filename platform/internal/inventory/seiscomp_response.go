package inventory

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
)

// Response import from a SeisComP inventory. The stage order and conversions match ObsPy's SeisComP reader, which
// the conformance check compares against (scripts/test/conformance/check_responses.py):
//
//   - stage 1 is the sensor's poles and zeros, from its input unit to V;
//   - then the analogue filter chain of the datalogger decimation that matches the stream's rate, V to V;
//   - then the datalogger gain, V to COUNTS;
//   - then the digital filter chain, COUNTS to COUNTS. Each stage's input rate is rebuilt backwards from the
//     stream's rate through the decimation factors. Delay and correction are converted from samples to seconds.

type responseRegister struct {
	paz   map[string]scPAZ
	fir   map[string]scFIR
	other map[string]string // publicID -> element name of response kinds not imported
}

func buildResponse(c scStream, rate float64, sensors map[string]scSensor, loggers map[string]scDatalogger, reg responseRegister) (*Response, []string, error) {
	var warn []string
	sensor, hasSensor := sensors[c.Sensor]
	unit := strings.TrimSpace(sensor.Unit)
	if unit == "" {
		unit = "M/S"
	}
	r := &Response{InputUnits: unit}
	if v, err := optNum(c.Gain); err == nil {
		r.Sensitivity = v
	}
	if v, err := optNum(c.GainFrequency); err == nil {
		r.Frequency = v
	}
	if !hasSensor || sensor.Response == "" {
		return r, append(warn, "no sensor response; only the overall sensitivity is known"), nil
	}

	var analogue, digital []string
	logger, hasLogger := loggers[c.Datalogger]
	if hasLogger {
		num, _ := optNum(c.RateNum)
		den, err := optNum(c.RateDen)
		if err != nil || den == 0 {
			den = 1
		}
		for _, d := range logger.Decimations {
			dn, _ := optNum(d.Numerator)
			dd, err := optNum(d.Denominator)
			if err != nil || dd == 0 {
				dd = 1
			}
			if dn == num && dd == den {
				analogue = strings.Fields(d.Analogue)
				digital = strings.Fields(d.Digital)
				break
			}
		}
	}

	// Input rates of the digital stages, rebuilt backwards from the stream's rate.
	rates := make([]float64, len(digital))
	cur := rate
	for i := len(digital) - 1; i >= 0; i-- {
		if f := decimationFactor(digital[i], reg); f > 0 {
			cur *= float64(f)
		}
		rates[i] = cur
	}
	loggerRate := cur

	sensorPAZ, ok := reg.paz[sensor.Response]
	if !ok {
		return r, append(warn, "sensor response "+sensor.Response+" is not a responsePAZ in the file"), nil
	}
	stage, err := pazStage(sensorPAZ, sensor.Response, unit, "V", 0, false)
	if err != nil {
		return nil, nil, err
	}
	r.Stages = append(r.Stages, stage)

	for _, id := range analogue {
		p, ok := reg.paz[id]
		if !ok {
			return r, append(warn, "analogue stage "+id+" missing; response stops before it"), nil
		}
		st, err := pazStage(p, id, "V", "V", 0, false)
		if err != nil {
			return nil, nil, err
		}
		r.Stages = append(r.Stages, st)
	}

	if hasLogger {
		g, _ := optNum(logger.Gain)
		gf, _ := optNum(logger.GainFrequency)
		r.Stages = append(r.Stages, Stage{Kind: StageCoefficients, Name: logger.Name, InputUnits: "V", OutputUnits: "COUNTS",
			Transfer: "DIGITAL", Gain: g, GainFrequency: gf, Decimation: &Decimation{InputSampleRate: loggerRate, Factor: 1}})
	}

	for i, id := range digital {
		switch {
		case reg.fir[id].PublicID != "":
			st, err := firStage(reg.fir[id], rates[i])
			if err != nil {
				return nil, nil, fmt.Errorf("FIR %s: %w", id, err)
			}
			r.Stages = append(r.Stages, st)
		case reg.paz[id].PublicID != "":
			st, err := pazStage(reg.paz[id], id, "COUNTS", "COUNTS", rates[i], true)
			if err != nil {
				return nil, nil, err
			}
			r.Stages = append(r.Stages, st)
		case reg.other[id] != "":
			return r, append(warn, fmt.Sprintf("digital stage %s is a %s, which is not imported; response stops before it", id, reg.other[id])), nil
		default:
			return r, append(warn, "digital stage "+id+" missing; response stops before it"), nil
		}
	}
	return r, warn, nil
}

func decimationFactor(id string, reg responseRegister) int {
	var v string
	if f, ok := reg.fir[id]; ok {
		v = f.DecimationFactor
	} else if p, ok := reg.paz[id]; ok {
		v = p.DecimationFactor
	}
	n, err := strconv.Atoi(strings.TrimSpace(v))
	if err != nil {
		return 0
	}
	return n
}

var transfers = map[string]string{"A": "LAPLACE (RADIANS/SECOND)", "B": "LAPLACE (HERTZ)", "D": "DIGITAL (Z-TRANSFORM)"}

func pazStage(p scPAZ, id, in, out string, rate float64, digital bool) (Stage, error) {
	st := Stage{Kind: StagePAZ, Name: p.Name, InputUnits: in, OutputUnits: out}
	st.Transfer = transfers[strings.TrimSpace(p.Type)]
	if st.Transfer == "" {
		st.Transfer = transfers["A"]
	}
	var err error
	st.Gain, _ = optNum(p.Gain)
	st.GainFrequency, _ = optNum(p.GainFrequency)
	st.NormalizationFactor, _ = optNum(p.NormalizationFactor)
	st.NormalizationFrequency, _ = optNum(p.NormalizationFrequency)
	if st.Zeros, err = complexList(p.Zeros); err != nil {
		return st, fmt.Errorf("%s zeros: %w", id, err)
	}
	if st.Poles, err = complexList(p.Poles); err != nil {
		return st, fmt.Errorf("%s poles: %w", id, err)
	}
	if digital {
		st.Decimation = decimation(p.DecimationFactor, p.Delay, p.Correction, rate)
	}
	return st, nil
}

func firStage(f scFIR, rate float64) (Stage, error) {
	st := Stage{Kind: StageFIR, Name: f.Name, InputUnits: "COUNTS", OutputUnits: "COUNTS"}
	st.Gain, _ = optNum(f.Gain)
	st.GainFrequency, _ = optNum(f.GainFrequency)
	switch strings.TrimSpace(f.Symmetry) {
	case "A":
		st.Symmetry = "NONE"
	case "B":
		st.Symmetry = "ODD"
	case "C":
		st.Symmetry = "EVEN"
	default:
		return st, fmt.Errorf("unknown symmetry %q (expected A, B or C)", f.Symmetry)
	}
	for _, c := range strings.Fields(f.Coefficients) {
		v, err := strconv.ParseFloat(c, 64)
		if err != nil {
			return st, fmt.Errorf("coefficient %q", c)
		}
		st.Coefficients = append(st.Coefficients, v)
	}
	st.Decimation = decimation(f.DecimationFactor, f.Delay, f.Correction, rate)
	return st, nil
}

func decimation(factor, delay, correction string, rate float64) *Decimation {
	d := &Decimation{InputSampleRate: rate, Factor: 1}
	if n, err := strconv.Atoi(strings.TrimSpace(factor)); err == nil && n > 0 {
		d.Factor = n
	}
	if rate > 0 {
		if v, err := optNum(delay); err == nil {
			d.Delay = v / rate
		}
		if v, err := optNum(correction); err == nil {
			d.Correction = v / rate
		}
	}
	return d
}

var complexRe = regexp.MustCompile(`\(\s*([^,()\s]+)\s*,\s*([^,()\s]+)\s*\)`)

// complexList parses SeisComP's "(re,im) (re,im)" notation.
func complexList(s string) ([][2]float64, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil, nil
	}
	var out [][2]float64
	for _, m := range complexRe.FindAllStringSubmatch(s, -1) {
		re, err1 := strconv.ParseFloat(m[1], 64)
		im, err2 := strconv.ParseFloat(m[2], 64)
		if err1 != nil || err2 != nil || math.IsNaN(re) || math.IsNaN(im) {
			return nil, fmt.Errorf("bad complex value %q", m[0])
		}
		out = append(out, [2]float64{re, im})
	}
	if len(out) != strings.Count(s, "(") {
		return nil, fmt.Errorf("could not parse %q", s)
	}
	return out, nil
}

func optNum(v string) (float64, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return 0, fmt.Errorf("empty")
	}
	return strconv.ParseFloat(v, 64)
}
