package qc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"math"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
)

// Store keeps QC minutes in ClickHouse (table qc_minute).
type Store struct{ DB *clickhouse.Client }

const chTime = "2006-01-02 15:04:05"

type row struct {
	SID         string   `json:"sid"`
	Minute      string   `json:"minute"`
	SampleRate  float64  `json:"sample_rate"`
	Expected    int      `json:"expected"`
	Samples     int      `json:"samples"`
	Gaps        int      `json:"gaps"`
	Min         int32    `json:"min"`
	Max         int32    `json:"max"`
	Mean        float64  `json:"mean"`
	RMS         float64  `json:"rms"`
	Clipped     int      `json:"clipped"`
	Flat        uint8    `json:"flat"`
	LatencyHist []uint32 `json:"latency_hist"`
	LatencyMax  float64  `json:"latency_max"`
}

func (s *Store) Insert(ctx context.Context, ms []Minute) error {
	if len(ms) == 0 {
		return nil
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	for _, m := range ms {
		flat := uint8(0)
		if m.Flat {
			flat = 1
		}
		if err := enc.Encode(row{m.SID, m.Minute.UTC().Format(chTime), m.SampleRate, m.Expected, m.Samples, m.Gaps,
			m.Min, m.Max, finite(m.Mean), finite(m.RMS), m.Clipped, flat, m.LatencyHist, m.LatencyMax}); err != nil {
			return err
		}
	}
	return s.DB.InsertJSONEachRow(ctx, "qc_minute", b.Bytes())
}

func finite(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return v
}

// History returns each stream's RMS over its normal minutes since from, oldest first, for the baselines.
func (s *Store) History(ctx context.Context, from time.Time) (map[string][]float64, error) {
	out, err := s.DB.Query(ctx, `SELECT sid, groupArray(rms) AS rms FROM
		(SELECT sid, rms FROM qc_minute FINAL WHERE minute >= {from:DateTime} AND flat = 0 AND samples >= expected * 0.9
		 ORDER BY sid, minute) GROUP BY sid`, map[string]string{"from": from.UTC().Format(chTime)})
	if err != nil {
		return nil, err
	}
	res := map[string][]float64{}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 64<<20)
	for sc.Scan() {
		var r struct {
			SID string    `json:"sid"`
			RMS []float64 `json:"rms"`
		}
		if err := json.Unmarshal(sc.Bytes(), &r); err != nil {
			return nil, err
		}
		res[r.SID] = r.RMS
	}
	return res, sc.Err()
}

// Minutes returns one stream's minutes in [from, to), as JSON lines, for charts.
func (s *Store) Minutes(ctx context.Context, sid string, from, to time.Time, clippedOnly bool) ([]byte, error) {
	only := ""
	if clippedOnly {
		only = "AND clipped > 0 "
	}
	// Times leave as RFC 3339 UTC, the form every client parses, not ClickHouse's "YYYY-MM-DD hh:mm:ss".
	return s.DB.Query(ctx, `SELECT sid, formatDateTime(minute, '%Y-%m-%dT%H:%i:%SZ') AS minute, sample_rate, expected, samples, gaps, min, max, mean, rms, clipped, toBool(flat) AS flat,
		latency_hist, latency_max FROM qc_minute FINAL
		WHERE sid = {sid:String} AND minute >= {from:DateTime} AND minute < {to:DateTime} `+only+`ORDER BY minute
		SETTINGS prefer_column_name_to_alias = 1`,
		map[string]string{"sid": sid, "from": from.UTC().Format(chTime), "to": to.UTC().Format(chTime)})
}

// Totals is one stream's QC over a period.
type Totals struct {
	SID         string   `json:"sid"`
	Minutes     int      `json:"minutes"`
	Expected    int64    `json:"expected"`
	Samples     int64    `json:"samples"`
	Gaps        int64    `json:"gaps"`
	FlatMinutes int      `json:"flat_minutes"`
	Clipped     int64    `json:"clipped"`
	LatencyHist []uint32 `json:"latency_hist"`
	LatencyMax  float64  `json:"latency_max"`
}

// Totals sums every stream's minutes in [from, to).
func (s *Store) Totals(ctx context.Context, from, to time.Time) ([]Totals, error) {
	out, err := s.DB.Query(ctx, `SELECT sid, toUInt32(count()) AS minutes, toString(sum(expected)) AS expected,
		toString(sum(samples)) AS samples, toString(sum(gaps)) AS gaps, toUInt32(sum(flat)) AS flat_minutes,
		toString(sum(clipped)) AS clipped, sumForEach(latency_hist) AS latency_hist, max(latency_max) AS latency_max
		FROM qc_minute FINAL WHERE minute >= {from:DateTime} AND minute < {to:DateTime} GROUP BY sid ORDER BY sid`,
		map[string]string{"from": from.UTC().Format(chTime), "to": to.UTC().Format(chTime)})
	if err != nil {
		return nil, err
	}
	var res []Totals
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		var r struct {
			SID         string   `json:"sid"`
			Minutes     int      `json:"minutes"`
			Expected    string   `json:"expected"`
			Samples     string   `json:"samples"`
			Gaps        string   `json:"gaps"`
			FlatMinutes int      `json:"flat_minutes"`
			Clipped     string   `json:"clipped"`
			LatencyHist []uint32 `json:"latency_hist"`
			LatencyMax  float64  `json:"latency_max"`
		}
		if err := json.Unmarshal(sc.Bytes(), &r); err != nil {
			return nil, err
		}
		res = append(res, Totals{SID: r.SID, Minutes: r.Minutes, Expected: atoi(r.Expected), Samples: atoi(r.Samples),
			Gaps: atoi(r.Gaps), FlatMinutes: r.FlatMinutes, Clipped: atoi(r.Clipped), LatencyHist: r.LatencyHist, LatencyMax: r.LatencyMax})
	}
	return res, sc.Err()
}

// ArchivedWithin returns, per stream, the samples whose records reached the archive index within delay of their
// last sample, for records starting in [from, to). Only the object-store archive keeps stored_at.
func (s *Store) ArchivedWithin(ctx context.Context, from, to time.Time, delay time.Duration) (map[string]int64, error) {
	out, err := s.DB.Query(ctx, `SELECT sid, toString(sum(samples)) AS samples FROM
		(SELECT sid, start, samples, min(stored_at) AS stored, any(end) AS end FROM waveform_index
		 WHERE start >= {from:DateTime64(9)} AND start < {to:DateTime64(9)} GROUP BY sid, start, samples)
		WHERE stored <= end + toIntervalSecond({delay:UInt32}) GROUP BY sid`,
		map[string]string{"from": from.UTC().Format(chTime), "to": to.UTC().Format(chTime),
			"delay": strconv.Itoa(int(delay.Seconds()))})
	if err != nil {
		return nil, err
	}
	res := map[string]int64{}
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		var r struct {
			SID     string `json:"sid"`
			Samples string `json:"samples"`
		}
		if err := json.Unmarshal(sc.Bytes(), &r); err != nil {
			return nil, err
		}
		res[r.SID] = atoi(r.Samples)
	}
	return res, sc.Err()
}

func atoi(s string) int64 { v, _ := strconv.ParseInt(s, 10, 64); return v }

type sohRow struct {
	Station      string             `json:"station"`
	At           string             `json:"at"`
	BatteryV     *float64           `json:"battery_v"`
	TemperatureC *float64           `json:"temperature_c"`
	MassPos      map[string]float64 `json:"mass_pos"`
}

func (s *Store) InsertSOH(ctx context.Context, rs []SOHReading) error {
	if len(rs) == 0 {
		return nil
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	for _, r := range rs {
		mp := r.MassPos
		if mp == nil {
			mp = map[string]float64{}
		}
		if err := enc.Encode(sohRow{r.Station, r.At.UTC().Format("2006-01-02 15:04:05.000"), r.BatteryV, r.TemperatureC, mp}); err != nil {
			return err
		}
	}
	return s.DB.InsertJSONEachRow(ctx, "qc_soh", b.Bytes())
}

// SOHHistory returns one station's readings in [from, to) as JSON lines.
func (s *Store) SOHHistory(ctx context.Context, station string, from, to time.Time) ([]byte, error) {
	return s.DB.Query(ctx, `SELECT station, formatDateTime(at, '%Y-%m-%dT%H:%i:%S.%fZ') AS at, battery_v, temperature_c, mass_pos FROM qc_soh FINAL
		WHERE station = {station:String} AND at >= {from:DateTime64(3)} AND at < {to:DateTime64(3)} ORDER BY at
		SETTINGS prefer_column_name_to_alias = 1`,
		map[string]string{"station": station, "from": from.UTC().Format(chTime), "to": to.UTC().Format(chTime)})
}
