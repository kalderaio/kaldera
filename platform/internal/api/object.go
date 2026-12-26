package api

import (
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

const defaultMaxBody = 1 << 20

// Body reads the request's body, up to the server's MaxBody.
func (c *Call) Body() []byte {
	limit := c.server.MaxBody
	if limit <= 0 {
		limit = defaultMaxBody
	}
	b, err := io.ReadAll(http.MaxBytesReader(c.W, c.R.Body, limit))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		Refuse(apierr.BodyTooLarge, "the body is too large")
	}
	if err != nil {
		Refuse(apierr.InvalidBody, "the body could not be read")
	}
	return b
}

// Object reads the body as a JSON object; an empty body is an empty object when optional.
func (c *Call) Object(optional bool) Object {
	b := c.Body()
	if optional && len(strings.TrimSpace(string(b))) == 0 {
		return Object{}
	}
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		Refuse(apierr.InvalidBody, "the body must be a JSON object")
	}
	m, ok := v.(map[string]any)
	if !ok {
		Refuse(apierr.InvalidBody, "the body must be a JSON object")
	}
	return m
}

// Object is a JSON object from a request. Its readers refuse a wrong type or value with a message that names the field.
type Object map[string]any

// AsObject takes field's value as an object.
func AsObject(v any, field string) Object {
	m, ok := v.(map[string]any)
	if !ok {
		BadField(field, "%s must be a JSON object", field)
	}
	return m
}

func (b Object) Has(key string) bool {
	_, ok := b[key]
	return ok
}

func (b Object) Sub(key string) Object {
	v, ok := b[key]
	if !ok || v == nil {
		Required(key)
	}
	return AsObject(v, key)
}

// Text reads a trimmed string: nil when absent or null, which is refused when required.
func (b Object) Text(key string, maxLen int, required bool) *string {
	v, ok := b[key]
	if !ok || v == nil {
		if required {
			Required(key)
		}
		return nil
	}
	s, ok := v.(string)
	if !ok {
		BadField(key, "%s must be text", key)
	}
	s = strings.TrimSpace(s)
	if required && s == "" {
		Required(key)
	}
	if utf8.RuneCountInString(s) > maxLen {
		BadField(key, "%s must be at most %d characters", key, maxLen)
	}
	return &s
}

// OptText is an optional reference: absent keeps cur, null or "" clears it.
func (b Object) OptText(key string, maxLen int, cur *string) *string {
	if !b.Has(key) {
		return cur
	}
	s := b.Text(key, maxLen, false)
	if s == nil || *s == "" {
		return nil
	}
	return s
}

// Number reads a number in [lo, hi]: nil when absent or null, which is refused when required.
func (b Object) Number(key string, lo, hi float64, required bool) *float64 {
	v, ok := b[key]
	if !ok || v == nil {
		if required {
			Required(key)
		}
		return nil
	}
	f, ok := v.(float64)
	if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
		BadField(key, "%s must be a number", key)
	}
	if f < lo || f > hi {
		BadField(key, "%s must be between %s and %s", key, decimal(lo), decimal(hi))
	}
	return &f
}

// OptNumber: absent keeps cur, null clears it.
func (b Object) OptNumber(key string, lo, hi float64, cur *float64) *float64 {
	if !b.Has(key) {
		return cur
	}
	return b.Number(key, lo, hi, false)
}

func decimal(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

func (b Object) OneOf(key string, allowed []string, required bool) *string {
	v, ok := b[key]
	if !ok {
		if required {
			Required(key)
		}
		return nil
	}
	s, _ := v.(string)
	if !slices.Contains(allowed, s) {
		BadField(key, "%s must be one of %s", key, strings.Join(allowed, ", "))
	}
	return &s
}

// Bool is cur when absent.
func (b Object) Bool(key string, cur bool) bool {
	v, ok := b[key]
	if !ok {
		return cur
	}
	x, ok := v.(bool)
	if !ok {
		BadField(key, "%s must be true or false", key)
	}
	return x
}

// IDs reads a list of ids without repeats; nil when absent.
func (b Object) IDs(key string, most int) []string {
	v, ok := b[key]
	if !ok {
		return nil
	}
	list, ok := v.([]any)
	if !ok || len(list) > most {
		BadField(key, "%s must be a list of at most %d ids", key, most)
	}
	out := []string{}
	for _, x := range list {
		s, ok := x.(string)
		if !ok {
			BadField(key, "%s must be a list of at most %d ids", key, most)
		}
		if !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

// OptURL is an optional http or https address: absent keeps cur, null or "" clears it.
func (b Object) OptURL(key string, cur *string) *string {
	s := b.OptText(key, 500, cur)
	if s == nil || !b.Has(key) {
		return s
	}
	u, err := url.Parse(*s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || strings.ContainsAny(*s, " \t\n") {
		BadField(key, "%s must be an http or https address", key)
	}
	return s
}

// PastTime reads an RFC 3339 time no more than five minutes ahead: nil when absent or null, which is refused when
// required.
func (c *Call) PastTime(b Object, key string, required bool) *time.Time {
	v, ok := b[key]
	if !ok || v == nil {
		if required {
			Required(key)
		}
		return nil
	}
	s, _ := v.(string)
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		BadField(key, "%s must be an RFC 3339 time", key)
	}
	if t.After(c.Now.Add(5 * time.Minute)) {
		BadField(key, "%s cannot be in the future", key)
	}
	t = t.UTC()
	return &t
}
