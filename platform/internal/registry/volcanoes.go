package registry

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

var (
	volcanoIDPattern   = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`) // as the events service's settings scopes
	networkCodePattern = regexp.MustCompile(`^[A-Z0-9]{1,2}$`)
	gvpPattern         = regexp.MustCompile(`^[0-9]{6}$`)
)

// VolcanoInput creates a volcano. Without an ID, its name gives one.
type VolcanoInput struct {
	ID             string
	Name           string
	Lon, Lat       float64
	ElevationM     float64
	GVPNumber      string
	Country        string
	Type           string
	Classification wire.Classification
}

// VolcanoPatch changes a volcano's description and position. Nil means leave as is.
type VolcanoPatch struct {
	Name       *string
	Lon, Lat   *float64
	ElevationM *float64
	GVPNumber  *string
	Country    *string
	Type       *string
}

type NetworkInput struct {
	Code           string
	Name           string
	VolcanoIDs     []string
	Classification wire.Classification
}

type NetworkPatch struct {
	Name       *string
	VolcanoIDs *[]string
}

func checkGVP(n string) error {
	if n != "" && !gvpPattern.MatchString(n) {
		return bad("a Smithsonian volcano number has six digits")
	}
	return nil
}

// CreateVolcano adds a volcano. When the registry has a single unit, that observatory watches it.
func (s *Store) CreateVolcano(actor string, in VolcanoInput) (wire.Volcano, error) {
	v := wire.Volcano{
		ID: in.ID, DisplayName: strings.TrimSpace(in.Name), GVPNumber: strings.TrimSpace(in.GVPNumber),
		Country: strings.TrimSpace(in.Country), Type: strings.TrimSpace(in.Type), Classification: in.Classification,
		Placement: wire.Placement{Kind: wire.PlaceGeo, Lon: in.Lon, Lat: in.Lat, ElevationM: in.ElevationM},
	}
	if v.DisplayName == "" {
		return wire.Volcano{}, bad("a volcano needs a name")
	}
	if v.ID == "" {
		v.ID = slug(v.DisplayName)
	}
	if !volcanoIDPattern.MatchString(v.ID) {
		return wire.Volcano{}, bad("a volcano id has 1 to 63 lower-case letters, digits and hyphens")
	}
	if err := checkGVP(v.GVPNumber); err != nil {
		return wire.Volcano{}, err
	}
	_, err := s.mutate(actor, "volcano", v.ID, "created", "", func(d *wire.NetworkDocument) (string, error) {
		if findVolcano(d, v.ID) != nil {
			return "", bad("a volcano with id %s already exists", v.ID)
		}
		d.Volcanoes = append(d.Volcanoes, v)
		if len(d.Units) == 1 {
			d.Units[0].VolcanoIDs = append(d.Units[0].VolcanoIDs, v.ID)
		}
		return fmt.Sprintf("Volcano %s created", v.DisplayName), nil
	})
	return v, err
}

func (s *Store) UpdateVolcano(actor, id string, p VolcanoPatch) (wire.Volcano, error) {
	var out wire.Volcano
	_, err := s.mutate(actor, "volcano", id, "updated", "", func(d *wire.NetworkDocument) (string, error) {
		v := findVolcano(d, id)
		if v == nil {
			return "", ErrNotFound
		}
		var changed []string
		text := func(what string, dst *string, src *string) {
			if src != nil && strings.TrimSpace(*src) != *dst {
				*dst = strings.TrimSpace(*src)
				changed = append(changed, what)
			}
		}
		text("name", &v.DisplayName, p.Name)
		text("Smithsonian number", &v.GVPNumber, p.GVPNumber)
		text("country", &v.Country, p.Country)
		text("type", &v.Type, p.Type)
		if v.DisplayName == "" {
			return "", bad("a volcano needs a name")
		}
		if err := checkGVP(v.GVPNumber); err != nil {
			return "", err
		}
		before := v.Placement
		if p.Lon != nil {
			v.Placement.Lon = *p.Lon
		}
		if p.Lat != nil {
			v.Placement.Lat = *p.Lat
		}
		if p.ElevationM != nil {
			v.Placement.ElevationM = *p.ElevationM
		}
		if v.Placement != before {
			changed = append(changed, "position")
		}
		out = *v
		if len(changed) == 0 {
			return "No fields changed", nil
		}
		return "Updated " + strings.Join(changed, ", "), nil
	})
	return out, err
}

// CreateNetwork adds an FDSN network of the registry's organization.
func (s *Store) CreateNetwork(actor string, in NetworkInput) (wire.Network, error) {
	n := wire.Network{Code: strings.ToUpper(strings.TrimSpace(in.Code)), DisplayName: strings.TrimSpace(in.Name),
		VolcanoIDs: append([]string{}, in.VolcanoIDs...), Classification: in.Classification}
	if !networkCodePattern.MatchString(n.Code) {
		return wire.Network{}, bad("an FDSN network code has 1 or 2 letters and digits")
	}
	if n.DisplayName == "" {
		n.DisplayName = n.Code
	}
	n.ID = "net-" + strings.ToLower(n.Code)
	_, err := s.mutate(actor, "network", n.ID, "created", "", func(d *wire.NetworkDocument) (string, error) {
		if slices.ContainsFunc(d.Networks, func(x wire.Network) bool { return x.Code == n.Code }) {
			return "", bad("network %s already exists", n.Code)
		}
		n.OrganizationID = d.Organization.ID
		d.Networks = append(d.Networks, n)
		return fmt.Sprintf("Network %s created", n.Code), nil
	})
	return n, err
}

func (s *Store) UpdateNetwork(actor, id string, p NetworkPatch) (wire.Network, error) {
	var out wire.Network
	_, err := s.mutate(actor, "network", id, "updated", "", func(d *wire.NetworkDocument) (string, error) {
		i := slices.IndexFunc(d.Networks, func(x wire.Network) bool { return x.ID == id })
		if i < 0 {
			return "", ErrNotFound
		}
		n := &d.Networks[i]
		var changed []string
		if p.Name != nil {
			if n.DisplayName = strings.TrimSpace(*p.Name); n.DisplayName == "" {
				return "", bad("a network needs a name")
			}
			changed = append(changed, "name")
		}
		if p.VolcanoIDs != nil {
			n.VolcanoIDs = append([]string{}, (*p.VolcanoIDs)...)
			changed = append(changed, "volcanoes")
		}
		out = *n
		if len(changed) == 0 {
			return "No fields changed", nil
		}
		return "Updated " + strings.Join(changed, ", "), nil
	})
	return out, err
}

func findVolcano(d *wire.NetworkDocument, id string) *wire.Volcano {
	for i := range d.Volcanoes {
		if d.Volcanoes[i].ID == id {
			return &d.Volcanoes[i]
		}
	}
	return nil
}
