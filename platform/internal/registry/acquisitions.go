package registry

import (
	"fmt"
	"net"
	"regexp"
	"strconv"
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Accepted values for an acquisition's fields.
var (
	AcquisitionMethods   = []string{"agent-driver", "agent-program", "gateway", "legacy-script"}
	AcquisitionProtocols = []string{"modbus-tcp", "modbus-rtu-tcp", "sdi12", "serial", "tcp", "http", "scream", "other"}
	AcquisitionOutputs   = []string{"platform", "database", "file"}
	AcquisitionStates    = []string{"planned", "legacy", "migrating", "managed", "retired"}
	AssetOSes            = []string{"linux", "windows", "other"}
)

const (
	assetEdgeComputer = "edge-computer"
	acqRetired        = "retired"
	acqLegacyScript   = "legacy-script"
)

var (
	acqIDPattern  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	serialPattern = regexp.MustCompile(`^serial:(/dev/[A-Za-z0-9._/-]+|COM[0-9]{1,3})$`)
)

// AcquisitionPatch changes an acquisition. A nil field is left as it is. Reason is required when it is retired.
type AcquisitionPatch struct {
	Name          *string
	InstrumentIDs *[]string
	HostAssetID   *string
	Method        *string
	StationCode   *string
	Protocol      *string
	Endpoint      *string
	LinkIDs       *[]string
	Output        *string
	OutputDetail  *string
	Software      *string
	State         *string
	Notes         *string
	Reason        string
}

// CreateAcquisition adds an acquisition. Without an id, one is made from the display name ("acq-st01-tilt"), numbered when
// that is taken. The state defaults to planned, and the output to platform except for legacy scripts.
func (s *Store) CreateAcquisition(actor string, in wire.Acquisition) (wire.Acquisition, error) {
	cur, err := s.current()
	if err != nil {
		return wire.Acquisition{}, err
	}
	a := cleanAcquisition(in)
	if a.State == "" {
		a.State = "planned"
	}
	if a.Output == "" && a.Method != acqLegacyScript {
		a.Output = "platform"
	}
	id := a.ID
	if id != "" {
		if !acqIDPattern.MatchString(id) {
			return wire.Acquisition{}, bad("an acquisition id is lower-case letters, digits and hyphens, up to 64")
		}
	} else {
		base := "acq-" + slug(a.DisplayName)
		if len(base) > 56 {
			base = strings.TrimSuffix(base[:56], "-")
		}
		id = base
		for n := 2; acquisitionIndex(cur, id) >= 0; n++ {
			id = fmt.Sprintf("%s-%d", base, n)
		}
	}
	a.ID = id
	_, err = s.mutate(actor, "acquisition", id, "created", "", func(d *wire.NetworkDocument) (string, error) {
		if acquisitionIndex(d, id) >= 0 {
			return "", bad("acquisition %s already exists", id)
		}
		if err := checkAcquisition(d, a); err != nil {
			return "", bad("%s", err)
		}
		d.Acquisitions = append(d.Acquisitions, a)
		return fmt.Sprintf("Acquisition added: %s (%s, %s)", a.DisplayName, a.Method, a.State), nil
	})
	if err != nil {
		return wire.Acquisition{}, err
	}
	return a, nil
}

// UpdateAcquisition applies a patch. Setting the state to retired is how an acquisition that ran ends: the record
// stays, and the change log notes it as retired with the reason.
func (s *Store) UpdateAcquisition(actor, id string, p AcquisitionPatch) (wire.Acquisition, error) {
	cur, err := s.current()
	if err != nil {
		return wire.Acquisition{}, err
	}
	kind, reason := "updated", strings.TrimSpace(p.Reason)
	if i := acquisitionIndex(cur, id); i >= 0 && p.State != nil {
		was := cur.Acquisitions[i].State
		switch {
		case *p.State == acqRetired && was != acqRetired:
			if reason == "" {
				return wire.Acquisition{}, bad("say why the acquisition is retired")
			}
			kind = "retired"
		case *p.State != acqRetired && was == acqRetired:
			kind = "restored"
		}
	}
	var out wire.Acquisition
	_, err = s.mutate(actor, "acquisition", id, kind, reason, func(d *wire.NetworkDocument) (string, error) {
		i := acquisitionIndex(d, id)
		if i < 0 {
			return "", ErrNotFound
		}
		a := d.Acquisitions[i]
		was := a.State
		var changed []string
		set := func(dst *string, v *string, label string) {
			if v != nil && strings.TrimSpace(*v) != *dst {
				*dst = strings.TrimSpace(*v)
				changed = append(changed, label)
			}
		}
		setList := func(dst *[]string, v *[]string, label string) {
			if v != nil && strings.Join(cleanIDs(*v), ",") != strings.Join(*dst, ",") {
				*dst = cleanIDs(*v)
				changed = append(changed, label)
			}
		}
		set(&a.DisplayName, p.Name, "name")
		setList(&a.InstrumentIDs, p.InstrumentIDs, "instruments")
		set(&a.HostAssetID, p.HostAssetID, "host")
		set(&a.Method, p.Method, "method")
		if p.StationCode != nil {
			up := strings.ToUpper(*p.StationCode)
			set(&a.StationCode, &up, "station code")
		}
		set(&a.Protocol, p.Protocol, "protocol")
		set(&a.Endpoint, p.Endpoint, "endpoint")
		setList(&a.LinkIDs, p.LinkIDs, "links")
		set(&a.Output, p.Output, "output")
		set(&a.OutputDetail, p.OutputDetail, "output detail")
		set(&a.Software, p.Software, "software")
		set(&a.State, p.State, "state")
		set(&a.Notes, p.Notes, "notes")
		if err := checkAcquisition(d, a); err != nil {
			return "", bad("%s", err)
		}
		d.Acquisitions[i] = a
		out = a
		switch {
		case len(changed) == 0:
			return "No fields changed", nil
		case a.State == acqRetired && was != acqRetired:
			return fmt.Sprintf("Acquisition %s retired", a.DisplayName), nil
		case was != a.State:
			return fmt.Sprintf("Acquisition %s %s → %s; updated: %s", a.DisplayName, was, a.State, strings.Join(changed, ", ")), nil
		}
		return fmt.Sprintf("Acquisition %s updated: %s", a.DisplayName, strings.Join(changed, ", ")), nil
	})
	return out, err
}

// DeleteAcquisition removes an acquisition recorded by mistake. One that ran under the platform, or was retired,
// has a history worth keeping and is retired instead.
func (s *Store) DeleteAcquisition(actor, id, reason string) error {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return bad("say why the acquisition is deleted")
	}
	_, err := s.mutate(actor, "acquisition", id, "deleted", reason, func(d *wire.NetworkDocument) (string, error) {
		i := acquisitionIndex(d, id)
		if i < 0 {
			return "", ErrNotFound
		}
		a := d.Acquisitions[i]
		if a.State != "planned" && a.State != "legacy" {
			return "", bad("%s is %s; only a planned or legacy record can be deleted. Set its state to retired instead", a.DisplayName, a.State)
		}
		for _, e := range d.Events {
			if e.ObjectType == "acquisition" && e.ObjectID == id && e.Kind == "retired" {
				return "", bad("%s was retired before; retire it again instead", a.DisplayName)
			}
		}
		d.Acquisitions = append(d.Acquisitions[:i], d.Acquisitions[i+1:]...)
		return fmt.Sprintf("Acquisition deleted: %s", a.DisplayName), nil
	})
	return err
}

// checkAcquisition applies every acquisition rule. References must exist for every record; the rules about where
// it runs (a placed, working computer, a station in use, places not retired) apply until it is retired.
func checkAcquisition(d *wire.NetworkDocument, a wire.Acquisition) error {
	if strings.TrimSpace(a.DisplayName) == "" || len(a.DisplayName) > 120 {
		return fmt.Errorf("an acquisition needs a name of up to 120 characters")
	}
	for _, f := range []struct {
		label, v string
		allowed  []string
	}{
		{"method", a.Method, AcquisitionMethods},
		{"protocol", a.Protocol, AcquisitionProtocols},
		{"output", a.Output, AcquisitionOutputs},
		{"state", a.State, AcquisitionStates},
	} {
		if !contains(f.allowed, f.v) {
			return fmt.Errorf("an acquisition's %s is one of %s", f.label, strings.Join(f.allowed, ", "))
		}
	}
	active := a.State != acqRetired
	legacy := a.Method == acqLegacyScript
	switch {
	case legacy && a.State == "managed":
		return fmt.Errorf("a legacy script is not managed by the platform; its state is planned, legacy, migrating or retired")
	case !legacy && a.Output != "platform":
		return fmt.Errorf("an agent or gateway sends its data to the platform; output %q is for legacy scripts", a.Output)
	}
	if err := checkEndpoint(a.Endpoint); err != nil {
		return err
	}

	if len(a.InstrumentIDs) == 0 {
		return fmt.Errorf("an acquisition reads at least one instrument")
	}
	seen := map[string]bool{}
	for _, id := range a.InstrumentIDs {
		if seen[id] {
			return fmt.Errorf("instrument %s is listed twice", id)
		}
		seen[id] = true
		in := findInstrument(d, id)
		if in == nil {
			return fmt.Errorf("instrument %s does not exist", id)
		}
		if active {
			if s := findSite(d, in.SiteID); s != nil && s.Retired() {
				return fmt.Errorf("instrument %s is at %s, which is retired", id, s.DisplayName)
			}
		}
	}

	host := findAsset(d, a.HostAssetID)
	if host == nil {
		return fmt.Errorf("host asset %q does not exist", a.HostAssetID)
	}
	if host.Kind != assetEdgeComputer {
		return fmt.Errorf("the host %s is a %s; an acquisition runs on an %s", host.AssetTag, host.Kind, assetEdgeComputer)
	}
	if active {
		if host.Lifecycle == "decommissioned" {
			return fmt.Errorf("the host %s is decommissioned", host.AssetTag)
		}
		if host.SiteID == "" {
			return fmt.Errorf("the host %s is not placed at a site; an acquisition runs where its computer is", host.AssetTag)
		}
	}

	if a.StationCode == "" {
		if !legacy {
			return fmt.Errorf("an agent or gateway reports as a station; give its station code")
		}
	} else if active {
		if stationByCode(d, a.StationCode) == nil {
			return fmt.Errorf("no station in use has the code %s", a.StationCode)
		}
	}

	seen = map[string]bool{}
	for _, id := range a.LinkIDs {
		if seen[id] {
			return fmt.Errorf("link %s is listed twice", id)
		}
		seen[id] = true
		if linkIndex(d, id) < 0 {
			return fmt.Errorf("link %s does not exist", id)
		}
	}
	return nil
}

// checkEndpoint accepts host:port or a serial device, and refuses anything that could carry a credential.
func checkEndpoint(e string) error {
	if e == "" {
		return nil
	}
	if strings.ContainsAny(e, "@ \t") || strings.Contains(e, "://") {
		return fmt.Errorf("an endpoint is host:port or serial:/dev/…, with no scheme or credentials")
	}
	if strings.HasPrefix(e, "serial:") {
		if !serialPattern.MatchString(e) {
			return fmt.Errorf("a serial endpoint is serial:/dev/… or serial:COMn")
		}
		return nil
	}
	host, port, err := net.SplitHostPort(e)
	n, perr := strconv.Atoi(port)
	if err != nil || host == "" || strings.Contains(host, "/") || perr != nil || n < 1 || n > 65535 {
		return fmt.Errorf("endpoint %q must be host:port", e)
	}
	return nil
}

// acquisitionsUsing names the acquisitions still in use (not retired) that match.
func acquisitionsUsing(d *wire.NetworkDocument, uses func(wire.Acquisition) bool) string {
	var names []string
	for _, a := range d.Acquisitions {
		if a.State != acqRetired && uses(a) {
			names = append(names, a.DisplayName)
		}
	}
	return strings.Join(names, ", ")
}

// usesInstrumentAt and usesLink answer acquisitionsUsing for the things that may be retired or removed.
func usesInstrumentAt(d *wire.NetworkDocument, within map[string]bool) func(wire.Acquisition) bool {
	return func(a wire.Acquisition) bool {
		for _, id := range a.InstrumentIDs {
			if in := findInstrument(d, id); in != nil && within[in.SiteID] {
				return true
			}
		}
		return false
	}
}

func usesLink(ids map[string]bool) func(wire.Acquisition) bool {
	return func(a wire.Acquisition) bool {
		for _, id := range a.LinkIDs {
			if ids[id] {
				return true
			}
		}
		return false
	}
}

// dropLinks takes removed links off retired acquisitions (active ones are refused before a link goes) and off the
// gateways that probed them.
func dropLinks(d *wire.NetworkDocument, ids map[string]bool) {
	drop := func(list []string) []string {
		var kept []string
		for _, id := range list {
			if !ids[id] {
				kept = append(kept, id)
			}
		}
		return kept
	}
	for i := range d.Acquisitions {
		d.Acquisitions[i].LinkIDs = drop(d.Acquisitions[i].LinkIDs)
	}
	for i := range d.Gateways {
		d.Gateways[i].LinkIDs = drop(d.Gateways[i].LinkIDs)
	}
}

func checkAssetOS(a wire.Asset) error {
	if a.OS == "" {
		return nil
	}
	if a.Kind != assetEdgeComputer {
		return fmt.Errorf("asset %s: only an %s has an operating system", a.ID, assetEdgeComputer)
	}
	if !contains(AssetOSes, a.OS) {
		return fmt.Errorf("asset %s: os is one of %s", a.ID, strings.Join(AssetOSes, ", "))
	}
	return nil
}

func cleanAcquisition(a wire.Acquisition) wire.Acquisition {
	trim := func(s *string) { *s = strings.TrimSpace(*s) }
	for _, f := range []*string{&a.ID, &a.DisplayName, &a.HostAssetID, &a.Method, &a.StationCode, &a.Protocol, &a.Endpoint,
		&a.Output, &a.OutputDetail, &a.Software, &a.State, &a.Notes} {
		trim(f)
	}
	a.StationCode = strings.ToUpper(a.StationCode)
	a.InstrumentIDs = cleanIDs(a.InstrumentIDs)
	a.LinkIDs = cleanIDs(a.LinkIDs)
	if len(a.LinkIDs) == 0 {
		a.LinkIDs = nil
	}
	return a
}

func cleanIDs(ids []string) []string {
	out := []string{}
	for _, id := range ids {
		if id = strings.TrimSpace(id); id != "" {
			out = append(out, id)
		}
	}
	return out
}

func stationByCode(d *wire.NetworkDocument, code string) *wire.Site {
	for i := range d.Sites {
		if s := &d.Sites[i]; s.Kind == wire.SiteStation && s.Code == code && !s.Retired() {
			return s
		}
	}
	return nil
}

func findInstrument(d *wire.NetworkDocument, id string) *wire.Instrument {
	for i := range d.Instruments {
		if d.Instruments[i].ID == id {
			return &d.Instruments[i]
		}
	}
	return nil
}

func acquisitionIndex(d *wire.NetworkDocument, id string) int {
	for i := range d.Acquisitions {
		if d.Acquisitions[i].ID == id {
			return i
		}
	}
	return -1
}

// acquisitionVisible applies the visibility rule: the host's place and every instrument's place must be visible.
func acquisitionVisible(d *wire.NetworkDocument, a wire.Acquisition, siteVisible, assetHidden map[string]bool) bool {
	host := findAsset(d, a.HostAssetID)
	if host == nil || assetHidden[host.ID] || (host.SiteID != "" && !siteVisible[host.SiteID]) {
		return false
	}
	for _, id := range a.InstrumentIDs {
		in := findInstrument(d, id)
		if in == nil || !siteVisible[in.SiteID] {
			return false
		}
	}
	return true
}
