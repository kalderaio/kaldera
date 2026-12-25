// Package segments collects segment files on a station or post: GNSS RINEX first, any file kind
// later (camera images, spectra). A collector watches a directory where the receiver (or its download tool) writes
// files, waits until each is complete, uploads it once with its time range and SHA-256, and remembers what it sent.
package segments

import (
	"bufio"
	"io"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// rinex3Name: SSSSMRCCC_S_YYYYDDDHHMM_PPU_FFU_TT.FMT[.gz], e.g. ST0100IDN_R_20263320100_01H_30S_MO.rnx
var rinex3Name = regexp.MustCompile(`^[A-Z0-9]{9}_[RSU]_(\d{4})(\d{3})(\d{2})(\d{2})_(\d{2})([MHDYU])_`)

// rinex2Name: ssssdddf.yyt[.Z|.gz], f the hour letter a-x (0 for a daily file), e.g. st01332b.26o
var rinex2Name = regexp.MustCompile(`^[a-z0-9]{4}(\d{3})([a-x0])\.(\d{2})[odnmgDO](\.(Z|gz))?$`)

// RINEXSpan returns the time range a RINEX file name covers, when the name follows RINEX 3 or RINEX 2 conventions.
func RINEXSpan(name string) (start time.Time, period time.Duration, ok bool) {
	base := name[strings.LastIndex(name, "/")+1:]
	if m := rinex3Name.FindStringSubmatch(base); m != nil {
		y, _ := strconv.Atoi(m[1])
		doy, _ := strconv.Atoi(m[2])
		hh, _ := strconv.Atoi(m[3])
		mm, _ := strconv.Atoi(m[4])
		n, _ := strconv.Atoi(m[5])
		unit := map[string]time.Duration{"M": time.Minute, "H": time.Hour, "D": 24 * time.Hour}[m[6]]
		if unit == 0 || doy < 1 || doy > 366 || hh > 23 || mm > 59 || n == 0 {
			return time.Time{}, 0, false
		}
		return time.Date(y, 1, 1, hh, mm, 0, 0, time.UTC).AddDate(0, 0, doy-1), time.Duration(n) * unit, true
	}
	if m := rinex2Name.FindStringSubmatch(base); m != nil {
		doy, _ := strconv.Atoi(m[1])
		yy, _ := strconv.Atoi(m[3])
		year := 2000 + yy
		if yy >= 80 {
			year = 1900 + yy
		}
		day := time.Date(year, 1, 1, 0, 0, 0, 0, time.UTC).AddDate(0, 0, doy-1)
		if m[2] == "0" {
			return day, 24 * time.Hour, true
		}
		return day.Add(time.Duration(m[2][0]-'a') * time.Hour), time.Hour, true
	}
	return time.Time{}, 0, false
}

// RINEXFirstObs reads "TIME OF FIRST OBS" (and "TIME OF LAST OBS" when present) from an uncompressed RINEX header.
func RINEXFirstObs(r io.Reader) (first, last time.Time, ok bool) {
	sc := bufio.NewScanner(io.LimitReader(r, 256<<10))
	for sc.Scan() {
		line := sc.Text()
		label := ""
		if len(line) > 60 {
			label = strings.TrimSpace(line[60:])
		}
		switch label {
		case "TIME OF FIRST OBS", "TIME OF LAST OBS":
			f := strings.Fields(line[:min(len(line), 60)])
			if len(f) < 6 {
				continue
			}
			var v [5]int
			for i := 0; i < 5; i++ {
				v[i], _ = strconv.Atoi(f[i])
			}
			sec, _ := strconv.ParseFloat(f[5], 64)
			t := time.Date(v[0], time.Month(v[1]), v[2], v[3], v[4], 0, 0, time.UTC).Add(time.Duration(sec * float64(time.Second)))
			if label == "TIME OF FIRST OBS" {
				first, ok = t, true
			} else {
				last = t
			}
		case "END OF HEADER":
			return first, last, ok
		}
	}
	return first, last, ok
}
