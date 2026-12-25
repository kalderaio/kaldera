// Package inventory holds the data plane's stream registry: networks, stations and stream epochs, each stream named
// by its FDSN Source Identifier. It is imported from a SeisComP inventory (schema 0.9 to 0.13) and
// stored as JSON; ingest uses it to refuse records for unknown streams or with the wrong sample rate.
package inventory

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Stream kinds.
const (
	KindWaveform = "waveform"
	KindScalar   = "scalar" // a regular series of integer values, such as RSAM (stored as miniSEED like a waveform)
	KindLog      = "log"
	// Segment kinds: one file per interval, bytes in the object store and only metadata on the bus. GNSS RINEX is
	// "file"; cameras "image" and "video"; DOAS "spectrum".
	KindFile     = "file"
	KindImage    = "image"
	KindVideo    = "video"
	KindSpectrum = "spectrum"
)

// Sampled reports whether a kind has a sample rate and integer samples.
func Sampled(kind string) bool { return kind == KindWaveform || kind == KindScalar }

// Segmented reports whether a kind is delivered as one file per interval.
func Segmented(kind string) bool {
	return kind == KindFile || kind == KindImage || kind == KindVideo || kind == KindSpectrum
}

// Inventory is the stream registry document.
type Inventory struct {
	Source   string    `json:"source,omitempty"` // where it was imported from
	Warnings []string  `json:"-"`                // import problems that did not stop the import
	Networks []Network `json:"networks"`
}

type Network struct {
	Code        string     `json:"code"`
	Description string     `json:"description,omitempty"`
	Start       *time.Time `json:"start,omitempty"`
	End         *time.Time `json:"end,omitempty"`
	Comments    []Comment  `json:"comments,omitempty"`
	Operators   []Operator `json:"operators,omitempty"`
	Stations    []Station  `json:"stations"`
}

// Station is a logical FDSN station epoch.
type Station struct {
	Code        string      `json:"code"`
	Name        string      `json:"name,omitempty"` // the site name
	Description string      `json:"description,omitempty"`
	Latitude    float64     `json:"latitude"`
	Longitude   float64     `json:"longitude"`
	ElevationM  float64     `json:"elevation_m"`
	Start       *time.Time  `json:"start,omitempty"`
	End         *time.Time  `json:"end,omitempty"`
	Restricted  bool        `json:"restricted"`
	Site        *Site       `json:"site,omitempty"`
	Vault       string      `json:"vault,omitempty"`
	Geology     string      `json:"geology,omitempty"`
	Equipment   []Equipment `json:"equipment,omitempty"`
	Operators   []Operator  `json:"operators,omitempty"`
	Comments    []Comment   `json:"comments,omitempty"`
	// HomeRegion is the region that owns the station. Empty means this region. A merged national
	// inventory sets it for every station another region owns (federate inventory).
	HomeRegion string   `json:"home_region,omitempty"`
	Streams    []Stream `json:"streams"`
}

// Stream is one stream epoch.
type Stream struct {
	SID           string    `json:"sid"`
	Kind          string    `json:"kind"`
	Location      string    `json:"location"`
	Channel       string    `json:"channel"`
	SampleRate    float64   `json:"sample_rate"` // 0 for log streams
	AzimuthDeg    float64   `json:"azimuth_deg"`
	DipDeg        float64   `json:"dip_deg"`
	DepthM        float64   `json:"depth_m"`
	Gain          float64   `json:"gain,omitempty"` // overall sensitivity, counts per GainUnit
	GainFrequency float64   `json:"gain_frequency,omitempty"`
	GainUnit      string    `json:"gain_unit,omitempty"`
	Description   string    `json:"description,omitempty"`
	Types         []string  `json:"types,omitempty"`  // StationXML channel types: CONTINUOUS, GEOPHYSICAL, HEALTH…
	Sensor        string    `json:"sensor,omitempty"` // the sensor's description
	Response      *Response `json:"response,omitempty"`
	Datalogger    string    `json:"datalogger,omitempty"` // the datalogger's description
	// The rest of the sensor and datalogger records (their Description is the string above), and the preamplifier.
	SensorEquipment     *Equipment `json:"sensor_equipment,omitempty"`
	DataloggerEquipment *Equipment `json:"datalogger_equipment,omitempty"`
	PreAmplifier        *Equipment `json:"preamplifier,omitempty"`
	Comments            []Comment  `json:"comments,omitempty"`
	// Segment kinds: how often one segment is expected (3600 for hourly RINEX) and its format (rinex3-obs, jpeg…).
	SegmentSeconds int        `json:"segment_seconds,omitempty"`
	Format         string     `json:"format,omitempty"`
	Start          *time.Time `json:"start,omitempty"`
	End            *time.Time `json:"end,omitempty"`
}

// Site details beyond the station's Name.
type Site struct {
	Description string `json:"description,omitempty"`
	Town        string `json:"town,omitempty"`
	County      string `json:"county,omitempty"`
	Region      string `json:"region,omitempty"`
	Country     string `json:"country,omitempty"`
}

type Equipment struct {
	Type             string      `json:"type,omitempty"`
	Description      string      `json:"description,omitempty"`
	Manufacturer     string      `json:"manufacturer,omitempty"`
	Vendor           string      `json:"vendor,omitempty"`
	Model            string      `json:"model,omitempty"`
	SerialNumber     string      `json:"serial_number,omitempty"`
	InstallationDate *time.Time  `json:"installation_date,omitempty"`
	RemovalDate      *time.Time  `json:"removal_date,omitempty"`
	CalibrationDates []time.Time `json:"calibration_dates,omitempty"`
	ResourceID       string      `json:"resource_id,omitempty"`
}

type Comment struct {
	ID      *int       `json:"id,omitempty"`
	Subject string     `json:"subject,omitempty"`
	Value   string     `json:"value"`
	Begin   *time.Time `json:"begin,omitempty"`
	End     *time.Time `json:"end,omitempty"`
	Authors []Person   `json:"authors,omitempty"`
}

type Operator struct {
	Agency   string   `json:"agency"`
	Contacts []Person `json:"contacts,omitempty"`
	WebSite  string   `json:"website,omitempty"`
}

type Person struct {
	Names    []string `json:"names,omitempty"`
	Agencies []string `json:"agencies,omitempty"`
	Emails   []string `json:"emails,omitempty"`
	Phones   []Phone  `json:"phones,omitempty"`
}

// Phone is a StationXML phone number; Number is written as digits-digits.
type Phone struct {
	Description string `json:"description,omitempty"`
	CountryCode *int   `json:"country_code,omitempty"`
	AreaCode    int    `json:"area_code"`
	Number      string `json:"number"`
}

// Load reads an inventory JSON file and checks it.
func Load(path string) (*Inventory, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var inv Inventory
	if err := json.Unmarshal(data, &inv); err != nil {
		return nil, fmt.Errorf("inventory %s: %w", path, err)
	}
	if err := inv.Check(); err != nil {
		return nil, fmt.Errorf("inventory %s: %w", path, err)
	}
	return &inv, nil
}

// Check validates codes, identifiers and epochs.
func (inv *Inventory) Check() error {
	seen := map[string][]Stream{}
	for _, n := range inv.Networks {
		for _, s := range n.Stations {
			for _, st := range s.Streams {
				want, err := mseed3.SID(n.Code, s.Code, st.Location, st.Channel)
				if err != nil {
					return fmt.Errorf("%s.%s: %w", n.Code, s.Code, err)
				}
				if st.SID != want {
					return fmt.Errorf("stream %s: SID should be %s", st.SID, want)
				}
				switch st.Kind {
				case KindWaveform, KindScalar:
					if !(st.SampleRate > 0) {
						return fmt.Errorf("stream %s: %s stream needs a sample rate", st.SID, st.Kind)
					}
				case KindLog:
					if st.SampleRate != 0 {
						return fmt.Errorf("stream %s: log stream has sample rate 0", st.SID)
					}
				case KindFile, KindImage, KindVideo, KindSpectrum:
					if st.SampleRate != 0 || st.SegmentSeconds <= 0 || st.Format == "" {
						return fmt.Errorf("stream %s: a %s stream needs segment_seconds and format, and no sample rate", st.SID, st.Kind)
					}
				default:
					return fmt.Errorf("stream %s: unknown kind %q", st.SID, st.Kind)
				}
				for _, other := range seen[st.SID] {
					if overlaps(other, st) {
						return fmt.Errorf("stream %s: overlapping epochs", st.SID)
					}
				}
				seen[st.SID] = append(seen[st.SID], st)
			}
		}
	}
	return nil
}

func overlaps(a, b Stream) bool {
	aEnd, bEnd := farFuture, farFuture
	if a.End != nil {
		aEnd = *a.End
	}
	if b.End != nil {
		bEnd = *b.End
	}
	aStart, bStart := time.Time{}, time.Time{}
	if a.Start != nil {
		aStart = *a.Start
	}
	if b.Start != nil {
		bStart = *b.Start
	}
	return aStart.Before(bEnd) && bStart.Before(aEnd)
}

var farFuture = time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)

// Save writes the inventory as indented JSON.
func (inv *Inventory) Save(path string) error {
	data, err := json.MarshalIndent(inv, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(data, '\n'), 0o644)
}

// Index answers lookups by SID and time.
type Index struct {
	epochs map[string][]Stream
}

// ErrUnknownStream means no stream epoch exists for a SID at a time.
var ErrUnknownStream = errors.New("inventory: unknown stream")

func NewIndex(inv *Inventory) *Index {
	ix := &Index{epochs: map[string][]Stream{}}
	for _, n := range inv.Networks {
		for _, s := range n.Stations {
			for _, st := range s.Streams {
				ix.epochs[st.SID] = append(ix.epochs[st.SID], st)
			}
		}
	}
	for _, e := range ix.epochs {
		sort.Slice(e, func(i, j int) bool { return startOf(e[i]).Before(startOf(e[j])) })
	}
	return ix
}

func startOf(s Stream) time.Time {
	if s.Start == nil {
		return time.Time{}
	}
	return *s.Start
}

// Find returns the stream epoch valid at t.
func (ix *Index) Find(sid string, t time.Time) (Stream, error) {
	es, ok := ix.epochs[sid]
	if !ok {
		return Stream{}, fmt.Errorf("%w: %s", ErrUnknownStream, sid)
	}
	for _, e := range es {
		if (e.Start == nil || !t.Before(*e.Start)) && (e.End == nil || t.Before(*e.End)) {
			return e, nil
		}
	}
	return Stream{}, fmt.Errorf("%w: %s has no epoch at %s", ErrUnknownStream, sid, t.UTC().Format(time.RFC3339))
}

// SIDs lists every stream identifier, sorted.
func (ix *Index) SIDs() []string {
	out := make([]string, 0, len(ix.epochs))
	for s := range ix.epochs {
		out = append(out, s)
	}
	sort.Strings(out)
	return out
}
