// Package programcfg checks the configuration a station program is given; the agent passes each entry to the
// program as the environment variable KALDERA_CONFIG_<KEY>.
package programcfg

import (
	"fmt"
	"regexp"
	"strings"
)

const (
	MaxKeys       = 50
	MaxValueBytes = 4 << 10
)

var keyPattern = regexp.MustCompile(`^[A-Z0-9_]{1,64}$`)

// Normalize upper-cases the keys, since environment variable names are conventionally upper case, and refuses
// invalid keys, two keys that differ only in case, too many keys, and values that are too long or hold a NUL byte
// (which an environment variable cannot carry).
func Normalize(cfg map[string]string) (map[string]string, error) {
	if len(cfg) == 0 {
		return nil, nil
	}
	if len(cfg) > MaxKeys {
		return nil, fmt.Errorf("config: at most %d keys", MaxKeys)
	}
	out := make(map[string]string, len(cfg))
	for k, v := range cfg {
		key := strings.ToUpper(k)
		if !keyPattern.MatchString(key) {
			return nil, fmt.Errorf("config: key %q must be 1 to 64 letters, digits and underscores", k)
		}
		if _, dup := out[key]; dup {
			return nil, fmt.Errorf("config: key %q is given twice", key)
		}
		if len(v) > MaxValueBytes {
			return nil, fmt.Errorf("config: the value of %s is longer than %d bytes", key, MaxValueBytes)
		}
		if strings.ContainsRune(v, 0) {
			return nil, fmt.Errorf("config: the value of %s holds a NUL byte", key)
		}
		out[key] = v
	}
	return out, nil
}
