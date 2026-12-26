// Package watchdog watches a Kaldera installation from another machine and tells people directly when it goes silent:
// none of its messages pass through Kaldera. See docs/operations/watchdog.md.
package watchdog

import (
	"bytes"
	"cmp"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
	_ "time/tzdata"
)

// Duration is written as "30s" or "10m" in the configuration.
type Duration time.Duration

func (d *Duration) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return fmt.Errorf("a duration is text such as \"30s\": %s", b)
	}
	v, err := time.ParseDuration(s)
	if err != nil {
		return err
	}
	if v < 0 {
		return fmt.Errorf("negative duration %q", s)
	}
	*d = Duration(v)
	return nil
}

type Config struct {
	// Name starts every message: the place that is being watched.
	Name        string         `json:"name"`
	Every       Duration       `json:"every"`
	FailAfter   int            `json:"fail_after"`
	RepeatEvery Duration       `json:"repeat_every"`
	Timezone    string         `json:"timezone"`
	DailyAt     string         `json:"daily_at"`
	CAFile      string         `json:"ca_file"`
	Listen      string         `json:"listen"`
	Checks      []CheckConfig  `json:"checks"`
	Notify      []NotifyConfig `json:"notify"`
	Ping        *PingConfig    `json:"ping"`

	loc    *time.Location
	client *http.Client
}

type CheckConfig struct {
	ID   string `json:"id"`
	Kind string `json:"kind"` // kaldera, http, beat
	URL  string `json:"url"`
	// Token: the service token of a kaldera check, or what a beat's sender must present.
	Token    string `json:"token"`
	Contains string `json:"contains"`
	// Within: how old a beat may be.
	Within Duration `json:"within"`
	// The oldest a kaldera check accepts; "0s" turns that part off.
	DataWithin   *Duration `json:"data_within"`
	HealthWithin *Duration `json:"health_within"`
	AlarmsWithin *Duration `json:"alarms_within"`
}

type NotifyConfig struct {
	ID   string `json:"id"`
	Kind string `json:"kind"` // telegram, email, webhook

	URL    string `json:"url"`
	Token  string `json:"token"`
	ChatID string `json:"chat_id"`

	Host     string   `json:"host"`
	Port     int      `json:"port"`
	Username string   `json:"username"`
	Password string   `json:"password"`
	From     string   `json:"from"`
	To       []string `json:"to"`
	// Plain allows a mail relay without TLS.
	Plain bool `json:"plain"`
}

type PingConfig struct {
	URL   string `json:"url"`
	Token string `json:"token"`
}

var idRE = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)

// Load reads the configuration. ${NAME} in a URL, token or password is the environment variable of that name, so the
// file itself holds no secret.
func Load(path string) (*Config, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	c, err := Parse(b, os.LookupEnv)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return c, nil
}

func Parse(b []byte, env func(string) (string, bool)) (*Config, error) {
	c := &Config{}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(c); err != nil {
		return nil, err
	}
	var errs []error
	bad := func(format string, a ...any) { errs = append(errs, fmt.Errorf(format, a...)) }
	expand := func(where string, s *string) {
		*s = envRE.ReplaceAllStringFunc(*s, func(m string) string {
			v, ok := env(m[2 : len(m)-1])
			if !ok || v == "" {
				bad("%s: environment variable %s is not set", where, m[2:len(m)-1])
			}
			return v
		})
	}
	address := func(where, s string) {
		if u, err := url.Parse(s); err != nil || u.Host == "" || u.Scheme != "http" && u.Scheme != "https" {
			bad("%s: url must be a full http or https address", where)
		}
	}

	if strings.TrimSpace(c.Name) == "" || strings.ContainsAny(c.Name, "\r\n") {
		bad("name is required: one line saying what is watched")
	}
	c.Every = cmp.Or(c.Every, Duration(30*time.Second))
	c.FailAfter = cmp.Or(c.FailAfter, 3)
	c.RepeatEvery = cmp.Or(c.RepeatEvery, Duration(time.Hour))
	c.DailyAt = cmp.Or(c.DailyAt, "08:00")
	c.Timezone = cmp.Or(c.Timezone, "UTC")
	if time.Duration(c.Every) < 5*time.Second {
		bad("every must be at least 5s")
	}
	if c.FailAfter < 1 {
		bad("fail_after must be at least 1")
	}
	if c.DailyAt != "off" {
		if _, err := time.Parse("15:04", c.DailyAt); err != nil {
			bad("daily_at must be a time such as \"08:00\", or \"off\"")
		}
	}
	var err error
	if c.loc, err = time.LoadLocation(c.Timezone); err != nil {
		bad("timezone: %v", err)
	}
	if c.client, err = newClient(c.CAFile); err != nil {
		bad("ca_file: %v", err)
	}

	if len(c.Checks) == 0 {
		bad("checks: at least one is required")
	}
	seen := map[string]bool{}
	for i := range c.Checks {
		k := &c.Checks[i]
		where := "check " + k.ID
		if !idRE.MatchString(k.ID) || seen[k.ID] {
			bad("check %q: id must be unique, in lower-case letters, digits and dashes", k.ID)
		}
		seen[k.ID] = true
		expand(where, &k.URL)
		expand(where, &k.Token)
		switch k.Kind {
		case "kaldera":
			k.URL = strings.TrimRight(k.URL, "/")
			address(where, k.URL)
			if k.Token == "" {
				bad("%s: token is required", where)
			}
			def := func(d **Duration, v time.Duration) {
				if *d == nil {
					x := Duration(v)
					*d = &x
				}
			}
			def(&k.DataWithin, 10*time.Minute)
			def(&k.HealthWithin, 2*time.Minute)
			def(&k.AlarmsWithin, 5*time.Minute)
		case "http":
			address(where, k.URL)
		case "beat":
			k.Within = cmp.Or(k.Within, Duration(5*time.Minute))
			if k.Token == "" {
				bad("%s: token is required", where)
			}
			if c.Listen == "" {
				bad("%s: listen is required to receive beats", where)
			}
		default:
			bad("%s: kind must be kaldera, http or beat", where)
		}
	}

	if len(c.Notify) == 0 {
		bad("notify: at least one is required")
	}
	seen = map[string]bool{}
	for i := range c.Notify {
		n := &c.Notify[i]
		where := "notify " + n.ID
		if !idRE.MatchString(n.ID) || seen[n.ID] {
			bad("notify %q: id must be unique, in lower-case letters, digits and dashes", n.ID)
		}
		seen[n.ID] = true
		expand(where, &n.URL)
		expand(where, &n.Token)
		expand(where, &n.Password)
		switch n.Kind {
		case "telegram":
			n.URL = strings.TrimRight(cmp.Or(n.URL, "https://api.telegram.org"), "/")
			address(where, n.URL)
			if n.Token == "" || n.ChatID == "" {
				bad("%s: token and chat_id are required", where)
			}
		case "webhook":
			address(where, n.URL)
		case "email":
			n.Port = cmp.Or(n.Port, 587)
			if n.Host == "" || len(n.To) == 0 {
				bad("%s: host and to are required", where)
			}
			for _, a := range append([]string{n.From}, n.To...) {
				if p, err := mail.ParseAddress(a); err != nil || p.Address != a {
					bad("%s: %q is not a plain email address", where, a)
				}
			}
			if n.Plain && n.Password != "" {
				bad("%s: a password is never sent without TLS", where)
			}
		default:
			bad("%s: kind must be telegram, email or webhook", where)
		}
	}
	if c.Ping != nil {
		expand("ping", &c.Ping.URL)
		expand("ping", &c.Ping.Token)
		address("ping", c.Ping.URL)
	}
	return c, errors.Join(errs...)
}

var envRE = regexp.MustCompile(`\$\{[A-Za-z_][A-Za-z0-9_]*\}`)

func newClient(caFile string) (*http.Client, error) {
	t := http.DefaultTransport.(*http.Transport).Clone()
	// A new connection each round, so that a check also covers DNS, routing and the TLS handshake.
	t.DisableKeepAlives = true
	t.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	c := &http.Client{Transport: t, Timeout: 20 * time.Second}
	if caFile == "" {
		return c, nil
	}
	pem, err := os.ReadFile(caFile)
	if err != nil {
		return nil, err
	}
	pool, err := x509.SystemCertPool()
	if err != nil {
		pool = x509.NewCertPool()
	}
	if !pool.AppendCertsFromPEM(pem) {
		return nil, errors.New("no certificate in " + caFile)
	}
	t.TLSClientConfig.RootCAs = pool
	return c, nil
}
