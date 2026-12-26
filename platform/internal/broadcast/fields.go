package broadcast

import (
	"math"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/openkaldera/kaldera/platform/internal/api"
)

// Field readers, with the messages the console shows. Each is lenient about absent and null values, as the
// contract's optional fields are.

func text(v any, field string, maxLen int) string {
	if v == nil {
		return ""
	}
	s, ok := v.(string)
	if !ok {
		api.BadField(field, "%s must be text", field)
	}
	if maxLen > 0 && utf8.RuneCountInString(s) > maxLen {
		api.BadField(field, "%s is longer than %d characters", field, maxLen)
	}
	return strings.TrimSpace(s)
}

func required(v any, field string, maxLen int) string {
	s := text(v, field, maxLen)
	if s == "" {
		api.Required(field)
	}
	return s
}

func oneOf(v any, allowed []string, field string, def string) string {
	if v == nil && def != "" {
		return def
	}
	s, ok := v.(string)
	if !ok || !slices.Contains(allowed, s) {
		api.BadField(field, "%s must be one of %s", field, strings.Join(allowed, ", "))
	}
	return s
}

func strList(v any, field string) []string {
	if v == nil {
		return []string{}
	}
	arr, ok := v.([]any)
	if !ok {
		api.BadField(field, "%s must be a list of text", field)
	}
	out := []string{}
	for _, x := range arr {
		s, ok := x.(string)
		if !ok {
			api.BadField(field, "%s must be a list of text", field)
		}
		out = append(out, s)
	}
	return out
}

func uniq(xs []string) []string {
	out := []string{}
	for _, x := range xs {
		if !slices.Contains(out, x) {
			out = append(out, x)
		}
	}
	return out
}

func objList(v any, field string) []map[string]any {
	if v == nil {
		return nil
	}
	arr, ok := v.([]any)
	if !ok {
		api.BadField(field, "%s must be a list", field)
	}
	out := make([]map[string]any, len(arr))
	for i, x := range arr {
		m, ok := x.(map[string]any)
		if !ok {
			api.BadField(field, "%s[%d] must be an object", field, i)
		}
		out[i] = m
	}
	return out
}

func intIn(v any, field string, lo, hi int, msg string) int {
	f, ok := v.(float64)
	if !ok || math.IsNaN(f) || f != math.Trunc(f) || f < float64(lo) || f > float64(hi) {
		api.BadField(field, "%s", msg)
	}
	return int(f)
}

func timeField(v any, field string) *time.Time {
	if v == nil || v == "" {
		return nil
	}
	s, ok := v.(string)
	if !ok {
		api.BadField(field, "%s is not a time", field)
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		api.BadField(field, "%s is not a time", field)
	}
	t = t.UTC()
	return &t
}
