package planner

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/openkaldera/kaldera/platform/internal/api"
)

// Field readers. Each returns whether the field was in the body; a wrong type or value is a 400 with the
// message the contract's clients show.

func onlyFields(b map[string]any, allowed ...string) {
	for k := range b {
		if !slices.Contains(allowed, k) {
			api.BadField(k, "unknown field %s", k)
		}
	}
}

func text(b map[string]any, key string, required bool, max int) (string, bool) {
	v, ok := b[key]
	if !ok {
		if required {
			api.Required(key)
		}
		return "", false
	}
	s, isStr := v.(string)
	if !isStr {
		api.BadField(key, "%s must be a string", key)
	}
	s = strings.TrimSpace(s)
	if required && s == "" {
		api.Required(key)
	}
	if max > 0 && utf8.RuneCountInString(s) > max {
		api.BadField(key, "%s is longer than %d characters", key, max)
	}
	return s, true
}

func oneOf(b map[string]any, key string, values []string) (string, bool) {
	v, ok := b[key]
	if !ok {
		return "", false
	}
	s, isStr := v.(string)
	if !isStr || !slices.Contains(values, s) {
		api.BadField(key, "%s must be one of %s", key, strings.Join(values, ", "))
	}
	return s, true
}

// day reads a calendar day; null or "" clears it.
func day(b map[string]any, key string) (*string, bool) {
	v, ok := b[key]
	if !ok {
		return nil, false
	}
	if v == nil || v == "" {
		return nil, true
	}
	s, isStr := v.(string)
	if !isStr || !isDay(s) {
		api.BadField(key, "%s must be a date (YYYY-MM-DD)", key)
	}
	return &s, true
}

func stringList(b map[string]any, key string) ([]string, bool) {
	v, ok := b[key]
	if !ok {
		return nil, false
	}
	arr, isArr := v.([]any)
	if !isArr {
		api.BadField(key, "%s must be a list of non-empty strings", key)
	}
	out := []string{}
	for _, x := range arr {
		s, isStr := x.(string)
		s = strings.TrimSpace(s)
		if !isStr || s == "" {
			api.BadField(key, "%s must be a list of non-empty strings", key)
		}
		if !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out, true
}

func number(b map[string]any, key string, lo, hi float64) (float64, bool) {
	v, ok := b[key]
	if !ok {
		return 0, false
	}
	f, isNum := v.(float64)
	if !isNum || math.IsNaN(f) || math.IsInf(f, 0) || f < lo || f > hi {
		api.BadField(key, "%s must be a number from %s to %s", key, fmtNum(lo), fmtNum(hi))
	}
	return f, true
}

func fmtNum(f float64) string {
	if f == math.Trunc(f) {
		return fmt.Sprintf("%d", int64(f))
	}
	return fmt.Sprintf("%g", f)
}

func boolean(b map[string]any, key string) (bool, bool) {
	v, ok := b[key]
	if !ok {
		return false, false
	}
	x, isBool := v.(bool)
	if !isBool {
		api.BadField(key, "%s must be true or false", key)
	}
	return x, true
}

func list(b map[string]any, key string, max int, what string) ([]map[string]any, bool) {
	v, ok := b[key]
	if !ok {
		return nil, false
	}
	arr, isArr := v.([]any)
	if !isArr || (max > 0 && len(arr) > max) {
		if max > 0 {
			api.BadField(key, "%s must be a list of at most %d %s", key, max, what)
		}
		api.BadField(key, "%s must be a list", key)
	}
	out := make([]map[string]any, len(arr))
	for i, x := range arr {
		out[i] = asBody(x)
	}
	return out, true
}

// idOr keeps an item's id from the body, or makes one for a new item.
func idOr(b map[string]any, prefix string) string {
	if s, ok := b["id"].(string); ok && s != "" {
		return s
	}
	return api.NewID(prefix)
}
