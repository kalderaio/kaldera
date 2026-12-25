package assistant

import (
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
)

// Providers builds the provider the settings name. KeyFile holds the Claude API key or the on-site server's token;
// it is read on every request, so a rotated secret takes effect without a restart, and its content is never logged.
type Providers struct {
	KeyFile string
	HTTP    *http.Client

	mu     sync.Mutex
	key    string
	cached Provider
	warned string
}

// For is the provider of the current settings; nil is off.
func (p *Providers) For(set Settings) Provider {
	pr := set.Provider
	key := strings.Join([]string{pr.Kind, pr.Platform, pr.BaseURL, fmt.Sprint(pr.Images)}, "\x00")
	p.mu.Lock()
	defer p.mu.Unlock()
	if key == p.key {
		return p.cached
	}
	var out Provider
	switch pr.Kind {
	case "claude":
		if pr.Platform != "" && pr.Platform != "anthropic" {
			if p.warned != key {
				slog.Warn("assistant: this build serves Claude through the Claude API only; the assistant is off", "platform", pr.Platform)
				p.warned = key
			}
			break
		}
		out = NewClaude(pr.BaseURL, p.secret(true), p.HTTP)
	case "local":
		out = &Local{BaseURL: pr.BaseURL, Key: p.secret(false), HTTP: p.HTTP, Images: pr.Images}
	}
	p.key, p.cached = key, out
	return out
}

func (p *Providers) secret(required bool) func() (string, error) {
	file := p.KeyFile
	return func() (string, error) {
		if file == "" {
			if required {
				return "", errors.New("no provider key file is configured")
			}
			return "", nil
		}
		b, err := os.ReadFile(file)
		if err != nil {
			return "", fmt.Errorf("the provider key file cannot be read: %w", errors.Unwrap(err))
		}
		k := strings.TrimSpace(string(b))
		if k == "" && required {
			return "", errors.New("the provider key file is empty")
		}
		return k, nil
	}
}

// VersionDetails are what the service's /version adds for health: the mode and the models, never a secret.
func (s *Service) VersionDetails() map[string]string {
	set := s.settings()
	out := map[string]string{"mode": s.provider(set).Name()}
	if set.Provider.Kind == "claude" {
		out["platform"] = cmpOr(set.Provider.Platform, "anthropic")
	}
	for task, m := range map[string]string{"chat": set.Models.Chat, "deep": set.Models.Deep, "light": set.Models.Light} {
		if m != "" {
			out["model."+task] = m
		}
	}
	return out
}
