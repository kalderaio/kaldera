package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// Operation is one operation of a service's OpenAPI contract (contracts/openapi/<service>.yaml).
type Operation struct {
	Service    string
	Method     string
	Path       string
	ID         string
	Permission string
	// StepUp is x-step-up: the operation asks for a person's recent second factor, always or for some requests,
	// so only a person may take it: a delegated token never passes.
	StepUp bool
	// Audit is x-audit: "none" for a call that changes nothing the audit trail keeps, "people" when only a person's
	// call is kept because services make it as routine. Empty keeps every change.
	Audit string
	// AuditAction is x-audit-action: the action's name in the audit trail when the operationId does not give a good one.
	AuditAction string
}

// Route is "METHOD /path", as permissions.yaml lists routes.
func (o Operation) Route() string { return o.Method + " " + o.Path }

var httpMethods = map[string]bool{"get": true, "put": true, "post": true, "delete": true, "patch": true, "head": true, "options": true}

// readOperations reads every operation of every contract, sorted by service, path and method.
func readOperations(root string) ([]Operation, error) {
	files, err := filepath.Glob(filepath.Join(root, "contracts", "openapi", "*.yaml"))
	if err != nil {
		return nil, err
	}
	var out []Operation
	var errs []error
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			return nil, err
		}
		var spec struct {
			Paths map[string]map[string]yaml.Node `yaml:"paths"`
		}
		if err := yaml.Unmarshal(b, &spec); err != nil {
			return nil, fmt.Errorf("%s: %w", f, err)
		}
		service := strings.TrimSuffix(filepath.Base(f), ".yaml")
		for path, methods := range spec.Paths {
			for method, node := range methods {
				if !httpMethods[method] {
					continue
				}
				var op struct {
					ID         string    `yaml:"operationId"`
					Permission string    `yaml:"x-permission"`
					StepUp     yaml.Node `yaml:"x-step-up"`
					Audit      string    `yaml:"x-audit"`
					Action     string    `yaml:"x-audit-action"`
				}
				if err := node.Decode(&op); err != nil {
					return nil, fmt.Errorf("%s %s %s: %w", f, method, path, err)
				}
				o := Operation{Service: service, Method: strings.ToUpper(method), Path: path, ID: op.ID, Permission: op.Permission, Audit: op.Audit, AuditAction: op.Action}
				if op.StepUp.Kind != 0 {
					if op.StepUp.Kind != yaml.ScalarNode || op.StepUp.Tag != "!!bool" || op.StepUp.Value != "true" {
						errs = append(errs, fmt.Errorf("%s: %s: x-step-up is only ever true; leave it out otherwise", service, o.Route()))
					}
					o.StepUp = true
				}
				out = append(out, o)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Service != b.Service {
			return a.Service < b.Service
		}
		if a.Path != b.Path {
			return a.Path < b.Path
		}
		return a.Method < b.Method
	})
	return out, errors.Join(errs...)
}

// checkStepUp holds the step-up operations to what the catalogue of tools relies on: each changes something, and is
// guarded by a permission that exists.
func checkStepUp(ops []Operation, perms map[string]permission) error {
	var errs []error
	for _, o := range ops {
		if !o.StepUp {
			continue
		}
		switch {
		case o.Method == "GET" || o.Method == "HEAD" || o.Method == "OPTIONS":
			errs = append(errs, fmt.Errorf("%s: %s reads; x-step-up is for operations that change something", o.Service, o.Route()))
		case o.Permission == "":
			errs = append(errs, fmt.Errorf("%s: %s has x-step-up but no x-permission", o.Service, o.Route()))
		default:
			if _, ok := perms[o.Permission]; !ok {
				errs = append(errs, fmt.Errorf("%s: %s: x-permission %s is not in permissions.yaml", o.Service, o.Route(), o.Permission))
			}
		}
	}
	return errors.Join(errs...)
}
