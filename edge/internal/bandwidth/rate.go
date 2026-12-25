// Package bandwidth keeps bulk uploads (video) from crowding out observations on a slow link: a shared token bucket
// caps their rate, and they pause while observations wait to be sent.
package bandwidth

import (
	"fmt"
	"strconv"
	"strings"
)

// ParseRate reads a rate in bytes per second: "2Mbit", "500kbit", "64kbps", "1MB", "250kB" or plain bytes. "0" and
// "off" mean unlimited (0).
func ParseRate(s string) (float64, error) {
	s = strings.TrimSpace(s)
	if s == "" || s == "off" {
		return 0, nil
	}
	i := 0
	for i < len(s) && (s[i] >= '0' && s[i] <= '9' || s[i] == '.') {
		i++
	}
	n, err := strconv.ParseFloat(s[:i], 64)
	if err != nil || n < 0 {
		return 0, fmt.Errorf("bandwidth: bad rate %q", s)
	}
	unit := strings.TrimSuffix(strings.TrimSpace(s[i:]), "/s")
	if unit == "" {
		return n, nil
	}
	mult := 1.0
	switch strings.ToLower(unit[:1]) {
	case "k":
		mult, unit = 1e3, unit[1:]
	case "m":
		mult, unit = 1e6, unit[1:]
	case "g":
		mult, unit = 1e9, unit[1:]
	}
	switch {
	case strings.EqualFold(unit, "bit"), strings.EqualFold(unit, "bps"):
		return n * mult / 8, nil
	case unit == "B":
		return n * mult, nil
	}
	return 0, fmt.Errorf("bandwidth: bad rate %q (use e.g. 2Mbit, 500kbit or 1MB)", s)
}
