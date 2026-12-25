// Package appmanifest reads a tenant app's services/<name>/service.yaml.
package appmanifest

import (
	"errors"
	"fmt"

	"gopkg.in/yaml.v3"
)

// Manifest is what a tenant app declares: who owns it, what it reads (inputs) and publishes (outputs), every
// permission it calls, and how fresh its output must stay.
type Manifest struct {
	Name        string   `yaml:"name" json:"name"`
	Owner       string   `yaml:"owner" json:"owner"`
	Language    string   `yaml:"language" json:"language"`
	Entry       string   `yaml:"entry" json:"entry"`
	Layer       string   `yaml:"layer" json:"layer"`
	Inputs      Ports    `yaml:"inputs" json:"inputs"`
	Outputs     Ports    `yaml:"outputs" json:"outputs"`
	Permissions []string `yaml:"permissions" json:"permissions"`
	Freshness   string   `yaml:"freshness" json:"freshness"`
}

// Ports maps a kind of data (streams, events, segments, http, ...) to its specs.
type Ports map[string]Specs

// Specs is one or more specs of a kind. A manifest may write a single mapping or a list of mappings.
type Specs []map[string]any

func (s *Specs) UnmarshalYAML(n *yaml.Node) error {
	switch n.Kind {
	case yaml.MappingNode:
		var m map[string]any
		if err := n.Decode(&m); err != nil {
			return err
		}
		*s = Specs{m}
		return nil
	case yaml.SequenceNode:
		var l []map[string]any
		if err := n.Decode(&l); err != nil {
			return err
		}
		*s = l
		return nil
	}
	return fmt.Errorf("line %d: want a mapping or a list of mappings", n.Line)
}

// Parse reads a manifest and checks the fields every app must declare.
func Parse(b []byte) (Manifest, error) {
	var m Manifest
	if err := yaml.Unmarshal(b, &m); err != nil {
		return m, err
	}
	if m.Name == "" {
		return m, errors.New("declare the app's name (name: ...)")
	}
	// An empty list decodes to an empty slice, a missing one to nil.
	if m.Permissions == nil {
		return m, errors.New("declare the permissions the app needs (permissions: [...])")
	}
	if m.Inputs == nil {
		m.Inputs = Ports{}
	}
	if m.Outputs == nil {
		m.Outputs = Ports{}
	}
	return m, nil
}
