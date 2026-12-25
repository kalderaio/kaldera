package assistant

import (
	"embed"
	"encoding/json"
	"io/fs"
	"math"
	"net/url"
	"regexp"
	"slices"

	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

const (
	SettingsKind  = "assistant.settings"
	DefaultScope  = "default"
	SettingsTable = "assistant_settings"
)

// Settings is the "default" document. Fields left out take the defaults below; it holds no secret.
type Settings struct {
	Provider  ProviderSettings `json:"provider"`
	Models    Tasks            `json:"models"`
	Effort    Tasks            `json:"effort"`
	Prices    map[string]Price `json:"prices,omitempty"`
	Egress    Egress           `json:"egress"`
	Limits    Limits           `json:"limits"`
	Retention Retention        `json:"retention"`
	Languages []string         `json:"languages"`
}

type ProviderSettings struct {
	Kind     string `json:"kind"`
	BaseURL  string `json:"base_url,omitempty"`
	Platform string `json:"platform,omitempty"`
	Images   bool   `json:"images,omitempty"`
}

// Tasks names a model (or an effort) per task: chat, deep analysis, light work such as titles.
type Tasks struct {
	Chat  string `json:"chat,omitempty"`
	Deep  string `json:"deep,omitempty"`
	Light string `json:"light,omitempty"`
}

// Price is USD per million tokens.
type Price struct {
	Input      float64 `json:"input"`
	Output     float64 `json:"output"`
	CacheRead  float64 `json:"cache_read,omitempty"`
	CacheWrite float64 `json:"cache_write,omitempty"`
}

type Egress struct {
	CoordinateDecimals int    `json:"coordinate_decimals"`
	OperatorText       string `json:"operator_text"`
	Images             string `json:"images"`
	Stations           string `json:"stations"`
}

// Limits are per site. A zero cost cap is no cap.
type Limits struct {
	PersonInputTokensDay  int64   `json:"person_input_tokens_day"`
	PersonOutputTokensDay int64   `json:"person_output_tokens_day"`
	PersonCostDay         float64 `json:"person_cost_day,omitempty"`
	SiteCostDay           float64 `json:"site_cost_day,omitempty"`
	ToolCallsPerTurn      int     `json:"tool_calls_per_turn"`
	TurnSeconds           int     `json:"turn_seconds"`
	ToolCallSeconds       int     `json:"tool_call_seconds"`
	ToolResultTokens      int     `json:"tool_result_tokens"`
}

// Retention is in days; 0 keeps forever.
type Retention struct {
	ConversationsDays int `json:"conversations_days"`
	UsageDays         int `json:"usage_days"`
}

// DefaultSettings are what a deployment without a document runs with: the assistant off.
func DefaultSettings() Settings {
	return Settings{
		Provider:  ProviderSettings{Kind: "off"},
		Egress:    Egress{CoordinateDecimals: 2, OperatorText: "allow", Images: "never", Stations: "allow"},
		Limits:    Limits{PersonInputTokensDay: 200_000, PersonOutputTokensDay: 50_000, ToolCallsPerTurn: 20, TurnSeconds: 120, ToolCallSeconds: 15, ToolResultTokens: 8000},
		Retention: Retention{ConversationsDays: 365, UsageDays: 0},
		Languages: []string{"en", "id"},
	}
}

var (
	languageRe = regexp.MustCompile(`^[a-z]{2,3}(-[A-Z]{2})?$`)
	modelRe    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$`)
	efforts    = []string{"low", "medium", "high", "xhigh", "max"}
)

// ParseSettings decodes a document strictly over the defaults and checks it.
func ParseSettings(doc json.RawMessage) (Settings, error) {
	s := DefaultSettings()
	s.Languages = nil
	if err := settingsdoc.Decode(doc, &s); err != nil {
		return s, settingsdoc.Invalid("%v", err)
	}
	if s.Languages == nil {
		s.Languages = DefaultSettings().Languages
	}
	return s, s.check()
}

func (s *Settings) check() error {
	inv := settingsdoc.Invalid
	p := s.Provider
	switch p.Kind {
	case "off":
	case "claude":
		if !slices.Contains([]string{"", "anthropic", "bedrock", "vertex"}, p.Platform) {
			return inv("provider.platform must be anthropic, bedrock or vertex")
		}
	case "local":
		if p.Platform != "" {
			return inv("provider.platform is for a claude provider")
		}
		if p.BaseURL == "" {
			return inv("provider.base_url is required for a local provider")
		}
	default:
		return inv("provider.kind must be claude, local or off")
	}
	if p.BaseURL != "" {
		u, err := url.Parse(p.BaseURL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil {
			return inv("provider.base_url must be an http(s) URL without credentials")
		}
	}
	if p.Images && p.Kind != "local" {
		return inv("provider.images is for a local provider; a claude provider reads images")
	}
	for task, m := range map[string]string{"chat": s.Models.Chat, "deep": s.Models.Deep, "light": s.Models.Light} {
		if m != "" && !modelRe.MatchString(m) {
			return inv("models.%s is not a model name", task)
		}
	}
	if p.Kind != "off" && s.Models.Chat == "" {
		return inv("models.chat is required when the provider is %s", p.Kind)
	}
	for task, e := range map[string]string{"chat": s.Effort.Chat, "deep": s.Effort.Deep, "light": s.Effort.Light} {
		if e != "" && !slices.Contains(efforts, e) {
			return inv("effort.%s must be low, medium, high, xhigh or max", task)
		}
	}
	for m, pr := range s.Prices {
		if !modelRe.MatchString(m) {
			return inv("prices: %q is not a model name", m)
		}
		for _, v := range []float64{pr.Input, pr.Output, pr.CacheRead, pr.CacheWrite} {
			if v < 0 || math.IsNaN(v) || math.IsInf(v, 0) {
				return inv("prices.%s: prices are zero or more", m)
			}
		}
	}
	if p.Kind == "claude" {
		for _, m := range []string{s.Models.Chat, s.Models.Deep, s.Models.Light} {
			if _, ok := s.Prices[m]; m != "" && !ok {
				return inv("prices.%s is required: a claude provider's cost is counted from the price table", m)
			}
		}
	}
	e := s.Egress
	switch {
	case e.CoordinateDecimals < 0 || e.CoordinateDecimals > 6:
		return inv("egress.coordinate_decimals must be 0 to 6")
	case e.OperatorText != "allow" && e.OperatorText != "strip":
		return inv("egress.operator_text must be allow or strip")
	case e.Images != "never" && e.Images != "on_request":
		return inv("egress.images must be never or on_request")
	case e.Stations != "allow" && e.Stations != "pseudonymise":
		return inv("egress.stations must be allow or pseudonymise")
	}
	l := s.Limits
	switch {
	case l.PersonInputTokensDay < 1 || l.PersonOutputTokensDay < 1:
		return inv("limits: the daily token allowances must be at least 1")
	case l.PersonCostDay < 0 || l.SiteCostDay < 0 || math.IsNaN(l.PersonCostDay) || math.IsNaN(l.SiteCostDay):
		return inv("limits: cost caps are zero (no cap) or more")
	case l.ToolCallsPerTurn < 0 || l.ToolCallsPerTurn > 100:
		return inv("limits.tool_calls_per_turn must be 0 to 100")
	case l.TurnSeconds < 10 || l.TurnSeconds > 600:
		return inv("limits.turn_seconds must be 10 to 600")
	case l.ToolCallSeconds < 1 || l.ToolCallSeconds > l.TurnSeconds:
		return inv("limits.tool_call_seconds must be at least 1 and at most turn_seconds")
	case l.ToolResultTokens < 100 || l.ToolResultTokens > 100_000:
		return inv("limits.tool_result_tokens must be 100 to 100000")
	}
	if s.Retention.ConversationsDays < 0 || s.Retention.UsageDays < 0 {
		return inv("retention: days are 0 (forever) or more")
	}
	if len(s.Languages) == 0 {
		return inv("languages: at least one")
	}
	for _, l := range s.Languages {
		if !languageRe.MatchString(l) {
			return inv("languages: %q is not a language tag", l)
		}
	}
	return nil
}

// ValidateSettings checks one document and returns it normalised, defaults written out.
func ValidateSettings(scope string, doc json.RawMessage) (json.RawMessage, error) {
	if scope != DefaultScope {
		return nil, settingsdoc.Invalid("%q: the assistant has one scope, %q", scope, DefaultScope)
	}
	s, err := ParseSettings(doc)
	if err != nil {
		return nil, err
	}
	return json.Marshal(s)
}

// SettingsFrom is what the current documents give: the defaults when there are none.
func SettingsFrom(cur map[string]settingsdoc.Entry) Settings {
	e, ok := cur[DefaultScope]
	if !ok {
		return DefaultSettings()
	}
	s, err := ParseSettings(e.Doc)
	if err != nil {
		return DefaultSettings()
	}
	return s
}

func (s Settings) model(deep bool) (model, effort string) {
	if deep && s.Models.Deep != "" {
		return s.Models.Deep, s.Effort.Deep
	}
	return s.Models.Chat, s.Effort.Chat
}

// cost is the USD a model's usage costs at the price table; a model without a price costs nothing (on-site). A
// cache price left out is the usual share of the input price: 0.1 for reads, 1.25 for 5-minute writes.
func (s Settings) cost(model string, u Usage) float64 {
	p, ok := s.Prices[model]
	if !ok {
		return 0
	}
	if p.CacheRead == 0 {
		p.CacheRead = p.Input * 0.1
	}
	if p.CacheWrite == 0 {
		p.CacheWrite = p.Input * 1.25
	}
	return (float64(u.Input)*p.Input + float64(u.Output)*p.Output + float64(u.CacheRead)*p.CacheRead + float64(u.CacheWrite)*p.CacheWrite) / 1e6
}

//go:embed migrations/*.sql
var migrationFiles embed.FS

// Schema is the service database's migrations.
func Schema() settingsdoc.Schema {
	sub, _ := fs.Sub(migrationFiles, "migrations")
	return settingsdoc.Schema{Files: sub, MigrationTable: "assistant_schema_migrations", LockKey: 0x61737330}
}
