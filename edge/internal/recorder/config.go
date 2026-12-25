// Package recorder keeps a rolling video buffer per camera at the station, either recording the camera itself with
// ffmpeg or indexing the folder a recorder (NVR) writes, reports what each buffer holds, and uploads the windows the
// platform asks for.
package recorder

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
)

// Config is one camera's buffer.
type Config struct {
	SID string `json:"sid"`
	Dir string `json:"dir"`
	// Record, when set, has the agent record the camera into Dir; without it Dir is a recorder's folder, read only.
	Record      *Record  `json:"record,omitempty"`
	Keep        Duration `json:"keep"`      // default 168h; only files the agent recorded are removed
	MaxBytes    int64    `json:"max_bytes"` // 0: no cap
	Patterns    []string `json:"patterns"`  // default *.mp4
	Timing      string   `json:"timing"`    // "name" (default, the file's start in its name) or "mtime" (its end)
	Period      Duration `json:"period"`    // a file's span when timing needs it; default the segment length or 60s
	StableAfter Duration `json:"stable_after"`
	ContentType string   `json:"content_type"` // default video/mp4
}

// Record is how the agent pulls the camera's stream.
type Record struct {
	URL          string   `json:"url"`
	Username     string   `json:"username"`
	PasswordFile string   `json:"password_file"`
	Transport    string   `json:"transport"` // tcp (default) or udp, for RTSP
	Segment      Duration `json:"segment"`   // default 60s
	Password     string   `json:"-"`
}

// Duration is a Go duration string ("90s", "168h") or, as in the segment collectors' configuration, nanoseconds.
type Duration time.Duration

func (d *Duration) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err == nil {
		v, err := time.ParseDuration(s)
		if err != nil {
			return err
		}
		*d = Duration(v)
		return nil
	}
	var n int64
	if err := json.Unmarshal(b, &n); err != nil {
		return fmt.Errorf("duration: want a string such as \"60s\" or nanoseconds: %s", b)
	}
	*d = Duration(n)
	return nil
}

func (d Duration) MarshalJSON() ([]byte, error) { return json.Marshal(time.Duration(d).String()) }

// Load reads the configurations and each camera's password file.
func Load(path string) ([]Config, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var cfgs []Config
	if err := json.Unmarshal(b, &cfgs); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for i := range cfgs {
		c := &cfgs[i]
		if err := c.validate(); err != nil {
			return nil, fmt.Errorf("recording %d: %w", i, err)
		}
		if seen[c.SID] {
			return nil, fmt.Errorf("recording %d: %s is listed twice", i, c.SID)
		}
		seen[c.SID] = true
		if r := c.Record; r != nil && r.PasswordFile != "" {
			pw, err := os.ReadFile(r.PasswordFile)
			if err != nil {
				return nil, fmt.Errorf("%s: password file: %w", c.SID, err)
			}
			r.Password = strings.TrimSpace(string(pw))
		}
	}
	return cfgs, nil
}

func (c *Config) validate() error {
	if c.SID == "" || c.Dir == "" {
		return errors.New("sid and dir are required")
	}
	switch c.Timing {
	case "", "name", "mtime":
	default:
		return fmt.Errorf("unknown timing %q", c.Timing)
	}
	if r := c.Record; r != nil {
		if r.URL == "" {
			return errors.New("record.url is required")
		}
		switch r.Transport {
		case "", "tcp", "udp":
		default:
			return fmt.Errorf("unknown record.transport %q", r.Transport)
		}
		if c.Timing == "mtime" {
			return errors.New("a recording the agent makes is timed by name")
		}
	}
	return nil
}

func (c *Config) source() string {
	if c.Record != nil {
		return "agent"
	}
	return "nvr"
}

func (c *Config) keep() time.Duration {
	if c.Keep > 0 {
		return time.Duration(c.Keep)
	}
	return 168 * time.Hour
}

func (c *Config) patterns() []string {
	if len(c.Patterns) > 0 {
		return c.Patterns
	}
	return []string{"*.mp4"}
}

func (c *Config) period() time.Duration {
	if c.Period > 0 {
		return time.Duration(c.Period)
	}
	return c.segment()
}

func (c *Config) segment() time.Duration {
	if c.Record != nil && c.Record.Segment > 0 {
		return time.Duration(c.Record.Segment)
	}
	return time.Minute
}

func (c *Config) stableAfter() time.Duration {
	if c.StableAfter > 0 {
		return time.Duration(c.StableAfter)
	}
	return 30 * time.Second
}

func (c *Config) contentType() string {
	if c.ContentType != "" {
		return c.ContentType
	}
	return "video/mp4"
}
