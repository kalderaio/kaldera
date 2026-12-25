package events

// Alert routing: routes match alert transitions (or alerts left unacknowledged) to channels; every
// delivery is recorded, retried with backoff, and sent by the one replica that evaluates the rules. This file: the
// configuration; routing_message.go, routing_channels.go and routing_dispatch.go the rest.

import (
	"fmt"
	"net"
	"net/mail"
	"net/url"
	"regexp"
)

// Routing is the alert routing settings document: channels and the routes that send alerts to them.
type Routing struct {
	Language   string             `json:"language"` // id or en
	ConsoleURL string             `json:"console_url"`
	Channels   map[string]Channel `json:"channels"`
	Routes     []Route            `json:"routes"`
}

// Channel is where messages go. Secret names a file in the secret store (the bot token, the SMTP password, or
// the webhook URL); its value is read when sending and never stored, returned or logged.
type Channel struct {
	Kind     string   `json:"kind"` // telegram, email, webhook, slack
	ChatID   string   `json:"chat_id,omitempty"`
	To       []string `json:"to,omitempty"`
	SMTP     string   `json:"smtp,omitempty"` // host:port; STARTTLS when the server offers it
	From     string   `json:"from,omitempty"`
	Username string   `json:"username,omitempty"`
	Secret   string   `json:"secret,omitempty"`
}

// Route sends matching transitions to channels; with EscalateAfterS it instead sends once when a matching alert
// is still firing and unacknowledged that long after it started.
type Route struct {
	Name           string   `json:"name"`
	Volcanoes      []string `json:"volcanoes,omitempty"`
	Rules          []string `json:"rules,omitempty"`
	Severities     []string `json:"severities,omitempty"`
	Transitions    []string `json:"transitions,omitempty"`
	Channels       []string `json:"channels"`
	EscalateAfterS int      `json:"escalate_after_s,omitempty"`
}

var (
	channelKinds  = map[string]bool{"telegram": true, "email": true, "webhook": true, "slack": true}
	transitions   = map[string]bool{"firing": true, "updated": true, "acknowledged": true, "resolved": true}
	channelNameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)
	secretNameRe  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
)

func (r *Routing) resolve() error {
	if r.Channels == nil {
		r.Channels = map[string]Channel{}
	}
	if r.Routes == nil {
		r.Routes = []Route{}
	}
	if r.Language == "" {
		r.Language = "id"
	}
	if r.Language != "id" && r.Language != "en" {
		return fmt.Errorf("routing language must be id or en")
	}
	if r.ConsoleURL != "" {
		if u, err := url.Parse(r.ConsoleURL); err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
			return fmt.Errorf("console_url must be an http(s) URL")
		}
	}
	for name, c := range r.Channels {
		if !channelNameRe.MatchString(name) {
			return fmt.Errorf("channel %q: a name is lower-case letters, digits and dashes", name)
		}
		if !channelKinds[c.Kind] {
			return fmt.Errorf("channel %s: kind must be telegram, email, webhook or slack", name)
		}
		if c.Secret != "" && !secretNameRe.MatchString(c.Secret) {
			return fmt.Errorf("channel %s: secret is the name of a file in the secret store, not a path or a value", name)
		}
		switch c.Kind {
		case "telegram":
			if c.ChatID == "" || c.Secret == "" {
				return fmt.Errorf("channel %s (telegram) needs chat_id and the secret holding the bot token", name)
			}
		case "email":
			if len(c.To) == 0 || c.SMTP == "" || c.From == "" {
				return fmt.Errorf("channel %s (email) needs to, smtp and from", name)
			}
			if _, _, err := net.SplitHostPort(c.SMTP); err != nil {
				return fmt.Errorf("channel %s: smtp is host:port", name)
			}
			for _, a := range append([]string{c.From}, c.To...) {
				if _, err := mail.ParseAddress(a); err != nil {
					return fmt.Errorf("channel %s: %q is not an email address", name, a)
				}
			}
			if (c.Username == "") != (c.Secret == "") {
				return fmt.Errorf("channel %s (email): a username needs the secret holding its password, and a secret a username", name)
			}
		case "webhook", "slack":
			if c.Secret == "" {
				return fmt.Errorf("channel %s (%s) needs the secret holding its URL", name, c.Kind)
			}
		}
	}
	seen := map[string]bool{}
	for i := range r.Routes {
		rt := &r.Routes[i]
		if rt.Name == "" {
			rt.Name = fmt.Sprintf("route-%d", i+1)
		}
		if seen[rt.Name] {
			return fmt.Errorf("route %s appears twice", rt.Name)
		}
		seen[rt.Name] = true
		if len(rt.Channels) == 0 {
			return fmt.Errorf("route %s has no channels", rt.Name)
		}
		for _, c := range rt.Channels {
			if _, ok := r.Channels[c]; !ok {
				return fmt.Errorf("route %s names unknown channel %s", rt.Name, c)
			}
		}
		for _, s := range rt.Severities {
			if !severities[s] {
				return fmt.Errorf("route %s: unknown severity %s", rt.Name, s)
			}
		}
		if rt.EscalateAfterS < 0 || rt.EscalateAfterS > 7*24*3600 {
			return fmt.Errorf("route %s: escalate_after_s must be 0 to 604800", rt.Name)
		}
		if rt.EscalateAfterS == 0 && len(rt.Transitions) == 0 {
			rt.Transitions = []string{"firing", "resolved"}
		}
		for _, t := range rt.Transitions {
			if !transitions[t] {
				return fmt.Errorf("route %s: unknown transition %s", rt.Name, t)
			}
		}
	}
	return nil
}

func anyOf(list []string, v string) bool { return len(list) == 0 || contains(list, v) }

func (rt Route) matches(a Alert) bool {
	return anyOf(rt.Volcanoes, a.Volcano) && anyOf(rt.Rules, a.RuleID) && anyOf(rt.Severities, a.Severity)
}
