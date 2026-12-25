package health

import (
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"regexp"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

// The health rules are one settings document in the service's own database, "platform": staleness, owners by layer,
// Kafka lag limits and derived-product freshness. Gateways and their canaries come from the registry.

const (
	SettingsKind  = "health.rules"
	PlatformScope = "platform"
)

// PlatformRules is the "platform" document.
type PlatformRules struct {
	StaleAfter string           `json:"stale_after"`
	Owners     map[string]Owner `json:"owners"`
	KafkaLag   LagRules         `json:"kafka_lag"`
	Apps       []AppRule        `json:"apps"`
}

// AppRule is a derived product checked for freshness: Output* is the stream it writes per station, from the
// station's InputChannel.
type AppRule struct {
	Name          string `json:"name"`
	InputChannel  string `json:"input_channel"`
	OutputLoc     string `json:"output_location"`
	OutputChannel string `json:"output_channel"`
	Freshness     string `json:"freshness"`
}

// Rules are the documents together, as the collector and tracker use them.
type Rules struct {
	PlatformRules
}

var (
	appNameRe  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)
	channelRe  = regexp.MustCompile(`^[A-Z0-9]{3}$`)
	locationRe = regexp.MustCompile(`^[A-Z0-9]{0,2}$`)
)

func positive(name, s string, optional bool) error {
	if s == "" && optional {
		return nil
	}
	if d, err := time.ParseDuration(s); err != nil || d <= 0 {
		return fmt.Errorf("%s: %q is not a positive duration (e.g. 90s, 5m)", name, s)
	}
	return nil
}

// ValidateSettings checks one document and returns it normalised.
func ValidateSettings(scope string, doc json.RawMessage) (json.RawMessage, error) {
	if scope != PlatformScope {
		return nil, settingsdoc.Invalid("%q is not a scope: the only one is %q", scope, PlatformScope)
	}
	var p PlatformRules
	if err := settingsdoc.Decode(doc, &p); err != nil {
		return nil, settingsdoc.Invalid("platform: %v", err)
	}
	if err := positive("stale_after", p.StaleAfter, true); err != nil {
		return nil, settingsdoc.Invalid("%v", err)
	}
	if err := p.KafkaLag.Validate(); err != nil {
		return nil, settingsdoc.Invalid("%v", err)
	}
	for layer, o := range p.Owners {
		if _, ok := layerOrder[layer]; !ok {
			return nil, settingsdoc.Invalid("owners: %q is not a layer", layer)
		}
		if o.Webhook != "" && !strings.HasPrefix(o.Webhook, "https://") && !strings.HasPrefix(o.Webhook, "http://") {
			return nil, settingsdoc.Invalid("owners.%s: the webhook must be an http(s) URL", layer)
		}
	}
	seen := map[string]bool{}
	for i, a := range p.Apps {
		if !appNameRe.MatchString(a.Name) || seen[a.Name] {
			return nil, settingsdoc.Invalid("apps[%d]: a unique name of lower-case letters, digits and dashes is required", i)
		}
		seen[a.Name] = true
		if !channelRe.MatchString(a.InputChannel) || !channelRe.MatchString(a.OutputChannel) || !locationRe.MatchString(a.OutputLoc) {
			return nil, settingsdoc.Invalid("apps.%s: input and output channels are three letters or digits, the location up to two", a.Name)
		}
		if err := positive("apps."+a.Name+".freshness", a.Freshness, false); err != nil {
			return nil, settingsdoc.Invalid("%v", err)
		}
	}
	if p.Owners == nil {
		p.Owners = map[string]Owner{}
	}
	if p.Apps == nil {
		p.Apps = []AppRule{}
	}
	if p.KafkaLag.Groups == nil {
		p.KafkaLag.Groups = map[string]string{}
	}
	return json.Marshal(p)
}

// RulesFrom assembles the current documents. Documents that no longer decode are skipped: they were validated when
// written.
func RulesFrom(cur map[string]settingsdoc.Entry) Rules {
	var r Rules
	if e, ok := cur[PlatformScope]; ok {
		_ = json.Unmarshal(e.Doc, &r.PlatformRules)
	}
	return r
}

//go:embed migrations/*.sql
var migrationFiles embed.FS

// Schema is the health database: the rules' versions and the workers' heartbeats.
func Schema() settingsdoc.Schema {
	sub, _ := fs.Sub(migrationFiles, "migrations")
	return settingsdoc.Schema{Files: sub, MigrationTable: "health_schema_migrations", LockKey: 0x68656c30}
}

// SettingsTable is where the PG backend keeps the rules.
const SettingsTable = "health_settings"
