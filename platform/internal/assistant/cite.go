package assistant

import (
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

// Citation is one handle the answer may cite, as the contract's Citation has it.
type Citation struct {
	Handle string `json:"handle"`
	Label  string `json:"label"`
	Href   string `json:"href"`
}

// citeBook hands out a turn's handles: c1, c2, … in the order results are read, one per console route.
type citeBook struct {
	mu     sync.Mutex
	list   []Citation
	byHref map[string]int
}

func (b *citeBook) add(label, href string) string {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.byHref == nil {
		b.byHref = map[string]int{}
	}
	if i, ok := b.byHref[href]; ok {
		return b.list[i].Handle
	}
	h := "c" + strconv.Itoa(len(b.list)+1)
	b.byHref[href] = len(b.list)
	b.list = append(b.list, Citation{Handle: h, Label: label, Href: href})
	return h
}

var (
	citeGroupRe  = regexp.MustCompile(`\[([^\[\]]{1,200})\]`)
	citeHandleRe = regexp.MustCompile(`^c[1-9][0-9]*$`)
)

// used are the citations the text cites, in handle order; handles the turn never gave are left out and counted.
func (b *citeBook) used(text string) (out []Citation, unknown int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	seen := map[string]bool{}
	for _, g := range citeGroupRe.FindAllStringSubmatch(text, -1) {
		for _, h := range strings.FieldsFunc(g[1], func(r rune) bool { return r == ',' || r == ' ' || r == ';' }) {
			if !citeHandleRe.MatchString(h) || seen[h] {
				continue
			}
			seen[h] = true
			n, _ := strconv.Atoi(h[1:])
			if n > len(b.list) {
				unknown++
			}
		}
	}
	out = []Citation{}
	for _, c := range b.list {
		if seen[c.Handle] {
			out = append(out, c)
		}
	}
	return out, unknown
}

var placeholderRe = regexp.MustCompile(`\{(@?)([A-Za-z0-9_]+)\}`)

// fillCite builds a console route from a cite template. In the path every placeholder must have a value; in the
// query a pair whose placeholder has none is left out. {name} reads the call's input, {@field} the item's field.
func fillCite(tmpl string, input, item map[string]any) (string, bool) {
	if tmpl == "" {
		return "", false
	}
	value := func(at, name string) (string, bool) {
		src := input
		if at == "@" {
			src = item
		}
		return paramString(src[name])
	}
	path, query, _ := strings.Cut(tmpl, "?")
	ok := true
	path = placeholderRe.ReplaceAllStringFunc(path, func(m string) string {
		g := placeholderRe.FindStringSubmatch(m)
		v, has := value(g[1], g[2])
		if !has {
			ok = false
			return ""
		}
		return url.PathEscape(v)
	})
	if !ok {
		return "", false
	}
	var pairs []string
	for _, pair := range strings.Split(query, "&") {
		if pair == "" {
			continue
		}
		k, v, _ := strings.Cut(pair, "=")
		keep := true
		v = placeholderRe.ReplaceAllStringFunc(v, func(m string) string {
			g := placeholderRe.FindStringSubmatch(m)
			s, has := value(g[1], g[2])
			if !has {
				keep = false
			}
			return url.QueryEscape(s)
		})
		if keep {
			pairs = append(pairs, k+"="+v)
		}
	}
	if len(pairs) > 0 {
		path += "?" + strings.Join(pairs, "&")
	}
	return path, true
}

// paramString is a parameter's value as a URL carries it; absent, null and empty values have none.
func paramString(v any) (string, bool) {
	switch x := v.(type) {
	case nil:
		return "", false
	case string:
		return x, x != ""
	case json.Number:
		return x.String(), true
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64), true
	case bool:
		return strconv.FormatBool(x), true
	case []any:
		var parts []string
		for _, e := range x {
			if s, ok := paramString(e); ok {
				parts = append(parts, s)
			}
		}
		return strings.Join(parts, ","), len(parts) > 0
	}
	return "", false
}

// resultLabel names a whole result for the person: the tool's description and the parameters its route carries.
func resultLabel(t *Tool, input map[string]any) string {
	label := strings.TrimSuffix(t.Description, ".")
	var parts []string
	for _, m := range placeholderRe.FindAllStringSubmatch(t.Cite, -1) {
		if m[1] == "" {
			if s, ok := paramString(input[m[2]]); ok {
				parts = append(parts, m[2]+" "+s)
			}
		}
	}
	if len(parts) > 0 {
		label += " (" + strings.Join(parts, ", ") + ")"
	}
	return label
}

// itemLabel names one listed item by the first of its naming fields, with its type and time when it has them.
func itemLabel(item map[string]any) string {
	base := ""
	for _, k := range []string{"display_name", "title", "label", "code", "sid", "station_id", "id", "name"} {
		if s, ok := item[k].(string); ok && s != "" {
			base = s
			break
		}
	}
	var extra []string
	if s, ok := item["type"].(string); ok && s != "" && s != base {
		extra = append(extra, s)
	}
	for _, k := range []string{"time", "observed_at", "raised_at", "opened_at", "created_at", "start"} {
		if s, ok := item[k].(string); ok && s != "" {
			extra = append(extra, s)
			break
		}
	}
	if len(extra) > 0 {
		return fmt.Sprintf("%s · %s", base, strings.Join(extra, " · "))
	}
	return base
}
