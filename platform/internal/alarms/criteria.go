package alarms

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

// Multi-parameter criteria: each volcano's rules that combine signals over windows ("VT count over 6 h above 20 and
// RSAM rising and SO2 above 500 t/d"). The rules are one versioned settings document per volcano in the alarm
// service's database; the service evaluates them against the owning services' products and raises an alarm while
// a rule fires. A back-test replays a rule over past data.

const (
	CriteriaKind  = "alarms.criteria"
	CriteriaTable = "alarms_criteria"
)

type Input struct {
	Kind    string   `json:"kind"`
	Station string   `json:"station,omitempty"`
	Types   []string `json:"types,omitempty"`
	Family  string   `json:"family,omitempty"`
	Pair    string   `json:"pair,omitempty"`
	// Wave: dr's body or surface waves (surface when empty).
	Wave string `json:"wave,omitempty"`
}

type Condition struct {
	Input     Input   `json:"input"`
	Measure   string  `json:"measure"`
	WindowH   float64 `json:"window_h"`
	BaselineH float64 `json:"baseline_h,omitempty"`
	Op        string  `json:"op"`
	Value     float64 `json:"value"`
}

// Criterion is one rule: it fires when its conditions hold (all, any or at least some) for HoldH hours.
type Criterion struct {
	ID          string      `json:"id"`
	DisplayName string      `json:"display_name"`
	Description string      `json:"description"`
	Enabled     bool        `json:"enabled"`
	Severity    string      `json:"severity"`
	Match       string      `json:"match"`
	AtLeast     int         `json:"at_least,omitempty"`
	HoldH       float64     `json:"hold_h"`
	Conditions  []Condition `json:"conditions"`
}

// CriteriaDoc is one volcano's settings document.
type CriteriaDoc struct {
	Rules []Criterion `json:"rules"`
}

var (
	criteriaScopeRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)
	criterionIDRe   = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,47}$`)
	stationRe       = regexp.MustCompile(`^[A-Z0-9]{1,8}\.[A-Z0-9-]{1,8}$`)
	plainIDRe       = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$`)
	ops             = []string{">", ">=", "<", "<="}
	matches         = []string{"all", "any", "at_least"}
	reservedScopes  = []string{"export", "import"}
)

func (c *Condition) check(i int) error {
	k, ok := inputKind(c.Input.Kind)
	if !ok {
		return fmt.Errorf("conditions[%d]: unknown input %q", i, c.Input.Kind)
	}
	switch {
	case k.Station == "required" && !stationRe.MatchString(c.Input.Station):
		return fmt.Errorf("conditions[%d]: %s needs a station as NET.STA", i, k.Kind)
	case k.Station == "optional" && c.Input.Station != "" && !plainIDRe.MatchString(c.Input.Station):
		return fmt.Errorf("conditions[%d]: %q is not a station code", i, c.Input.Station)
	case k.Station == "none" && c.Input.Station != "":
		return fmt.Errorf("conditions[%d]: %s takes no station", i, k.Kind)
	case len(c.Input.Types) > 0 && k.Kind != "event_rate", c.Input.Family != "" && k.Kind != "family_rate", c.Input.Pair != "" && k.Kind != "dvv":
		return fmt.Errorf("conditions[%d]: types, family and pair belong to event_rate, family_rate and dvv", i)
	case c.Input.Wave != "" && !slices.Contains(k.Waves, c.Input.Wave):
		return fmt.Errorf("conditions[%d]: wave is body or surface and belongs to dr", i)
	case len(c.Input.Types) > 20:
		return fmt.Errorf("conditions[%d]: at most 20 event types", i)
	case c.Input.Family != "" && !plainIDRe.MatchString(c.Input.Family), c.Input.Pair != "" && !plainIDRe.MatchString(c.Input.Pair):
		return fmt.Errorf("conditions[%d]: family and pair are ids", i)
	case !slices.Contains(measures, c.Measure):
		return fmt.Errorf("conditions[%d]: measure must be one of %s", i, strings.Join(measures, ", "))
	case c.Measure == "count" && !k.Count:
		return fmt.Errorf("conditions[%d]: count applies to event series (event_rate, family_rate)", i)
	case !slices.Contains(ops, c.Op):
		return fmt.Errorf("conditions[%d]: op must be one of %s", i, strings.Join(ops, " "))
	case !(c.WindowH >= 0.25 && c.WindowH <= 24*90):
		return fmt.Errorf("conditions[%d]: window_h must be 0.25 to 2160", i)
	case c.BaselineH != 0 && (c.Measure != "ratio" || !(c.BaselineH >= c.WindowH && c.BaselineH <= 24*365)):
		return fmt.Errorf("conditions[%d]: baseline_h belongs to ratio and is window_h to 8760", i)
	case math.IsNaN(c.Value) || math.IsInf(c.Value, 0) || math.Abs(c.Value) > 1e12:
		return fmt.Errorf("conditions[%d]: value must be a finite number", i)
	}
	for _, t := range c.Input.Types {
		if !plainIDRe.MatchString(t) {
			return fmt.Errorf("conditions[%d]: %q is not an event type code", i, t)
		}
	}
	return nil
}

func (r *Criterion) check() error {
	r.DisplayName = strings.TrimSpace(r.DisplayName)
	if r.Match == "" {
		r.Match = "all"
	}
	if r.Severity == "" {
		r.Severity = "high"
	}
	switch {
	case !criterionIDRe.MatchString(r.ID):
		return fmt.Errorf("rule id %q: lower-case letters, digits and dashes, at most 48", r.ID)
	case r.DisplayName == "" || len([]rune(r.DisplayName)) > 120:
		return fmt.Errorf("%s: display_name is required, at most 120 characters", r.ID)
	case len([]rune(r.Description)) > 1000:
		return fmt.Errorf("%s: description at most 1000 characters", r.ID)
	case !slices.Contains(severities, r.Severity):
		return fmt.Errorf("%s: severity must be one of %s", r.ID, strings.Join(severities, ", "))
	case !slices.Contains(matches, r.Match):
		return fmt.Errorf("%s: match must be all, any or at_least", r.ID)
	case len(r.Conditions) == 0 || len(r.Conditions) > 8:
		return fmt.Errorf("%s: one to eight conditions", r.ID)
	case r.Match == "at_least" && (r.AtLeast < 1 || r.AtLeast > len(r.Conditions)):
		return fmt.Errorf("%s: at_least must be 1 to the number of conditions", r.ID)
	case r.Match != "at_least" && r.AtLeast != 0:
		return fmt.Errorf("%s: at_least belongs to match at_least", r.ID)
	case !(r.HoldH >= 0 && r.HoldH <= 72):
		return fmt.Errorf("%s: hold_h must be 0 to 72", r.ID)
	}
	for i := range r.Conditions {
		if err := r.Conditions[i].check(i); err != nil {
			return fmt.Errorf("%s: %w", r.ID, err)
		}
	}
	return nil
}

// ValidateCriteria checks one volcano's document and returns it normalised.
func ValidateCriteria(scope string, doc json.RawMessage) (json.RawMessage, error) {
	if !criteriaScopeRe.MatchString(scope) || slices.Contains(reservedScopes, scope) {
		return nil, settingsdoc.Invalid("%q is not a volcano id (lower-case letters, digits and dashes)", scope)
	}
	var d CriteriaDoc
	if err := settingsdoc.Decode(doc, &d); err != nil {
		return nil, settingsdoc.Invalid("%s: %v", scope, err)
	}
	if len(d.Rules) > 50 {
		return nil, settingsdoc.Invalid("%s: at most 50 rules", scope)
	}
	seen := map[string]bool{}
	for i := range d.Rules {
		if err := d.Rules[i].check(); err != nil {
			return nil, settingsdoc.Invalid("%v", err)
		}
		if seen[d.Rules[i].ID] {
			return nil, settingsdoc.Invalid("rule id %s is used twice", d.Rules[i].ID)
		}
		seen[d.Rules[i].ID] = true
	}
	if d.Rules == nil {
		d.Rules = []Criterion{}
	}
	return json.Marshal(d)
}

// Criteria evaluates the volcanoes' rules: the settings documents, the inputs, and a short cache of the series.
type Criteria struct {
	Store  *settingsdoc.Store
	Inputs Inputs
	// CacheFor is how long a fetched series is reused; default 60 s, negative for never.
	CacheFor time.Duration

	docs  *settingsdoc.Handlers
	mu    sync.Mutex
	cache map[string]cached
}

type cached struct {
	at     time.Time
	from   time.Time
	to     time.Time
	series Series
	err    error
}

func NewCriteria(store *settingsdoc.Store, inputs Inputs) *Criteria {
	return &Criteria{Store: store, Inputs: inputs, cache: map[string]cached{},
		docs: &settingsdoc.Handlers{Store: store, Kind: CriteriaKind, Validate: ValidateCriteria, Audit: settingsdoc.AuditLog("alarms", "criteria")}}
}

// Docs returns every volcano's rules.
func (c *Criteria) Docs() map[string]CriteriaDoc {
	out := map[string]CriteriaDoc{}
	for scope, e := range c.Store.Current() {
		var d CriteriaDoc
		if json.Unmarshal(e.Doc, &d) == nil {
			out[scope] = d
		}
	}
	return out
}

// series fetches (or reuses) one condition's data covering [from, to].
func (c *Criteria) series(ctx context.Context, volcano string, in Input, from, to, now time.Time) (Series, error) {
	b, _ := json.Marshal(in)
	key := volcano + "|" + string(b)
	ttl := c.CacheFor
	if ttl == 0 {
		ttl = time.Minute
	}
	c.mu.Lock()
	hit, ok := c.cache[key]
	c.mu.Unlock()
	if ok && ttl > 0 && now.Sub(hit.at) < ttl && !hit.from.After(from) && !hit.to.Before(to) {
		return hit.series, hit.err
	}
	s, err := c.Inputs.Fetch(ctx, volcano, in, from, to)
	c.mu.Lock()
	if len(c.cache) > 500 {
		c.cache = map[string]cached{}
	}
	c.cache[key] = cached{at: now, from: from, to: to, series: s, err: err}
	c.mu.Unlock()
	return s, err
}

// RuleState is one rule evaluated now.
type RuleState struct {
	Volcano    string           `json:"volcano"`
	Rule       Criterion        `json:"rule"`
	Firing     bool             `json:"firing"`
	Conditions []ConditionState `json:"conditions"`
	// Incomplete: an input could not be read, so the rule may fire without the service seeing it.
	Incomplete bool      `json:"incomplete"`
	At         time.Time `json:"at"`
	// LastFiredAt: now while the rule fires, else the last time its alarm saw it fire (nil: never).
	LastFiredAt *time.Time `json:"last_fired_at"`
}

// Evaluate runs a volcano's rules (every volcano's when empty) at now. Disabled rules are evaluated too.
func (c *Criteria) Evaluate(ctx context.Context, volcano string, now time.Time) []RuleState {
	docs := c.Docs()
	scopes := make([]string, 0, len(docs))
	for s := range docs {
		if volcano == "" || s == volcano {
			scopes = append(scopes, s)
		}
	}
	slices.Sort(scopes)
	out := []RuleState{}
	for _, v := range scopes {
		for _, r := range docs[v].Rules {
			out = append(out, c.evaluateRule(ctx, v, r, now))
		}
	}
	return out
}

func (c *Criteria) evaluateRule(ctx context.Context, volcano string, r Criterion, now time.Time) RuleState {
	from := now.Add(-r.lookback() - time.Hour)
	series := make([]Series, len(r.Conditions))
	errs := make([]error, len(r.Conditions))
	for i, cd := range r.Conditions {
		series[i], errs[i] = c.series(ctx, volcano, cd.Input, from, now, now)
	}
	conds, firing := evaluate(r, series, now)
	st := RuleState{Volcano: volcano, Rule: r, Firing: firing, Conditions: conds, At: now}
	for i, err := range errs {
		if err != nil {
			st.Incomplete = true
			st.Conditions[i].Error = sourceError(err)
		}
	}
	return st
}

func sourceError(err error) string {
	if errors.Is(err, errNotConfigured) {
		return "source not configured"
	}
	msg := err.Error()
	if len(msg) > 200 {
		msg = msg[:200]
	}
	return msg
}

func describe(r Criterion, st []ConditionState) string {
	parts := make([]string, 0, len(r.Conditions))
	for i, cd := range r.Conditions {
		v := "no data"
		if i < len(st) && st[i].Value != nil {
			v = fnum(*st[i].Value)
		}
		mark := "✗"
		if i < len(st) && st[i].Met {
			mark = "✓"
		}
		in := cd.Input.Kind
		if cd.Input.Wave != "" {
			in += " " + cd.Input.Wave
		}
		if cd.Input.Station != "" {
			in += " " + cd.Input.Station
		}
		parts = append(parts, fmt.Sprintf("%s %s %s over %sh = %s (%s %s)", mark, in, cd.Measure, fnum(cd.WindowH), v, cd.Op, fnum(cd.Value)))
	}
	return strings.Join(parts, "; ")
}

func criteriaKey(volcano, rule string) string { return "criteria:" + volcano + "." + rule }

// CriteriaCollector raises an alarm per firing rule. A rule whose inputs could not all be read keeps the alarm it
// has, so a source outage neither raises nor clears it.
func (s *Service) CriteriaCollector() Collector {
	return Collector{Source: "criteria", Fetch: func(ctx context.Context) ([]Signal, error) {
		if s.Criteria == nil {
			return nil, nil
		}
		active := map[string]Alarm{}
		err := s.Store.Read(ctx, func(t tx) error {
			for _, a := range allAlarms(t) {
				if a.Source == "criteria" && a.Active {
					active[a.Key] = a
				}
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		var out []Signal
		for _, st := range s.Criteria.Evaluate(ctx, "", s.now()) {
			if !st.Rule.Enabled {
				continue
			}
			key := criteriaKey(st.Volcano, st.Rule.ID)
			if st.Firing {
				out = append(out, Signal{Source: "criteria", Key: key, Severity: st.Rule.Severity,
					Title: st.Rule.DisplayName + ": " + st.Volcano, Detail: describe(st.Rule, st.Conditions), SourceRef: st.Volcano + "/" + st.Rule.ID,
					Subject: Subject{Kind: "volcano", ID: st.Volcano, Label: st.Volcano}})
				continue
			}
			if a, ok := active[key]; ok && st.Incomplete {
				out = append(out, Signal{Source: "criteria", Key: key, Severity: a.Severity, Title: a.Title, Detail: a.Detail,
					SourceRef: a.SourceRef, Subject: a.Subject})
			}
		}
		return out, nil
	}}
}

// lastFired sets each rule's last firing: now while it fires, else the last time its alarm was seen.
func (s *Service) lastFired(ctx context.Context, states []RuleState) {
	_ = s.Store.Read(ctx, func(t tx) error {
		for i := range states {
			st := &states[i]
			if st.Firing {
				at := st.At
				st.LastFiredAt = &at
				continue
			}
			var list []Alarm
			t.List(kAlarms, docstore.Query{Where: map[string]string{"dedup_key": criteriaKey(st.Volcano, st.Rule.ID)}}, &list)
			for _, a := range list {
				if a.Source == "criteria" && (st.LastFiredAt == nil || a.LastSeen.After(*st.LastFiredAt)) {
					seen := a.LastSeen
					st.LastFiredAt = &seen
				}
			}
		}
		return nil
	})
}

// --- HTTP ---------------------------------------------------------------------------------------------------------

type backtestOut struct {
	Volcano    string              `json:"volcano"`
	Start      time.Time           `json:"start"`
	End        time.Time           `json:"end"`
	StepS      int                 `json:"step_s"`
	Times      []time.Time         `json:"times"`
	Fired      []bool              `json:"fired"`
	Episodes   []Episode           `json:"episodes"`
	Conditions []backtestCondition `json:"conditions"`
	Summary    backtestSummary     `json:"summary"`
}

type backtestCondition struct {
	Values []*float64 `json:"values"`
	Met    []bool     `json:"met"`
	Series Series     `json:"series"`
	Error  string     `json:"error,omitempty"`
}

type backtestSummary struct {
	Episodes     int        `json:"episodes"`
	HoursFiring  float64    `json:"hours_firing"`
	FirstFiredAt *time.Time `json:"first_fired_at"`
	LastFiredAt  *time.Time `json:"last_fired_at"`
}

const maxBacktestSteps = 20000

// thin keeps at most n samples of a series for drawing, by bucket mean.
func thin(s Series, n int) Series {
	s = s.sorted()
	if len(s.T) <= n {
		if s.T == nil {
			s.T, s.V = []time.Time{}, []float64{}
		}
		return s
	}
	out := Series{Unit: s.Unit, BinS: s.BinS}
	per := float64(len(s.T)) / float64(n)
	for b := 0; b < n; b++ {
		i, j := int(float64(b)*per), int(float64(b+1)*per)
		if j <= i {
			continue
		}
		sum := 0.0
		for k := i; k < j; k++ {
			sum += s.V[k]
		}
		out.T, out.V = append(out.T, s.T[i]), append(out.V, round(sum/float64(j-i), 6))
	}
	return out
}

func finite(v float64) *float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return nil
	}
	x := round(v, 4)
	return &x
}

func (s *Service) criteriaRoutes(mux *http.ServeMux) {
	need := func(*call) *Criteria {
		if s.Criteria == nil {
			api.Refuse(apierr.AlarmsCriteriaNotConfigured, "criteria are not configured")
		}
		return s.Criteria
	}
	s.handle(mux, "GET /v1/criteria", pRead, func(c *call) { need(c).docs.List(c.W, c.R) })
	s.handle(mux, "GET /v1/criteria/export", pRead, func(c *call) { need(c).docs.Export(c.W, c.R) })
	s.handle(mux, "POST /v1/criteria/import", pSettings, func(c *call) { need(c).docs.Import(c.W, c.R, c.Actor) })
	s.handle(mux, "GET /v1/criteria/{scope}", pRead, func(c *call) { need(c).docs.Get(c.W, c.R, c.Path("scope")) })
	s.handle(mux, "GET /v1/criteria/{scope}/history", pRead, func(c *call) { need(c).docs.History(c.W, c.R, c.Path("scope")) })
	s.handle(mux, "PUT /v1/criteria/{scope}", pSettings, func(c *call) { need(c).docs.Put(c.W, c.R, c.Actor, c.Path("scope")) })
	s.handle(mux, "POST /v1/criteria/{scope}/rollback", pSettings, func(c *call) { need(c).docs.Rollback(c.W, c.R, c.Actor, c.Path("scope")) })
	s.handle(mux, "GET /v1/criteria-inputs", pRead, func(c *call) {
		v := c.Query("volcano")
		if !criteriaScopeRe.MatchString(v) {
			api.Missing("volcano", "volcano is required")
		}
		c.Reply(200, need(c).Inputs.Options(c.Ctx(), v))
	})
	s.handle(mux, "GET /v1/criteria-state", pRead, func(c *call) {
		v := c.Query("volcano")
		if v != "" && !criteriaScopeRe.MatchString(v) {
			api.BadField("volcano", "volcano is not a volcano id")
		}
		rules := need(c).Evaluate(c.Ctx(), v, c.Now)
		s.lastFired(c.Ctx(), rules)
		c.Reply(200, map[string]any{"at": c.Now, "rules": rules})
	})
	s.handle(mux, "POST /v1/criteria-backtest", pRead, func(c *call) {
		cr := need(c)
		b := c.Object(false)
		v := *b.Text("volcano", 63, true)
		if !criteriaScopeRe.MatchString(v) {
			api.BadField("volcano", "volcano is not a volcano id")
		}
		raw, err := json.Marshal(b["rule"])
		if err != nil || b["rule"] == nil {
			api.Required("rule")
		}
		var r Criterion
		if err := settingsdoc.Decode(raw, &r); err != nil {
			api.BadField("rule", "rule: %v", err)
		}
		if r.ID == "" {
			r.ID = "draft"
		}
		if r.DisplayName == "" {
			r.DisplayName = "Draft"
		}
		if err := r.check(); err != nil {
			api.BadField("rule", "%v", err)
		}
		end := c.Now
		if t := c.PastTime(b, "end", false); t != nil {
			end = *t
		}
		start := end.Add(-30 * 24 * time.Hour)
		if t := c.PastTime(b, "start", false); t != nil {
			start = *t
		}
		if !start.Before(end) || end.Sub(start) > 366*24*time.Hour {
			api.BadField("start", "start must be before end, at most 366 days")
		}
		step := time.Hour
		if x := b.Number("step_s", 300, 86400, false); x != nil {
			step = time.Duration(*x) * time.Second
		}
		if int(end.Sub(start)/step) > maxBacktestSteps {
			api.BadField("step_s", "at most %d steps; use a longer step or a shorter range", maxBacktestSteps)
		}
		from := start.Add(-r.lookback() - time.Hour)
		series := make([]Series, len(r.Conditions))
		out := backtestOut{Volcano: v, Start: start, End: end, StepS: int(step / time.Second)}
		for i, cd := range r.Conditions {
			sr, err := cr.Inputs.Fetch(c.Ctx(), v, cd.Input, from, end)
			bc := backtestCondition{}
			if err != nil {
				bc.Error = sourceError(err)
			}
			series[i] = sr
			bc.Series = thin(Series{T: sr.T, V: sr.V, Unit: sr.Unit, BinS: sr.BinS}, 4000)
			out.Conditions = append(out.Conditions, bc)
		}
		rp := replay(r, series, start, end, step)
		out.Times, out.Fired, out.Episodes = rp.Times, rp.Fired, rp.Episodes
		if out.Episodes == nil {
			out.Episodes = []Episode{}
		}
		for i := range out.Conditions {
			vals := make([]*float64, len(rp.Times))
			for k, x := range rp.Values[i] {
				vals[k] = finite(x)
			}
			out.Conditions[i].Values, out.Conditions[i].Met = vals, rp.Met[i]
		}
		out.Summary.Episodes = len(rp.Episodes)
		for i, f := range rp.Fired {
			if f {
				out.Summary.HoursFiring += step.Hours()
				t := rp.Times[i]
				if out.Summary.FirstFiredAt == nil {
					out.Summary.FirstFiredAt = &t
				}
				out.Summary.LastFiredAt = &t
			}
		}
		out.Summary.HoursFiring = round(out.Summary.HoursFiring, 2)
		c.Reply(200, out)
	})
}

// WatchCriteria keeps the documents fresh until ctx ends.
func (c *Criteria) Watch(ctx context.Context, every time.Duration) {
	c.Store.Watch(ctx, every, func(cur map[string]settingsdoc.Entry) {
		slog.Info("alarms: criteria loaded", "volcanoes", len(cur))
	})
}
