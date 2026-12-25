package logship

import (
	"encoding/json"
	"regexp"
	"strings"
)

const (
	Debug   = "debug"
	Info    = "info"
	Warn    = "warn"
	Error   = "error"
	Unknown = "unknown"
)

func rank(level string) int {
	switch level {
	case Debug:
		return 0
	case Info:
		return 1
	case Warn:
		return 2
	case Error:
		return 3
	}
	return -1
}

var logfmtLevel = regexp.MustCompile(`(?i)(?:^|\s)(?:level|lvl|severity)="?([a-z]+)`)

// lineLevel reads the level of a JSON or logfmt line; ok is false when the line names none it knows.
func lineLevel(line string) (string, bool) {
	var raw string
	if t := strings.TrimSpace(line); strings.HasPrefix(t, "{") {
		var m map[string]json.RawMessage
		if json.Unmarshal([]byte(t), &m) == nil {
			for k, v := range m {
				if k = strings.ToLower(k); k == "level" || k == "lvl" || k == "severity" {
					_ = json.Unmarshal(v, &raw)
					break
				}
			}
		}
	} else if m := logfmtLevel.FindStringSubmatch(line); m != nil {
		raw = m[1]
	}
	l := normalise(raw)
	return l, l != Unknown
}

func normalise(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "trace", "debug":
		return Debug
	case "info", "notice":
		return Info
	case "warn", "warning":
		return Warn
	case "error", "err", "fatal", "panic", "critical", "crit", "alert", "emerg":
		return Error
	}
	return Unknown
}
