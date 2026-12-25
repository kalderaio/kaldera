package fdsnws

import (
	"encoding/xml"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// ImportStationXML reads FDSN StationXML 1.x into the stream inventory: the way a partner observatory that does not run
// kaldera joins the merged national inventory, and the inverse of StationXML. Every channel epoch becomes
// a stream epoch; the instrument sensitivity becomes its gain; response stages (poles and zeros, coefficients, FIR,
// polynomials, pure gains, decimation) are kept stage by stage, with the descriptions, comments, operators and
// equipment the inventory models. A response with a ResponseList stage is not representable and is reported,
// keeping the channel with its overall sensitivity only.
func ImportStationXML(r io.Reader, source string) (*inventory.Inventory, []string, error) {
	var doc sxRoot
	dec := xml.NewDecoder(io.LimitReader(r, 256<<20))
	if err := dec.Decode(&doc); err != nil {
		return nil, nil, fmt.Errorf("stationxml: %w", err)
	}
	inv := &inventory.Inventory{Source: source}
	if inv.Source == "" {
		inv.Source = doc.Source
	}
	var warnings []string
	for _, n := range doc.Networks {
		net := inventory.Network{Code: n.Code, Description: n.Description}
		var err error
		if net.Start, net.End, err = sxEpoch(n.StartDate, n.EndDate); err != nil {
			return nil, nil, fmt.Errorf("network %s: %w", n.Code, err)
		}
		if net.Comments, err = commentsFrom(n.Comments); err != nil {
			return nil, nil, fmt.Errorf("network %s: %w", n.Code, err)
		}
		net.Operators = operatorsFrom(n.Operators)
		for _, st := range n.Stations {
			sta, err := sxStationFrom(st)
			if err != nil {
				return nil, nil, fmt.Errorf("station %s.%s: %w", n.Code, st.Code, err)
			}
			for _, ch := range st.Channels {
				x, warn, err := sxStream(n.Code, st.Code, ch)
				if err != nil {
					return nil, nil, fmt.Errorf("channel %s.%s.%s.%s: %w", n.Code, st.Code, ch.LocationCode, ch.Code, err)
				}
				for _, w := range warn {
					warnings = append(warnings, fmt.Sprintf("%s: %s", x.SID, w))
				}
				sta.Streams = append(sta.Streams, x)
			}
			net.Stations = append(net.Stations, sta)
		}
		inv.Networks = append(inv.Networks, net)
	}
	if err := inv.Check(); err != nil {
		return nil, nil, err
	}
	return inv, warnings, nil
}

func sxTime(v string) (*time.Time, error) {
	if v == "" {
		return nil, nil
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05.999999999", "2006-01-02T15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, v); err == nil {
			t = t.UTC()
			return &t, nil
		}
	}
	return nil, fmt.Errorf("bad time %q", v)
}

func sxEpoch(start, end string) (*time.Time, *time.Time, error) {
	s, err := sxTime(start)
	if err != nil {
		return nil, nil, err
	}
	e, err := sxTime(end)
	return s, e, err
}

func sxStationFrom(st sxStation) (inventory.Station, error) {
	sta := inventory.Station{Code: st.Code, Name: st.Site.Name, Description: st.Description, Latitude: st.Latitude,
		Longitude: st.Longitude, ElevationM: st.Elevation, Restricted: strings.EqualFold(st.RestrictedStatus, "closed"),
		Vault: st.Vault, Geology: st.Geology, Operators: operatorsFrom(st.Operators)}
	var err error
	if sta.Start, sta.End, err = sxEpoch(st.StartDate, st.EndDate); err != nil {
		return sta, err
	}
	if site := (inventory.Site{Description: st.Site.Description, Town: st.Site.Town, County: st.Site.County,
		Region: st.Site.Region, Country: st.Site.Country}); site != (inventory.Site{}) {
		sta.Site = &site
	}
	for _, e := range st.Equipment {
		eq, err := equipFrom(e)
		if err != nil {
			return sta, err
		}
		sta.Equipment = append(sta.Equipment, eq)
	}
	sta.Comments, err = commentsFrom(st.Comments)
	return sta, err
}

func equipFrom(e sxEquip) (inventory.Equipment, error) {
	out := inventory.Equipment{ResourceID: e.ResourceID, Type: e.Type, Description: e.Description,
		Manufacturer: e.Manufacturer, Vendor: e.Vendor, Model: e.Model, SerialNumber: e.SerialNumber}
	var err error
	if out.InstallationDate, out.RemovalDate, err = sxEpoch(e.InstallationDate, e.RemovalDate); err != nil {
		return out, err
	}
	for _, v := range e.CalibrationDates {
		t, err := sxTime(v)
		if err != nil {
			return out, err
		}
		if t != nil {
			out.CalibrationDates = append(out.CalibrationDates, *t)
		}
	}
	return out, nil
}

// describedEquipFrom splits a sensor or datalogger into its description and the rest of its record, nil when
// the description is all there is.
func describedEquipFrom(e *sxEquip) (string, *inventory.Equipment, error) {
	if e == nil {
		return "", nil, nil
	}
	eq, err := equipFrom(*e)
	if err != nil {
		return "", nil, err
	}
	description := eq.Description
	eq.Description = ""
	if eq.Type == "" && eq.Manufacturer == "" && eq.Vendor == "" && eq.Model == "" && eq.SerialNumber == "" &&
		eq.ResourceID == "" && eq.InstallationDate == nil && eq.RemovalDate == nil && len(eq.CalibrationDates) == 0 {
		return description, nil, nil
	}
	return description, &eq, nil
}

func commentsFrom(cs []sxComment) ([]inventory.Comment, error) {
	var out []inventory.Comment
	for _, c := range cs {
		ic := inventory.Comment{ID: c.ID, Subject: c.Subject, Value: c.Value}
		var err error
		if ic.Begin, ic.End, err = sxEpoch(c.Begin, c.End); err != nil {
			return nil, fmt.Errorf("comment: %w", err)
		}
		for _, p := range c.Authors {
			ic.Authors = append(ic.Authors, personFrom(p))
		}
		out = append(out, ic)
	}
	return out, nil
}

func operatorsFrom(ops []sxOperator) []inventory.Operator {
	var out []inventory.Operator
	for _, o := range ops {
		op := inventory.Operator{Agency: o.Agency, WebSite: o.WebSite}
		for _, p := range o.Contacts {
			op.Contacts = append(op.Contacts, personFrom(p))
		}
		out = append(out, op)
	}
	return out
}

func personFrom(p sxPerson) inventory.Person {
	out := inventory.Person{Names: p.Names, Agencies: p.Agencies, Emails: p.Emails}
	for _, ph := range p.Phones {
		out.Phones = append(out.Phones, inventory.Phone{Description: ph.Description, CountryCode: ph.CountryCode,
			AreaCode: ph.AreaCode, Number: ph.PhoneNumber})
	}
	return out
}

func sxStream(net, sta string, ch sxChannel) (inventory.Stream, []string, error) {
	sid, err := mseed3.SID(net, sta, ch.LocationCode, ch.Code)
	if err != nil {
		return inventory.Stream{}, nil, err
	}
	x := inventory.Stream{SID: sid, Kind: inventory.KindWaveform, Location: ch.LocationCode, Channel: ch.Code,
		DepthM: ch.Depth, Description: ch.Description, Types: ch.Types}
	if ch.SampleRate == nil || *ch.SampleRate <= 0 {
		x.Kind = inventory.KindLog
	} else {
		x.SampleRate = *ch.SampleRate
	}
	if ch.Azimuth != nil {
		x.AzimuthDeg = *ch.Azimuth
	}
	if ch.Dip != nil {
		x.DipDeg = *ch.Dip
	}
	if x.Sensor, x.SensorEquipment, err = describedEquipFrom(ch.Sensor); err != nil {
		return x, nil, err
	}
	if x.Datalogger, x.DataloggerEquipment, err = describedEquipFrom(ch.DataLogger); err != nil {
		return x, nil, err
	}
	if ch.PreAmplifier != nil {
		e, err := equipFrom(*ch.PreAmplifier)
		if err != nil {
			return x, nil, err
		}
		x.PreAmplifier = &e
	}
	if x.Comments, err = commentsFrom(ch.Comments); err != nil {
		return x, nil, err
	}
	if x.Start, x.End, err = sxEpoch(ch.StartDate, ch.EndDate); err != nil {
		return x, nil, err
	}
	var warnings []string
	r := ch.Response
	if r == nil || x.Kind != inventory.KindWaveform {
		return x, warnings, nil
	}
	resp := &inventory.Response{}
	if s := r.Sensitivity; s != nil {
		x.Gain, x.GainFrequency, x.GainUnit = s.Value, s.Frequency, s.InputUnits.Name
		resp.InputUnits, resp.InputUnitsDescription = s.InputUnits.Name, s.InputUnits.Description
		resp.OutputUnits, resp.OutputUnitsDescription = s.OutputUnits.Name, s.OutputUnits.Description
		resp.Sensitivity, resp.Frequency = s.Value, s.Frequency
	}
	if p := r.Polynomial; p != nil {
		st := polynomialFrom(*p)
		resp.Polynomial = &st
		resp.InputUnits, resp.InputUnitsDescription = st.InputUnits, st.InputUnitsDescription
	}
	if len(r.Stages) == 0 && resp.Polynomial == nil {
		return x, warnings, nil
	}
	for _, s := range r.Stages {
		if s.ResponseList != nil {
			return x, append(warnings, fmt.Sprintf("stage %d is a response list, which the inventory cannot hold; overall sensitivity kept", s.Number)), nil
		}
		resp.Stages = append(resp.Stages, stageFrom(s))
	}
	x.Response = resp
	return x, warnings, nil
}

func stageFrom(s sxStage) inventory.Stage {
	if s.Polynomial != nil {
		return polynomialFrom(*s.Polynomial)
	}
	st := inventory.Stage{Kind: inventory.StageGain}
	if g := s.StageGain; g != nil {
		st.Gain, st.GainFrequency = g.Value, g.Frequency
	}
	units := func(name, description string, in, out sxUnits) {
		st.Name, st.Description = name, description
		st.InputUnits, st.InputUnitsDescription = in.Name, in.Description
		st.OutputUnits, st.OutputUnitsDescription = out.Name, out.Description
	}
	switch {
	case s.PolesZeros != nil:
		pz := s.PolesZeros
		st.Kind = inventory.StagePAZ
		units(pz.Name, pz.Description, pz.InputUnits, pz.OutputUnits)
		st.Transfer, st.NormalizationFactor, st.NormalizationFrequency = pz.Transfer, pz.NormalizationFactor, pz.NormalizationFrequency
		for _, z := range pz.Zeros {
			st.Zeros = append(st.Zeros, [2]float64{z.Real, z.Imaginary})
		}
		for _, p := range pz.Poles {
			st.Poles = append(st.Poles, [2]float64{p.Real, p.Imaginary})
		}
	case s.FIR != nil:
		f := s.FIR
		st.Kind, st.Symmetry = inventory.StageFIR, f.Symmetry
		units(f.Name, f.Description, f.InputUnits, f.OutputUnits)
		for _, c := range f.Coefficients {
			st.Coefficients = append(st.Coefficients, c.Value)
		}
	case s.Coefficients != nil:
		c := s.Coefficients
		st.Kind, st.Transfer = inventory.StageCoefficients, c.Transfer
		units(c.Name, c.Description, c.InputUnits, c.OutputUnits)
		st.Numerators, st.Denominators = values(c.Numerators), values(c.Denominators)
	}
	if d := s.Decimation; d != nil {
		st.Decimation = &inventory.Decimation{InputSampleRate: d.InputSampleRate, Factor: d.Factor, Offset: d.Offset,
			Delay: d.Delay, Correction: d.Correction}
	}
	return st
}

func polynomialFrom(p sxPolynomial) inventory.Stage {
	return inventory.Stage{Kind: inventory.StagePolynomial, Name: p.Name, Description: p.Description,
		InputUnits: p.InputUnits.Name, InputUnitsDescription: p.InputUnits.Description,
		OutputUnits: p.OutputUnits.Name, OutputUnitsDescription: p.OutputUnits.Description,
		Coefficients: values(p.Coefficients),
		Approximation: &inventory.Approximation{Type: p.ApproximationType, FrequencyLower: p.FrequencyLowerBound,
			FrequencyUpper: p.FrequencyUpperBound, Lower: p.ApproximationLowerBound, Upper: p.ApproximationUpperBound,
			MaximumError: p.MaximumError}}
}

func values(vs []sxValue) []float64 {
	var out []float64
	for _, v := range vs {
		out = append(out, v.Value)
	}
	return out
}
