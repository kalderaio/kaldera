package assistant

import (
	"fmt"
	"maps"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// flatSchema merges a schema's allOf parts into it, so an object's properties are known in one place.
func flatSchema(s map[string]any) map[string]any {
	parts, ok := s["allOf"].([]any)
	if !ok {
		return s
	}
	out := map[string]any{}
	props := map[string]any{}
	var required []any
	merge := func(m map[string]any) {
		for k, v := range m {
			switch k {
			case "allOf":
			case "properties":
				if p, ok := v.(map[string]any); ok {
					maps.Copy(props, p)
				}
			case "required":
				if r, ok := v.([]any); ok {
					required = append(required, r...)
				}
			default:
				out[k] = v
			}
		}
	}
	merge(s)
	for _, p := range parts {
		if m, ok := p.(map[string]any); ok {
			merge(flatSchema(m))
		}
	}
	if len(props) > 0 {
		out["type"] = "object"
		out["properties"] = props
	}
	if len(required) > 0 {
		out["required"] = required
	}
	return out
}

// checkValue holds a decoded JSON value to a request schema: types, enums, lengths, ranges, formats and, on objects
// with properties, no keys the schema does not name unless additionalProperties allows them.
func checkValue(schema any, v any, path string) error {
	s, ok := schema.(map[string]any)
	if !ok {
		return nil
	}
	s = flatSchema(s)
	name := path
	if name == "" {
		name = "fields"
	}
	for _, key := range []string{"oneOf", "anyOf"} {
		if alts, ok := s[key].([]any); ok {
			var first error
			for _, a := range alts {
				err := checkValue(a, v, path)
				if err == nil {
					first = nil
					break
				}
				if first == nil {
					first = err
				}
			}
			if first != nil {
				return first
			}
		}
	}
	if c, ok := s["const"]; ok && fmt.Sprint(c) != fmt.Sprint(v) {
		return fmt.Errorf("%s must be %v", name, c)
	}
	if enum, ok := s["enum"].([]any); ok && !slices.ContainsFunc(enum, func(e any) bool { return e == v || (e != nil && v != nil && fmt.Sprint(e) == fmt.Sprint(v)) }) {
		return fmt.Errorf("%s is not one of the allowed values", name)
	}
	t := s["type"]
	if t == nil && s["properties"] != nil {
		t = "object"
	}
	if t != nil && !typeFits(t, v) {
		return fmt.Errorf("%s has the wrong type", name)
	}
	switch x := v.(type) {
	case string:
		n := utf8.RuneCountInString(x)
		if most, ok := s["maxLength"].(float64); ok && float64(n) > most {
			return fmt.Errorf("%s is longer than %d characters", name, int(most))
		}
		if least, ok := s["minLength"].(float64); ok && float64(n) < least {
			return fmt.Errorf("%s is shorter than %d characters", name, int(least))
		}
		switch s["format"] {
		case "date":
			if _, err := time.Parse(time.DateOnly, x); err != nil {
				return fmt.Errorf("%s must be a date (YYYY-MM-DD)", name)
			}
		case "date-time":
			if _, err := time.Parse(time.RFC3339, x); err != nil {
				return fmt.Errorf("%s must be an RFC 3339 time", name)
			}
		}
	case float64:
		if least, ok := s["minimum"].(float64); ok && x < least {
			return fmt.Errorf("%s is below %v", name, least)
		}
		if most, ok := s["maximum"].(float64); ok && x > most {
			return fmt.Errorf("%s is above %v", name, most)
		}
	case []any:
		if most, ok := s["maxItems"].(float64); ok && float64(len(x)) > most {
			return fmt.Errorf("%s holds at most %d items", name, int(most))
		}
		if least, ok := s["minItems"].(float64); ok && float64(len(x)) < least {
			return fmt.Errorf("%s holds at least %d items", name, int(least))
		}
		for i, e := range x {
			if err := checkValue(s["items"], e, fmt.Sprintf("%s[%d]", name, i)); err != nil {
				return err
			}
		}
	case map[string]any:
		props, _ := s["properties"].(map[string]any)
		for _, r := range asList(s["required"]) {
			if k, ok := r.(string); ok {
				if _, has := x[k]; !has {
					return fmt.Errorf("%s is required", join(path, k))
				}
			}
		}
		keys := slices.Sorted(maps.Keys(x))
		for _, k := range keys {
			if p, ok := props[k]; ok {
				if err := checkValue(p, x[k], join(path, k)); err != nil {
					return err
				}
				continue
			}
			switch extra := s["additionalProperties"].(type) {
			case bool:
				if !extra {
					return fmt.Errorf("%s is not a field of this draft", join(path, k))
				}
			case map[string]any:
				if err := checkValue(extra, x[k], join(path, k)); err != nil {
					return err
				}
			default:
				if props != nil {
					return fmt.Errorf("%s is not a field of this draft", join(path, k))
				}
			}
		}
	}
	return nil
}

func join(path, key string) string {
	if path == "" {
		return key
	}
	return path + "." + key
}

// fieldSummary names an object schema's fields for the model, with enums and nested objects, in a stable order.
func fieldSummary(schema map[string]any) string {
	props, _ := flatSchema(schema)["properties"].(map[string]any)
	names := make([]string, 0, len(props))
	for k := range props {
		names = append(names, k)
	}
	sort.Strings(names)
	parts := make([]string, 0, len(names))
	for _, k := range names {
		parts = append(parts, k+valueSummary(props[k]))
	}
	return strings.Join(parts, ", ")
}

func valueSummary(v any) string {
	s, ok := v.(map[string]any)
	if !ok {
		return ""
	}
	s = flatSchema(s)
	for _, key := range []string{"oneOf", "anyOf"} {
		if alts, ok := s[key].([]any); ok {
			for _, a := range alts {
				if out := valueSummary(a); out != "" {
					return out
				}
			}
		}
	}
	if enum, ok := s["enum"].([]any); ok {
		vals := make([]string, 0, len(enum))
		for _, e := range enum {
			vals = append(vals, fmt.Sprint(e))
		}
		return " (" + strings.Join(vals, "|") + ")"
	}
	if s["format"] != nil {
		return " (" + fmt.Sprint(s["format"]) + ")"
	}
	if _, ok := s["properties"].(map[string]any); ok {
		return " {" + fieldSummary(s) + "}"
	}
	if items, ok := s["items"].(map[string]any); ok {
		return "[]" + valueSummary(items)
	}
	return ""
}
