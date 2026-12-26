package obslog

import (
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
)

func queryTime(v, key string) *time.Time {
	if v == "" {
		return nil
	}
	t, err := time.Parse(time.RFC3339, v)
	if err != nil {
		api.BadField(key, "%s must be a date-time", key)
	}
	return &t
}

// Body readers for the notice's elements: a present element must have the right type and value.

func optNumber(b map[string]any, key string, dst **float64) {
	v, ok := b[key]
	if !ok {
		return
	}
	if v == nil {
		*dst = nil
		return
	}
	f, isNum := v.(float64)
	if !isNum || math.IsNaN(f) || math.IsInf(f, 0) {
		api.BadField(key, "%s must be a number or null", key)
	}
	*dst = &f
}

func optTime(b map[string]any, key string, dst **time.Time) {
	v, ok := b[key]
	if !ok {
		return
	}
	if v == nil {
		*dst = nil
		return
	}
	s, isStr := v.(string)
	t, err := time.Parse(time.RFC3339, s)
	if !isStr || err != nil {
		api.BadField(key, "%s must be a date-time or null", key)
	}
	t = t.UTC()
	*dst = &t
}

func optString(b map[string]any, key string, dst *string, values []string) {
	v, ok := b[key]
	if !ok {
		return
	}
	s, isStr := v.(string)
	if !isStr {
		api.BadField(key, "%s must be a string", key)
	}
	if values != nil && !slices.Contains(values, s) {
		shown := strings.Join(values, ", ")
		if values[0] == "" {
			shown = `"", ` + strings.Join(values[1:], ", ")
		}
		api.BadField(key, "%s must be one of %s", key, shown)
	}
	if utf8Len(s) > 2000 {
		api.BadField(key, "%s is too long", key)
	}
	*dst = s
}

func utf8Len(s string) int { return len([]rune(s)) }

func optBool(b map[string]any, key string, dst *bool) {
	v, ok := b[key]
	if !ok {
		return
	}
	x, isBool := v.(bool)
	if !isBool {
		api.BadField(key, "%s must be a boolean", key)
	}
	*dst = x
}

func pick(b map[string]any, key string, values []string, dflt string) string {
	v, ok := b[key]
	if !ok || v == nil {
		return dflt
	}
	s, isStr := v.(string)
	if !isStr || !slices.Contains(values, s) {
		api.BadField(key, "%s must be one of %s", key, strings.Join(values, ", "))
	}
	return s
}

func queryInt(v, key string, dflt, lo, hi int) int {
	if v == "" {
		return dflt
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < lo || n > hi {
		api.BadField(key, "%s must be a whole number from %d to %d", key, lo, hi)
	}
	return n
}
