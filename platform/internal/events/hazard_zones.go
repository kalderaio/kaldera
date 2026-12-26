package events

import (
	"encoding/json"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

// Each volcano's hazard zone map is one versioned settings document (scope: the volcano id), apart from the volcano
// settings because the applications poll those and an outline can be large. It is a planning map: where flows could
// reach, not where they are.

const (
	HazardZonesKind     = "events.hazard-zones"
	hazardSettingsTable = "events_hazard_settings"
	maxHazardBody       = 8 << 20
	maxHazardZones      = 12
	maxHazardPoints     = 50_000
)

// HazardMap is a volcano's published hazard zones, the most dangerous first.
type HazardMap struct {
	Title  string       `json:"title"`
	Source string       `json:"source"` // who issued the map
	Issued string       `json:"issued"` // YYYY-MM-DD
	Zones  []HazardZone `json:"zones"`
}

// HazardZone is one zone. Areas are GeoJSON MultiPolygon coordinates in WGS 84: polygons, rings, [lon, lat].
type HazardZone struct {
	Name    string          `json:"name"`
	Meaning string          `json:"meaning"`
	Color   string          `json:"color"`
	Areas   [][][][]float64 `json:"areas"`
}

// ValidateHazardZones checks a hazard map and returns it normalised.
func ValidateHazardZones(scope string, doc json.RawMessage) (json.RawMessage, error) {
	if !volcanoIDRe.MatchString(scope) {
		return nil, settingsdoc.Invalid("%q is not a volcano id", scope)
	}
	var m HazardMap
	if err := settingsdoc.Decode(doc, &m); err != nil {
		return nil, settingsdoc.Invalid("%v", err)
	}
	if err := m.check(time.Now()); err != nil {
		return nil, err
	}
	return json.Marshal(m)
}

func (m *HazardMap) check(now time.Time) error {
	m.Title, m.Source, m.Issued = strings.TrimSpace(m.Title), strings.TrimSpace(m.Source), strings.TrimSpace(m.Issued)
	if m.Title == "" || utf8.RuneCountInString(m.Title) > 120 {
		return settingsdoc.Invalid("title must be 1 to 120 characters")
	}
	if m.Source == "" || utf8.RuneCountInString(m.Source) > 120 {
		return settingsdoc.Invalid("source must be 1 to 120 characters")
	}
	issued, err := time.Parse(time.DateOnly, m.Issued)
	if err != nil {
		return settingsdoc.Invalid("issued must be a date, YYYY-MM-DD")
	}
	if issued.After(now.Add(24 * time.Hour)) { // today is a day ahead in some time zones
		return settingsdoc.Invalid("issued is in the future")
	}
	if len(m.Zones) == 0 || len(m.Zones) > maxHazardZones {
		return settingsdoc.Invalid("a hazard map has 1 to %d zones", maxHazardZones)
	}
	seen, points := map[string]bool{}, 0
	for i := range m.Zones {
		z := &m.Zones[i]
		z.Name, z.Meaning, z.Color = strings.TrimSpace(z.Name), strings.TrimSpace(z.Meaning), strings.ToLower(strings.TrimSpace(z.Color))
		if z.Name == "" || utf8.RuneCountInString(z.Name) > 60 {
			return settingsdoc.Invalid("zone %d: name must be 1 to 60 characters", i+1)
		}
		if k := strings.ToLower(z.Name); seen[k] {
			return settingsdoc.Invalid("two zones are named %q", z.Name)
		} else {
			seen[k] = true
		}
		if utf8.RuneCountInString(z.Meaning) > 300 {
			return settingsdoc.Invalid("%s: meaning must be at most 300 characters", z.Name)
		}
		if !typeColor.MatchString(z.Color) {
			return settingsdoc.Invalid("%s: color must be #rrggbb", z.Name)
		}
		if len(z.Areas) == 0 {
			return settingsdoc.Invalid("%s has no area", z.Name)
		}
		for _, polygon := range z.Areas {
			if len(polygon) == 0 {
				return settingsdoc.Invalid("%s has an empty polygon", z.Name)
			}
			for _, ring := range polygon {
				if err := checkRing(ring); err != "" {
					return settingsdoc.Invalid("%s: %s", z.Name, err)
				}
				points += len(ring)
			}
		}
	}
	if points > maxHazardPoints {
		return settingsdoc.Invalid("the map has %d points, more than %d: simplify the outlines", points, maxHazardPoints)
	}
	return nil
}

func checkRing(ring [][]float64) string {
	if len(ring) < 4 {
		return "an outline needs at least four points"
	}
	for _, p := range ring {
		if len(p) != 2 {
			return "a point must be [longitude, latitude]"
		}
		if math.Abs(p[0]) > 180 || math.Abs(p[1]) > 90 {
			return "coordinates must be longitude and latitude in WGS 84"
		}
	}
	if a, b := ring[0], ring[len(ring)-1]; a[0] != b[0] || a[1] != b[1] {
		return "an outline must end where it starts"
	}
	return ""
}

func (a *API) mountHazardZones(mux *http.ServeMux) {
	if a.HazardZones == nil {
		return
	}
	docs := &settingsdoc.Handlers{Store: a.HazardZones, Kind: HazardZonesKind, Validate: ValidateHazardZones, MaxBody: maxHazardBody,
		Audit: settingsdoc.AuditLog("events", "hazard-zones")}
	docs.Mount(mux, "/v1/hazard-zones", permSettingsRead, permSettingsUpdate, func(w http.ResponseWriter, r *http.Request, perm string) (string, bool) {
		t, ok := a.require(w, r, perm, resname.Platform)
		return t.Subject, ok
	})
}

// HazardZones stores the hazard maps in the events database.
func (s *Store) HazardZones() settingsdoc.Backend {
	return &settingsdoc.PG{Pool: s.db, Table: hazardSettingsTable}
}
