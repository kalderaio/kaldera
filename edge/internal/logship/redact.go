package logship

import (
	"regexp"
	"strings"
)

const redacted = "[REDACTED]"

var (
	bearerRE = regexp.MustCompile(`(?i)\b(bearer)\s+[A-Za-z0-9\-._~+/]+=*`)
	// A JSON member whose name holds a secret word; the value is a string or a scalar.
	jsonRE = regexp.MustCompile(`(?i)("[^"\\]*(?:token|password|secret|key)[^"\\]*"\s*:\s*)("(?:[^"\\]|\\.)*"|[^\s,}\]]+)`)
	// key=value (logfmt, URLs, free text) and key: value.
	kvRE = regexp.MustCompile(`(?i)\b([\w.-]*(?:token|password|secret|key)[\w.-]*)(=|:[ \t]*)("(?:[^"\\]|\\.)*"|\[REDACTED\]|[^\s,;&"')\]}]+)`)
)

// redactor removes secrets before a line leaves the station. It is best effort: it knows the station's own token
// and common shapes, not every way a program might print a secret.
type redactor struct {
	token string
}

func (r redactor) redact(line string) string {
	if len(r.token) >= 8 {
		line = strings.ReplaceAll(line, r.token, redacted)
	}
	line = bearerRE.ReplaceAllString(line, "${1} "+redacted)
	line = jsonRE.ReplaceAllString(line, `${1}"`+redacted+`"`)
	return kvRE.ReplaceAllString(line, "${1}${2}"+redacted)
}
