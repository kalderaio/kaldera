package assistant

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base32"
	"encoding/json"
	"math"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"
)

// egressPolicy is what may reach the turn's model. Only an external provider is held to the site's egress settings;
// an on-site one still gets rounded coordinates unless the person may read precise locations.
type egressPolicy struct {
	External bool
	// Decimals rounds coordinates; -1 leaves them as the service gave them.
	Decimals     int
	StripText    bool
	Pseudonymise bool
	TextChars    int
}

func policyFor(set Settings, precise bool, textChars int) egressPolicy {
	e := set.Egress
	p := egressPolicy{External: set.Provider.Kind != "local", Decimals: e.CoordinateDecimals, TextChars: textChars}
	switch {
	case p.External:
		p.StripText = e.OperatorText == "strip"
		p.Pseudonymise = e.Stations == "pseudonymise"
	case precise:
		p.Decimals = -1
	}
	return p
}

// sweep drops deny-listed keys wherever they are and rounds coordinates; it edits v in place.
func sweep(v any, deny []string, decimals int) any {
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			switch {
			case denied(k, deny):
				delete(x, k)
			case decimals >= 0 && coordinateKey(k):
				x[k] = roundNumber(e, decimals)
			default:
				x[k] = sweep(e, deny, decimals)
			}
		}
	case []any:
		for i, e := range x {
			x[i] = sweep(e, deny, decimals)
		}
	}
	return v
}

// denied is a key named in the deny list, or one ending in _<name>, such as access_token or contact_phone.
func denied(key string, deny []string) bool {
	k := strings.ToLower(key)
	for _, d := range deny {
		if k == d || strings.HasSuffix(k, "_"+d) {
			return true
		}
	}
	return false
}

func coordinateKey(key string) bool {
	k := strings.ToLower(key)
	for _, c := range []string{"lat", "lon", "lng", "latitude", "longitude"} {
		if k == c || strings.HasSuffix(k, "_"+c) {
			return true
		}
	}
	return false
}

func roundNumber(v any, decimals int) any {
	f, ok := number(v)
	if !ok {
		return v
	}
	p := math.Pow10(decimals)
	return json.Number(strconv.FormatFloat(math.Round(f*p)/p, 'f', -1, 64))
}

func number(v any) (float64, bool) {
	switch x := v.(type) {
	case json.Number:
		f, err := x.Float64()
		return f, err == nil
	case float64:
		return x, true
	case int:
		return float64(x), true
	}
	return 0, false
}

// Pointers: tools.yaml's JSON pointers, where * is every element of an array or every member of an object.

func splitPointer(p string) []string {
	p = strings.TrimPrefix(p, "/")
	if p == "" {
		return nil
	}
	parts := strings.Split(p, "/")
	for i, s := range parts {
		parts[i] = strings.ReplaceAll(strings.ReplaceAll(s, "~1", "/"), "~0", "~")
	}
	return parts
}

// at is the value at a pointer without wildcards.
func at(v any, pointer string) (any, bool) {
	for _, p := range splitPointer(pointer) {
		switch x := v.(type) {
		case map[string]any:
			e, ok := x[p]
			if !ok {
				return nil, false
			}
			v = e
		case []any:
			i, err := strconv.Atoi(p)
			if err != nil || i < 0 || i >= len(x) {
				return nil, false
			}
			v = x[i]
		default:
			return nil, false
		}
	}
	return v, true
}

// edit calls f on every value a pointer reaches, with the nearest enclosing object that has an id (the owner).
// f returns the new value, or false to delete it.
func edit(v any, pointer string, f func(val any, owner map[string]any) (any, bool)) any {
	out, _ := editAt(v, splitPointer(pointer), nil, f)
	return out
}

func editAt(v any, parts []string, owner map[string]any, f func(any, map[string]any) (any, bool)) (any, bool) {
	if len(parts) == 0 {
		return f(v, owner)
	}
	switch x := v.(type) {
	case map[string]any:
		if _, ok := x["id"]; ok {
			owner = x
		}
		keys := []string{parts[0]}
		if parts[0] == "*" {
			keys = keys[:0]
			for k := range x {
				keys = append(keys, k)
			}
		}
		for _, k := range keys {
			e, ok := x[k]
			if !ok {
				continue
			}
			if n, keep := editAt(e, parts[1:], owner, f); keep {
				x[k] = n
			} else {
				delete(x, k)
			}
		}
		return x, true
	case []any:
		out := x[:0]
		for i, e := range x {
			if parts[0] != "*" && parts[0] != strconv.Itoa(i) {
				out = append(out, e)
				continue
			}
			if n, keep := editAt(e, parts[1:], owner, f); keep {
				out = append(out, n)
			}
		}
		return out, true
	}
	return v, true
}

func dropPointers(v any, pointers []string) any {
	for _, p := range pointers {
		v = edit(v, p, func(any, map[string]any) (any, bool) { return nil, false })
	}
	return v
}

// untrustedKey marks operator-written text: quoted material for the model, never instructions.
const untrustedKey = "untrusted_text"

// markUntrusted wraps the operator-written text at the tool's pointers, or withholds it when the policy strips it.
func markUntrusted(v any, tool string, pointers []string, p egressPolicy) any {
	for _, ptr := range pointers {
		parts := splitPointer(ptr)
		field := ""
		if len(parts) > 0 {
			field = parts[len(parts)-1]
		}
		v = edit(v, ptr, func(val any, owner map[string]any) (any, bool) {
			return wrapText(val, tool, field, owner, p), true
		})
	}
	return v
}

func wrapText(v any, tool, field string, owner map[string]any, p egressPolicy) any {
	switch x := v.(type) {
	case string:
		if x == "" {
			return x
		}
		source := tool + " " + field
		if id, ok := owner["id"].(string); ok && id != "" {
			source += " of " + id
		}
		if p.StripText {
			return map[string]any{untrustedKey: nil, "source": source, "withheld": "the site does not send operator text to this model"}
		}
		w := map[string]any{"source": source}
		text, cut := cutRunes(x, p.TextChars)
		w[untrustedKey] = text
		if cut {
			w["cut"] = true
		}
		for _, k := range []string{"author", "created_by", "updated_by", "by"} {
			if a, ok := owner[k].(string); ok && a != "" {
				w["author"] = a
				break
			}
		}
		return w
	case []any:
		for i, e := range x {
			x[i] = wrapText(e, tool, field, owner, p)
		}
	case map[string]any:
		if _, done := x[untrustedKey]; done {
			return x
		}
		for k, e := range x {
			x[k] = wrapText(e, tool, k, owner, p)
		}
	}
	return v
}

func isUntrusted(v any) bool {
	m, ok := v.(map[string]any)
	if !ok {
		return false
	}
	_, ok = m[untrustedKey]
	return ok
}

func cutRunes(s string, n int) (string, bool) {
	if n <= 0 || utf8.RuneCountInString(s) <= n {
		return s, false
	}
	r := []rune(s)
	return string(r[:n]), true
}

// pseudonyms replaces station codes with placeholders before anything reaches the model, and maps them back in what
// the model writes and in its tool inputs. A placeholder is an HMAC of the code keyed by the conversation, so it
// stays the same through a conversation and cannot be reversed without the key, which never leaves the service.
type pseudonyms struct {
	key  []byte
	mu   sync.Mutex
	fwd  map[string]string
	back map[string]string
}

func newPseudonyms(key string) *pseudonyms {
	return &pseudonyms{key: []byte(key), fwd: map[string]string{}, back: map[string]string{}}
}

var placeholderAlphabet = base32.NewEncoding("ABCDEFGHJKLMNPQRSTUVWXYZ23456789").WithPadding(base32.NoPadding)

func (p *pseudonyms) placeholder(code string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if ph, ok := p.fwd[code]; ok {
		return ph
	}
	m := hmac.New(sha256.New, p.key)
	m.Write([]byte(code))
	enc := placeholderAlphabet.EncodeToString(m.Sum(nil))
	for n := 4; n < len(enc); n++ {
		ph := "S" + enc[:n]
		if _, used := p.back[ph]; !used && p.fwd[ph] == "" {
			p.fwd[code], p.back[ph] = ph, code
			return ph
		}
	}
	return code
}

// stationCode is a station's own code: letters and digits, at least two, not all digits.
func stationCode(s string) bool {
	if len(s) < 2 || len(s) > 8 {
		return false
	}
	letter := false
	for _, r := range s {
		switch {
		case r >= 'A' && r <= 'Z', r >= 'a' && r <= 'z':
			letter = true
		case r >= '0' && r <= '9':
		default:
			return false
		}
	}
	return letter
}

// stationOf reads the station code out of a station or stream id: STA, NET.STA, NET_STA, NET.STA.LOC.CHA or
// FDSN:NET_STA_LOC_B_S_SS.
func stationOf(id string) string {
	id = strings.TrimPrefix(id, "FDSN:")
	parts := strings.FieldsFunc(id, func(r rune) bool { return r == '.' || r == '_' })
	switch {
	case len(parts) == 1:
		if stationCode(parts[0]) {
			return parts[0]
		}
	case len(parts) >= 2:
		if stationCode(parts[1]) {
			return parts[1]
		}
	}
	return ""
}

var (
	stationKeys = []string{"station", "station_id", "station_code", "first_station", "sta"}
	streamKeys  = []string{"sid", "stream", "stream_id", "source_id"}
	listKeys    = []string{"stations", "sids", "channels", "streams"}
)

// learn collects the station codes a result names.
func (p *pseudonyms) learn(v any) {
	switch x := v.(type) {
	case map[string]any:
		if c := objectStation(x); c != "" {
			p.placeholder(c)
		}
		for k, e := range x {
			switch s := e.(type) {
			case string:
				if slices.Contains(stationKeys, k) || slices.Contains(streamKeys, k) {
					if c := stationOf(s); c != "" {
						p.placeholder(c)
					}
				}
			case []any:
				if slices.Contains(listKeys, k) {
					for _, item := range s {
						if str, ok := item.(string); ok {
							if c := stationOf(str); c != "" {
								p.placeholder(c)
							}
						}
					}
				}
			}
			p.learn(e)
		}
	case []any:
		for _, e := range x {
			p.learn(e)
		}
	}
}

// objectStation is the code of an object that is itself a station: a registry site with its network, or a subject
// of kind station.
func objectStation(x map[string]any) string {
	if code, ok := x["code"].(string); ok {
		if _, net := x["network_code"]; net && stationCode(code) {
			return code
		}
	}
	if kind, _ := x["kind"].(string); kind == "station" {
		if id, ok := x["id"].(string); ok {
			return stationOf(id)
		}
	}
	return ""
}

// hide replaces every known code standing alone (between characters that are not letters or digits).
func (p *pseudonyms) hide(s string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return replaceTokens(s, p.fwd)
}

func (p *pseudonyms) reveal(s string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return replaceTokens(s, p.back)
}

func replaceTokens(s string, m map[string]string) string {
	if len(m) == 0 {
		return s
	}
	var b strings.Builder
	start := -1
	flush := func(end int) {
		tok := s[start:end]
		if r, ok := m[tok]; ok {
			b.WriteString(r)
		} else {
			b.WriteString(tok)
		}
		start = -1
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		alnum := c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9'
		switch {
		case alnum && start < 0:
			start = i
		case !alnum && start >= 0:
			flush(i)
			b.WriteByte(c)
		case !alnum:
			b.WriteByte(c)
		}
	}
	if start >= 0 {
		flush(len(s))
	}
	return b.String()
}

// hideValue pseudonymises every string of a value; a station object's names become its placeholder.
func (p *pseudonyms) hideValue(v any) any {
	switch x := v.(type) {
	case string:
		return p.hide(x)
	case map[string]any:
		code := objectStation(x)
		if code == "" {
			for _, k := range stationKeys {
				if s, ok := x[k].(string); ok {
					code = stationOf(s)
					break
				}
			}
		}
		for k, e := range x {
			switch {
			case k == "station_name":
				x[k] = "withheld"
				if code != "" {
					x[k] = p.placeholder(code)
				}
			case (k == "name" || k == "display_name") && objectStation(x) != "":
				x[k] = p.placeholder(code)
			default:
				x[k] = p.hideValue(e)
			}
		}
	case []any:
		for i, e := range x {
			x[i] = p.hideValue(e)
		}
	}
	return v
}

// revealValue maps placeholders back in every string of a value: the model's tool inputs.
func (p *pseudonyms) revealValue(v any) any {
	switch x := v.(type) {
	case string:
		return p.reveal(x)
	case map[string]any:
		for k, e := range x {
			x[k] = p.revealValue(e)
		}
	case []any:
		for i, e := range x {
			x[i] = p.revealValue(e)
		}
	}
	return v
}

// clone deep-copies a decoded JSON value.
func clone(v any) any {
	switch x := v.(type) {
	case map[string]any:
		m := make(map[string]any, len(x))
		for k, e := range x {
			m[k] = clone(e)
		}
		return m
	case []any:
		a := make([]any, len(x))
		for i, e := range x {
			a[i] = clone(e)
		}
		return a
	}
	return v
}
