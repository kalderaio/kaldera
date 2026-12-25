package logs

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"time"
)

type Line struct {
	Time      string            `json:"time"`
	Service   string            `json:"service"`
	Station   string            `json:"station,omitempty"`
	Level     string            `json:"level"`
	Message   string            `json:"message"`
	RequestID string            `json:"request_id,omitempty"`
	Fields    map[string]string `json:"fields"`
	Raw       string            `json:"raw,omitempty"`
}

// ParseLine turns one stored line into a Line; labels are its stream's labels.
func ParseLine(ts time.Time, raw string, labels map[string]string) Line {
	l := Line{Time: ts.UTC().Format(time.RFC3339Nano), Service: labels["service"], Station: labels["station"], Fields: map[string]string{}}
	kv, ok := parseJSON(raw)
	if !ok {
		kv, ok = parseLogfmt(raw)
	}
	level := NormaliseLevel(labels["level"])
	if !ok {
		l.Message, l.Raw = raw, raw
		l.Level = level
		return l
	}
	if level == "unknown" {
		level = NormaliseLevel(kv["level"])
	}
	l.Level = level
	l.Message = raw
	for _, k := range []string{"msg", "message"} {
		if v, ok := kv[k]; ok {
			l.Message = v
			delete(kv, k)
			break
		}
	}
	l.RequestID = kv["request_id"]
	delete(kv, "request_id")
	delete(kv, "time")
	delete(kv, "level")
	if kv["service"] == l.Service {
		delete(kv, "service")
	}
	l.Fields = kv
	return l
}

func NormaliseLevel(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	if s == "warning" {
		s = "warn"
	}
	if slices.Contains(Levels, s) {
		return s
	}
	return "unknown"
}

func parseJSON(raw string) (map[string]string, bool) {
	raw = strings.TrimSpace(raw)
	if !strings.HasPrefix(raw, "{") {
		return nil, false
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		return nil, false
	}
	out := make(map[string]string, len(m))
	for k, v := range m {
		var s string
		if len(v) > 0 && v[0] == '"' && json.Unmarshal(v, &s) == nil {
			out[k] = s
		} else {
			out[k] = string(v)
		}
	}
	return out, true
}

// parseLogfmt accepts a line only when every token is key=value, so plain text is not mistaken for logfmt.
// Quoted values use Go quoting, as slog's text handler writes them.
func parseLogfmt(raw string) (map[string]string, bool) {
	out := map[string]string{}
	s := strings.TrimSpace(raw)
	for s != "" {
		eq := strings.IndexAny(s, "= \t\"")
		if eq <= 0 || s[eq] != '=' {
			return nil, false
		}
		key := s[:eq]
		s = s[eq+1:]
		var val string
		if strings.HasPrefix(s, `"`) {
			end := closingQuote(s)
			if end < 0 {
				return nil, false
			}
			v, err := strconv.Unquote(s[:end+1])
			if err != nil {
				return nil, false
			}
			val, s = v, s[end+1:]
			if s != "" && s[0] != ' ' && s[0] != '\t' {
				return nil, false
			}
		} else {
			end := strings.IndexAny(s, " \t")
			if end < 0 {
				end = len(s)
			}
			val, s = s[:end], s[end:]
			if strings.Contains(val, `"`) {
				return nil, false
			}
		}
		out[key] = val
		s = strings.TrimLeft(s, " \t")
	}
	return out, len(out) > 0
}

func closingQuote(s string) int {
	for i := 1; i < len(s); i++ {
		switch s[i] {
		case '\\':
			i++
		case '"':
			return i
		}
	}
	return -1
}
