// Package assistant answers questions about one deployment's data in conversations, through a model provider and
// the platform's own read routes called with the person's delegated token. contracts/openapi/assistant.yaml is its
// contract; contracts/assistant/tools.yaml, generated into tools_gen.json, is the reviewed list of what it may call.
package assistant

import (
	_ "embed"
	"encoding/json"
	"fmt"
)

//go:embed tools_gen.json
var catalogueJSON []byte

// Catalogue is tools_gen.json: the read tools, the view tools and the draft kinds.
type Catalogue struct {
	App      string                    `json:"app"`
	Profiles map[string]map[string]int `json:"profiles"`
	Text     map[string]int            `json:"text"`
	Deny     []string                  `json:"deny"`
	Egress   []string                  `json:"egress"`
	Tools    []Tool                    `json:"tools"`
	Views    []View                    `json:"views"`
	Drafts   []DraftKind               `json:"drafts"`
}

// Tool is one allowlisted read route.
type Tool struct {
	Name        string          `json:"name"`
	Op          string          `json:"op"`
	Contract    string          `json:"contract"`
	Method      string          `json:"method"`
	Path        string          `json:"path"`
	Permission  string          `json:"permission"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"input_schema"`
	PathParams  []string        `json:"path_params,omitempty"`
	Profile     string          `json:"profile"`
	Media       string          `json:"media"`
	Cite        string          `json:"cite"`
	Items       string          `json:"items,omitempty"`
	ItemCite    string          `json:"item_cite,omitempty"`
	Untrusted   []string        `json:"untrusted,omitempty"`
	Drop        []string        `json:"drop,omitempty"`
	Clamp       map[string]int  `json:"clamp,omitempty"`
	// Body: an x-read-only POST whose input is its JSON body.
	Body bool `json:"body,omitempty"`
}

// View is a tool that places a block in the answer.
type View struct {
	Name        string          `json:"name"`
	Block       string          `json:"block"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"input_schema"`
	Use         string          `json:"use,omitempty"`
}

// DraftKind is what propose_draft may draft, and the owning route a person's click may call.
type DraftKind struct {
	Kind           string        `json:"kind"`
	HumanClickOnly bool          `json:"human_click_only"`
	Open           string        `json:"open"`
	Saved          string        `json:"saved,omitempty"`
	Create         *CatalogRoute `json:"create,omitempty"`
	Update         *CatalogRoute `json:"update,omitempty"`
	Schema         *CatalogRoute `json:"schema,omitempty"`
}

type CatalogRoute struct {
	Op            string          `json:"op"`
	Method        string          `json:"method"`
	Path          string          `json:"path"`
	Permission    string          `json:"permission"`
	RequestSchema json.RawMessage `json:"request_schema"`
}

// LoadCatalogue decodes the embedded tools_gen.json.
func LoadCatalogue() (*Catalogue, error) {
	return ParseCatalogue(catalogueJSON)
}

func ParseCatalogue(b []byte) (*Catalogue, error) {
	var c Catalogue
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, fmt.Errorf("assistant: tools_gen.json: %w", err)
	}
	seen := map[string]bool{}
	for _, t := range c.Tools {
		if seen[t.Name] {
			return nil, fmt.Errorf("assistant: tool %s is listed twice", t.Name)
		}
		seen[t.Name] = true
	}
	for _, v := range c.Views {
		if seen[v.Name] {
			return nil, fmt.Errorf("assistant: tool %s is listed twice", v.Name)
		}
		seen[v.Name] = true
	}
	return &c, nil
}

// ToolDef is a tool as the provider is given it.
type ToolDef struct {
	Name        string          `json:"name"`
	Stage       string          `json:"stage"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"input_schema"`
	Op          string          `json:"op,omitempty"`
}

// Offered is what a turn may call: the read tools whose permission the person holds (allowed), then the view tools,
// in the catalogue's order so a provider's prompt cache stays warm.
func (c *Catalogue) Offered(allowed func(permission string) bool) []ToolDef {
	out := []ToolDef{}
	for _, t := range c.Tools {
		if allowed(t.Permission) {
			out = append(out, ToolDef{Name: t.Name, Stage: "read", Description: t.Description, InputSchema: t.InputSchema, Op: t.Op})
		}
	}
	out = withDerived(out)
	for _, v := range c.Views {
		out = append(out, ToolDef{Name: v.Name, Stage: "view", Description: v.Description, InputSchema: v.InputSchema})
	}
	return out
}

// Permissions lists the read tools' permissions, each once.
func (c *Catalogue) Permissions() []string {
	seen := map[string]bool{}
	var out []string
	for _, t := range c.Tools {
		if !seen[t.Permission] {
			seen[t.Permission] = true
			out = append(out, t.Permission)
		}
	}
	return out
}

func (c *Catalogue) tool(name string) (*Tool, bool) {
	for i := range c.Tools {
		if c.Tools[i].Name == name {
			return &c.Tools[i], true
		}
	}
	return nil, false
}

func (c *Catalogue) view(name string) (*View, bool) {
	for i := range c.Views {
		if c.Views[i].Name == name {
			return &c.Views[i], true
		}
	}
	return nil, false
}
