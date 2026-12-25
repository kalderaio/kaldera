package events

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

// Each volcano's settings are one versioned document (scope: the volcano id) in the events database: its time zone,
// magnitude, location, classification and alert rules, and the tuning of the automatic applications (detector, ML
// picker, RSAM, spectral, similarity) that work on it. Every replica follows the documents; the applications re-read
// GET /v1/volcanoes.

const (
	VolcanoSettingsKind  = "events.volcanoes"
	volcanoSettingsTable = "events_volcano_settings"
	permSettingsRead     = "events.settings.read"
	permSettingsUpdate   = "events.settings.update"
)

// DetectorSettings tune the STA/LTA network detector on the volcano's stations.
type DetectorSettings struct {
	Enabled     bool       `json:"enabled"`
	Channel     string     `json:"channel"`      // HHZ, or HHZ,EHZ in order of preference for mixed sensors
	MinStations int        `json:"min_stations"` // triggers within the coincidence window that make an event
	BandHz      [2]float64 `json:"band_hz"`      // band-pass before STA/LTA
	STAS        float64    `json:"sta_s"`
	LTAS        float64    `json:"lta_s"`
	TriggerOn   float64    `json:"trigger_on"`
	TriggerOff  float64    `json:"trigger_off"`
	MergeS      float64    `json:"merge_s"` // an event starting this soon after the last one ends is the same event
	// A burst this many times stronger than the seconds before it starts an event of its own while the last still
	// goes on: for swarms, where 5 suits. It cuts rockfalls and tremor into pieces, so 0, the default, is off.
	SplitRatio float64 `json:"split_ratio"`
}

// WaveformSettings are the waveform tools' per-volcano defaults: the local mains frequency (0: unset).
type WaveformSettings struct {
	MainsHz float64 `json:"mains_hz"`
}

// MLPickerSettings tune the PhaseNet picker on the volcano's stations.
type MLPickerSettings struct {
	Enabled     bool   `json:"enabled"`
	Channels    string `json:"channels"` // a SeedLink channel pattern, e.g. HH?
	MinStations int    `json:"min_stations"`
}

// ProductSettings tune a minute-by-minute product (RSAM) on the volcano's stations.
type ProductSettings struct {
	Enabled      bool   `json:"enabled"`
	InputChannel string `json:"input_channel"` // as the detector's channel
	LagS         int    `json:"lag_s"`         // how long after a minute ends it is computed, so late data is in
}

// SpectralSettings are RSAM's plus the spectral bands.
type SpectralSettings struct {
	ProductSettings
	SSAM struct {
		LowHz  float64 `json:"low_hz"`
		HighHz float64 `json:"high_hz"`
		Bands  int     `json:"bands"` // log-spaced
	} `json:"ssam"`
	FI struct {
		Lower [2]float64 `json:"lower"`
		Upper [2]float64 `json:"upper"`
	} `json:"fi"` // frequency index: log10(upper / lower amplitude)
	DSAR struct {
		Numerator   [2]float64 `json:"numerator"`
		Denominator [2]float64 `json:"denominator"`
	} `json:"dsar"`
}

// SimilaritySettings tune waveform similarity: multiplet families from cross-correlation on reference stations, and
// template matching.
type SimilaritySettings struct {
	Enabled      bool       `json:"enabled"`
	Stations     []string   `json:"stations"` // the reference stations (NET.STA), among the volcano's
	Channel      string     `json:"channel"`
	BandHz       [2]float64 `json:"band_hz"`
	Phase        string     `json:"phase"` // P or S: what the window is anchored on
	PreS         float64    `json:"pre_s"`
	PostS        float64    `json:"post_s"`
	MaxLagS      float64    `json:"max_lag_s"`
	CCThreshold  float64    `json:"cc_threshold"`
	MinStations  int        `json:"min_stations"`
	LookbackDays int        `json:"lookback_days"`
	Match        struct {
		MADMultiplier float64 `json:"mad_multiplier"`
		MinStations   int     `json:"min_stations"`
		LagS          int     `json:"lag_s"`
	} `json:"match"`
	Alarm struct {
		WindowH      int     `json:"window_h"`
		BaselineDays int     `json:"baseline_days"`
		Factor       float64 `json:"factor"`
		MinEvents    int     `json:"min_events"`
	} `json:"alarm"`
}

func (p *SimilaritySettings) check(volcanoStations []string) error {
	if p.Channel == "" {
		p.Channel = "HHZ"
	}
	if p.BandHz == [2]float64{} {
		p.BandHz = [2]float64{2, 10}
	}
	if p.Phase == "" {
		p.Phase = "P"
	}
	if p.PreS == 0 && p.PostS == 0 {
		p.PreS, p.PostS = 0.5, 4
	}
	if p.MaxLagS == 0 {
		p.MaxLagS = 0.5
	}
	if p.CCThreshold == 0 {
		p.CCThreshold = 0.8
	}
	if p.MinStations == 0 {
		p.MinStations = 2
	}
	if p.LookbackDays == 0 {
		p.LookbackDays = 30
	}
	if p.Match.MADMultiplier == 0 {
		p.Match.MADMultiplier = 9
	}
	if p.Match.MinStations == 0 {
		p.Match.MinStations = p.MinStations
	}
	if p.Match.LagS == 0 {
		p.Match.LagS = 120
	}
	if p.Alarm.WindowH == 0 {
		p.Alarm.WindowH = 6
	}
	if p.Alarm.BaselineDays == 0 {
		p.Alarm.BaselineDays = 7
	}
	if p.Alarm.Factor == 0 {
		p.Alarm.Factor = 4
	}
	if p.Alarm.MinEvents == 0 {
		p.Alarm.MinEvents = 5
	}
	if len(p.Stations) == 0 {
		p.Stations = append([]string(nil), volcanoStations...)
	}
	seen := map[string]bool{}
	for _, s := range p.Stations {
		if !stationCodeRe.MatchString(s) || seen[s] {
			return fmt.Errorf("similarity stations: %q is not a unique NET.STA code", s)
		}
		if !slices.Contains(volcanoStations, s) {
			return fmt.Errorf("similarity stations: %s is not one of the volcano's stations", s)
		}
		seen[s] = true
	}
	switch {
	case !seedChannelRe.MatchString(p.Channel):
		return fmt.Errorf("similarity: channel is three letters or digits")
	case p.Phase != "P" && p.Phase != "S":
		return fmt.Errorf("similarity: phase is P or S")
	case !(p.PreS >= 0 && p.PostS > 0 && p.PreS+p.PostS <= 30):
		return fmt.Errorf("similarity: pre_s >= 0, post_s > 0 and the window at most 30 s")
	case !(p.MaxLagS > 0 && p.MaxLagS <= 5):
		return fmt.Errorf("similarity: max_lag_s must be above 0 and at most 5")
	case !(p.CCThreshold >= 0.5 && p.CCThreshold <= 0.99):
		return fmt.Errorf("similarity: cc_threshold must be 0.5 to 0.99")
	case p.MinStations < 1 || p.MinStations > 50 || p.Match.MinStations < 1 || p.Match.MinStations > 50:
		return fmt.Errorf("similarity: min_stations 1 to 50")
	case p.LookbackDays < 1 || p.LookbackDays > 365:
		return fmt.Errorf("similarity: lookback_days 1 to 365")
	case !(p.Match.MADMultiplier >= 3 && p.Match.MADMultiplier <= 30):
		return fmt.Errorf("similarity match: mad_multiplier 3 to 30")
	case p.Alarm.WindowH < 1 || p.Alarm.WindowH > 72 || p.Alarm.BaselineDays < 1 || p.Alarm.BaselineDays > 90:
		return fmt.Errorf("similarity alarm: window_h 1 to 72, baseline_days 1 to 90")
	case !(p.Alarm.Factor >= 1.5 && p.Alarm.Factor <= 100) || p.Alarm.MinEvents < 2 || p.Alarm.MinEvents > 1000:
		return fmt.Errorf("similarity alarm: factor 1.5 to 100, min_events 2 to 1000")
	}
	if err := lag("similarity match", p.Match.LagS); err != nil {
		return err
	}
	if err := band("similarity band_hz", p.BandHz); err != nil {
		return err
	}
	if p.Enabled && len(p.Stations) < p.MinStations {
		return fmt.Errorf("similarity: needs at least min_stations (%d) reference stations", p.MinStations)
	}
	return nil
}

// ASLSettings tune amplitude source location on a grid around the summit and reduced displacement per station.
type ASLSettings struct {
	Enabled     bool               `json:"enabled"`
	Stations    []string           `json:"stations"` // among the volcano's; default all of them
	Channel     string             `json:"channel"`
	BandHz      [2]float64         `json:"band_hz"`
	WindowS     int                `json:"window_s"`
	StepS       int                `json:"step_s"`
	LagS        int                `json:"lag_s"`
	Wave        string             `json:"wave"` // surface or body: the geometric spreading
	Q           float64            `json:"q"`
	SpeedKmS    float64            `json:"speed_km_s"`
	MinStations int                `json:"min_stations"`
	SiteFactors map[string]float64 `json:"site_factors"`
	Grid        struct {
		HalfWidthKm float64 `json:"half_width_km"`
		SpacingM    float64 `json:"spacing_m"`
	} `json:"grid"`
	DR struct {
		Enabled      *bool   `json:"enabled"`
		AlarmCm2     float64 `json:"alarm_cm2"`
		AlarmMinutes int     `json:"alarm_minutes"`
	} `json:"dr"`
}

func (p *ASLSettings) check(volcanoStations []string, hasSummit bool) error {
	if p.Channel == "" {
		p.Channel = "HHZ"
	}
	if p.BandHz == [2]float64{} {
		p.BandHz = [2]float64{5, 10}
	}
	if p.WindowS == 0 {
		p.WindowS = 60
	}
	if p.StepS == 0 {
		p.StepS = 60
	}
	if p.LagS == 0 {
		p.LagS = 120
	}
	if p.Wave == "" {
		p.Wave = "surface"
	}
	if p.Q == 0 {
		p.Q = 50
	}
	if p.SpeedKmS == 0 {
		p.SpeedKmS = 1.5
	}
	if p.MinStations == 0 {
		p.MinStations = 4
	}
	if p.Grid.HalfWidthKm == 0 {
		p.Grid.HalfWidthKm = 6
	}
	if p.Grid.SpacingM == 0 {
		p.Grid.SpacingM = 120
	}
	if p.DR.Enabled == nil {
		on := true
		p.DR.Enabled = &on
	}
	if p.DR.AlarmMinutes == 0 {
		p.DR.AlarmMinutes = 10
	}
	if p.SiteFactors == nil {
		p.SiteFactors = map[string]float64{}
	}
	if len(p.Stations) == 0 {
		p.Stations = append([]string(nil), volcanoStations...)
	}
	seen := map[string]bool{}
	for _, s := range p.Stations {
		if !stationCodeRe.MatchString(s) || seen[s] {
			return fmt.Errorf("asl stations: %q is not a unique NET.STA code", s)
		}
		if !slices.Contains(volcanoStations, s) {
			return fmt.Errorf("asl stations: %s is not one of the volcano's stations", s)
		}
		seen[s] = true
	}
	for s, f := range p.SiteFactors {
		if !seen[s] {
			return fmt.Errorf("asl site_factors: %s is not one of the asl stations", s)
		}
		if !(f >= 0.05 && f <= 20) {
			return fmt.Errorf("asl site_factors: %s must be 0.05 to 20", s)
		}
	}
	side := 2*p.Grid.HalfWidthKm*1000/p.Grid.SpacingM + 1
	switch {
	case !seedChannelRe.MatchString(p.Channel):
		return fmt.Errorf("asl: channel is three letters or digits")
	case p.WindowS < 10 || p.WindowS > 600 || p.StepS < 10 || p.StepS > 600:
		return fmt.Errorf("asl: window_s and step_s must be 10 to 600")
	case p.Wave != "surface" && p.Wave != "body":
		return fmt.Errorf("asl: wave is surface or body")
	case !(p.Q >= 5 && p.Q <= 2000):
		return fmt.Errorf("asl: q must be 5 to 2000")
	case !(p.SpeedKmS >= 0.1 && p.SpeedKmS <= 6):
		return fmt.Errorf("asl: speed_km_s must be 0.1 to 6")
	case p.MinStations < 3 || p.MinStations > 50:
		return fmt.Errorf("asl: min_stations 3 to 50")
	case !(p.Grid.HalfWidthKm >= 0.5 && p.Grid.HalfWidthKm <= 50) || !(p.Grid.SpacingM >= 10 && p.Grid.SpacingM <= 5000):
		return fmt.Errorf("asl grid: half_width_km 0.5 to 50, spacing_m 10 to 5000")
	case side < 3 || side > 401:
		return fmt.Errorf("asl grid: 3 to 401 nodes per side (now %.0f)", side)
	case p.DR.AlarmCm2 < 0 || p.DR.AlarmCm2 > 10000 || p.DR.AlarmMinutes < 1 || p.DR.AlarmMinutes > 1440:
		return fmt.Errorf("asl dr: alarm_cm2 0 to 10000, alarm_minutes 1 to 1440")
	}
	if err := lag("asl", p.LagS); err != nil {
		return err
	}
	if err := band("asl band_hz", p.BandHz); err != nil {
		return err
	}
	if p.Enabled && len(p.Stations) < p.MinStations {
		return fmt.Errorf("asl: needs at least min_stations (%d) stations", p.MinStations)
	}
	if (p.Enabled || *p.DR.Enabled) && !hasSummit {
		return fmt.Errorf("asl: needs location.summit, the centre of the grid and the vent for DR")
	}
	return nil
}

var (
	stationCodeRe = regexp.MustCompile(`^[A-Z0-9]{1,8}\.[A-Z0-9-]{1,8}$`)
	seedChannelRe = regexp.MustCompile(`^[A-Z0-9]{3}$`)
	channelListRe = regexp.MustCompile(`^[A-Z0-9]{3}(,[A-Z0-9]{3}){0,3}$`)
	channelPatRe  = regexp.MustCompile(`^[A-Z0-9?*]{1,3}$`)
	volcanoIDRe   = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)
)

func band(name string, b [2]float64) error {
	if !(b[0] > 0 && b[1] > b[0] && b[1] <= 500) {
		return fmt.Errorf("%s: a band is [low, high] Hz with 0 < low < high <= 500", name)
	}
	return nil
}

func lag(name string, s int) error {
	if s < 0 || s > 3600 {
		return fmt.Errorf("%s lag_s must be 0 to 3600", name)
	}
	return nil
}

// checkApps fills the algorithms' defaults and checks the applications' settings.
func (v *Volcano) checkApps() error {
	seen := map[string]bool{}
	for _, s := range v.Stations {
		if !stationCodeRe.MatchString(s) || seen[s] {
			return fmt.Errorf("stations: %q is not a unique NET.STA code", s)
		}
		seen[s] = true
	}
	if w := v.Waveforms; w != nil && w.MainsHz != 0 && !(w.MainsHz >= 40 && w.MainsHz <= 70) {
		return fmt.Errorf("waveforms: mains_hz is 0 (unset) or 40 to 70 Hz")
	}
	if d := v.Detector; d != nil {
		if d.Channel == "" {
			d.Channel = "HHZ"
		}
		if d.MinStations == 0 {
			d.MinStations = 3
		}
		if d.BandHz == [2]float64{} {
			d.BandHz = [2]float64{1, 15}
		}
		if d.STAS == 0 {
			d.STAS = 1
		}
		if d.LTAS == 0 {
			d.LTAS = 30
		}
		if d.TriggerOn == 0 {
			d.TriggerOn = 3.5
		}
		if d.TriggerOff == 0 {
			d.TriggerOff = 1.5
		}
		if d.MergeS == 0 {
			d.MergeS = 15
		}
		if !channelListRe.MatchString(d.Channel) || d.MinStations < 1 || d.MinStations > 50 {
			return fmt.Errorf("detector: channel is three letters or digits, or up to four such codes with commas; min_stations 1 to 50")
		}
		if err := band("detector band_hz", d.BandHz); err != nil {
			return err
		}
		if !(d.STAS > 0 && d.LTAS > d.STAS && d.LTAS <= 600) || !(d.TriggerOn > d.TriggerOff && d.TriggerOff > 0) {
			return fmt.Errorf("detector: 0 < sta_s < lta_s <= 600 and trigger_on > trigger_off > 0")
		}
		if d.MergeS < 0.5 || d.MergeS > 60 {
			return fmt.Errorf("detector: merge_s 0.5 to 60")
		}
		if d.SplitRatio != 0 && (d.SplitRatio < 2 || d.SplitRatio > 50) {
			return fmt.Errorf("detector: split_ratio 2 to 50, or 0 for off")
		}
		if d.Enabled && len(v.Stations) < d.MinStations {
			return fmt.Errorf("detector: needs at least min_stations (%d) stations", d.MinStations)
		}
	}
	if m := v.MLPicker; m != nil {
		if m.Channels == "" {
			m.Channels = "HH?"
		}
		if m.MinStations == 0 {
			m.MinStations = 3
		}
		if !channelPatRe.MatchString(m.Channels) || len(m.Channels) != 3 || m.MinStations < 1 || m.MinStations > 50 {
			return fmt.Errorf("mlpicker: channels is a three-character pattern (HH?), min_stations 1 to 50")
		}
	}
	if p := v.RSAM; p != nil {
		if err := p.check("rsam"); err != nil {
			return err
		}
	}
	if p := v.Spectral; p != nil {
		if err := p.check("spectral"); err != nil {
			return err
		}
		if p.SSAM.Bands == 0 {
			p.SSAM.LowHz, p.SSAM.HighHz, p.SSAM.Bands = 0.25, 25, 16
		}
		if p.FI.Lower == [2]float64{} {
			p.FI.Lower, p.FI.Upper = [2]float64{1, 2}, [2]float64{10, 20}
		}
		if p.DSAR.Numerator == [2]float64{} {
			p.DSAR.Numerator, p.DSAR.Denominator = [2]float64{4.5, 8}, [2]float64{8, 16}
		}
		for _, e := range []error{band("spectral ssam", [2]float64{p.SSAM.LowHz, p.SSAM.HighHz}), band("spectral fi.lower", p.FI.Lower),
			band("spectral fi.upper", p.FI.Upper), band("spectral dsar.numerator", p.DSAR.Numerator), band("spectral dsar.denominator", p.DSAR.Denominator)} {
			if e != nil {
				return e
			}
		}
		if p.SSAM.Bands < 1 || p.SSAM.Bands > 16 {
			return fmt.Errorf("spectral ssam: bands must be 1 to 16")
		}
	}
	if p := v.Similarity; p != nil {
		if err := p.check(v.Stations); err != nil {
			return err
		}
	}
	if p := v.Noise; p != nil {
		if err := p.check(v.Stations); err != nil {
			return err
		}
	}
	if p := v.ASL; p != nil {
		if err := p.check(v.Stations, v.Location != nil && (v.Location.Summit.Lat != 0 || v.Location.Summit.Lon != 0)); err != nil {
			return err
		}
	}
	if err := v.checkEventModel(); err != nil {
		return err
	}
	if len(v.Classification) > 0 {
		var c struct {
			LagS *float64 `json:"lag_s"`
		}
		if err := json.Unmarshal(v.Classification, &c); err != nil {
			return fmt.Errorf("classification: %w", err)
		}
		if c.LagS != nil && (*c.LagS < 0 || *c.LagS > 3600) {
			return fmt.Errorf("classification lag_s must be 0 to 3600")
		}
	}
	return nil
}

func (p *ProductSettings) check(name string) error {
	if p.InputChannel == "" {
		p.InputChannel = "HHZ"
	}
	if p.LagS == 0 {
		p.LagS = 120
	}
	if !channelListRe.MatchString(p.InputChannel) {
		return fmt.Errorf("%s: input_channel is three letters or digits, or up to four such codes with commas", name)
	}
	return lag(name, p.LagS)
}

// ValidateVolcanoSettings checks one volcano's document and returns it normalised (defaults filled, no id).
func ValidateVolcanoSettings(scope string, doc json.RawMessage) (json.RawMessage, error) {
	if !volcanoIDRe.MatchString(scope) {
		return nil, settingsdoc.Invalid("%q is not a volcano id (lower-case letters, digits and dashes)", scope)
	}
	var v Volcano
	if err := settingsdoc.Decode(doc, &v); err != nil {
		return nil, settingsdoc.Invalid("%s: %v", scope, err)
	}
	if v.ID != "" && v.ID != scope {
		return nil, settingsdoc.Invalid("id %q does not match %q", v.ID, scope)
	}
	v.ID = scope
	c := Config{Volcanoes: []Volcano{v}}
	if err := c.resolveVolcanoes(); err != nil {
		return nil, settingsdoc.Invalid("%v", err)
	}
	v = c.Volcanoes[0]
	v.ID = ""
	return json.Marshal(v)
}

// Settings holds the volcanoes and the alert routing as their documents say now.
type Settings struct {
	Store        *settingsdoc.Store
	RoutingStore *settingsdoc.Store

	mu          sync.Mutex
	cur         atomic.Pointer[Config]
	routing     atomic.Pointer[Routing]
	docs        *settingsdoc.Handlers
	routingDocs *settingsdoc.Handlers
}

// NewSettings loads the current volcano and routing documents.
func NewSettings(ctx context.Context, store, routing *settingsdoc.Store) (*Settings, error) {
	s := &Settings{Store: store, RoutingStore: routing}
	s.docs = &settingsdoc.Handlers{Store: store, Kind: VolcanoSettingsKind, Validate: ValidateVolcanoSettings,
		Audit: settingsdoc.AuditLog("events", "volcano-settings")}
	s.routingDocs = &settingsdoc.Handlers{Store: routing, Kind: RoutingSettingsKind, Validate: ValidateRoutingSettings,
		Audit: settingsdoc.AuditLog("events", "alert-routing")}
	if _, err := routing.Refresh(ctx); err != nil {
		return nil, err
	}
	if err := s.loadRouting(routing.Current()); err != nil {
		return nil, err
	}
	if _, err := store.Refresh(ctx); err != nil {
		return nil, err
	}
	if err := s.load(store.Current()); err != nil {
		return nil, err
	}
	return s, nil
}

// StaticSettings serves a fixed configuration, for tests and tools.
func StaticSettings(c Config) *Settings {
	s := &Settings{}
	s.routing.Store(&c.Routing)
	PreferOrigins(c)
	s.cur.Store(&c)
	return s
}

// Config is the configuration now.
func (s *Settings) Config() Config {
	if c := s.cur.Load(); c != nil {
		return *c
	}
	return Config{Routing: s.currentRouting()}
}

func (s *Settings) load(cur map[string]settingsdoc.Entry) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := Config{Routing: s.currentRouting()}
	ids := make([]string, 0, len(cur))
	for id := range cur {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		var v Volcano
		if err := json.Unmarshal(cur[id].Doc, &v); err != nil {
			return fmt.Errorf("volcano %s: %w", id, err)
		}
		v.ID = id
		c.Volcanoes = append(c.Volcanoes, v)
	}
	if err := c.resolveVolcanoes(); err != nil {
		return err
	}
	PreferOrigins(c)
	s.cur.Store(&c)
	return nil
}

// Watch reloads the volcanoes on every change, polling every interval, until ctx ends. A set of documents that
// does not load (it was validated when written) keeps the volcanoes already loaded.
func (s *Settings) Watch(ctx context.Context, every time.Duration) {
	s.Store.Watch(ctx, every, func(cur map[string]settingsdoc.Entry) {
		if err := s.load(cur); err != nil {
			slog.Error("events: volcano settings not applied; keeping the ones loaded", "err", err)
			return
		}
		slog.Info("events: volcano settings loaded", "volcanoes", len(cur), "stamp", s.Store.Stamp())
	})
}

// Seed writes the seed file's volcanoes when the database holds none.
func (s *Settings) Seed(ctx context.Context, path string) (bool, error) {
	ok, err := s.Store.SeedFile(ctx, path, VolcanoSettingsKind, ValidateVolcanoSettings)
	if err != nil || !ok {
		return ok, err
	}
	return true, s.load(s.Store.Current())
}

func (a *API) mountSettings(mux *http.ServeMux) {
	if a.Settings == nil || a.Settings.docs == nil {
		return
	}
	a.Settings.docs.Mount(mux, "/v1/settings", permSettingsRead, permSettingsUpdate, func(w http.ResponseWriter, r *http.Request, perm string) (string, bool) {
		t, ok := a.require(w, r, perm, resname.Platform)
		return t.Subject, ok
	})
	a.mountRoutingSettings(mux)
}

// VolcanoSettings stores the volcanoes' documents in the events database.
func (s *Store) VolcanoSettings() settingsdoc.Backend {
	return &settingsdoc.PG{Pool: s.db, Table: volcanoSettingsTable}
}
