package sitedata

import (
	"encoding/json"
	"strings"
)

// A path names fields inside a record: "warning.group_ids", "variants[].whatsapp_reason" (every element of a list)
// or "consent.*.at" (every value of a map).

// walk calls fn with each map that holds the path's last field, and that field's name.
func walk(v any, path string, fn func(parent map[string]any, field string)) {
	walkSegs(v, strings.Split(path, "."), fn)
}

func walkSegs(v any, segs []string, fn func(map[string]any, string)) {
	m, ok := v.(map[string]any)
	if !ok {
		return
	}
	seg := segs[0]
	if len(segs) == 1 {
		fn(m, seg)
		return
	}
	var children []any
	switch name, list := strings.CutSuffix(seg, "[]"); {
	case seg == "*":
		for _, c := range m {
			children = append(children, c)
		}
	case list:
		l, _ := m[name].([]any)
		children = l
	default:
		children = []any{m[name]}
	}
	for _, c := range children {
		walkSegs(c, segs[1:], fn)
	}
}

func deletePath(v any, path string) {
	walk(v, path, func(m map[string]any, f string) { delete(m, f) })
}

// hasPath reports whether any value sits at the path.
func hasPath(v any, path string) bool {
	found := false
	walk(v, path, func(m map[string]any, f string) {
		if _, ok := m[f]; ok {
			found = true
		}
	})
	return found
}

// topField is the record field a diff path starts with: "thresholds" for "thresholds.flow.watch".
func topField(path string) string {
	if i := strings.IndexAny(path, ".["); i >= 0 {
		return path[:i]
	}
	return path
}

// plain turns any decoded value into the JSON model (maps, lists, float64, string, bool, nil), copying it.
func plain(v any) any {
	b, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	var out any
	_ = json.Unmarshal(b, &out)
	return out
}

func plainMap(v any) map[string]any {
	m, _ := plain(v).(map[string]any)
	return m
}
