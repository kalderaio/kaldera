package registry

import (
	"fmt"
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// LinkInput is a new communications link between two places.
type LinkInput struct {
	Kind       string
	FromSiteID string
	ToSiteID   string
	Probe      *wire.LinkProbe
}

// LinkPatch changes a link. A nil field is left as it is; ClearProbe removes the probe.
type LinkPatch struct {
	Kind       *string
	FromSiteID *string
	ToSiteID   *string
	Probe      *wire.LinkProbe
	ClearProbe bool
}

// CreateLink adds a link. Its id is made from its ends ("link-st01-pos-alpha"), numbered when that is taken.
func (s *Store) CreateLink(actor string, in LinkInput) (wire.Link, error) {
	cur, err := s.current()
	if err != nil {
		return wire.Link{}, err
	}
	base := "link-" + strings.TrimPrefix(in.FromSiteID, "site-") + "-" + strings.TrimPrefix(in.ToSiteID, "site-")
	id := base
	for n := 2; linkIndex(cur, id) >= 0; n++ {
		id = fmt.Sprintf("%s-%d", base, n)
	}
	l := wire.Link{ID: id, Kind: in.Kind, FromSiteID: in.FromSiteID, ToSiteID: in.ToSiteID, Probe: cleanProbe(in.Probe)}
	_, err = s.mutate(actor, "link", id, "created", "", func(d *wire.NetworkDocument) (string, error) {
		if linkIndex(d, id) >= 0 {
			return "", bad("link %s was just added by someone else; try again", id)
		}
		if err := checkLinkEnds(d, l, ""); err != nil {
			return "", err
		}
		d.Links = append(d.Links, l)
		return fmt.Sprintf("%s link added: %s → %s", capitalise(l.Kind), siteName(d, l.FromSiteID), siteName(d, l.ToSiteID)), nil
	})
	if err != nil {
		return wire.Link{}, err
	}
	return l, nil
}

func (s *Store) UpdateLink(actor, id string, p LinkPatch) (wire.Link, error) {
	var out wire.Link
	_, err := s.mutate(actor, "link", id, "updated", "", func(d *wire.NetworkDocument) (string, error) {
		i := linkIndex(d, id)
		if i < 0 {
			return "", ErrNotFound
		}
		l := d.Links[i]
		var changed []string
		if p.Kind != nil && *p.Kind != l.Kind {
			l.Kind = *p.Kind
			changed = append(changed, "kind")
		}
		if p.FromSiteID != nil && *p.FromSiteID != l.FromSiteID {
			l.FromSiteID = *p.FromSiteID
			changed = append(changed, "from")
		}
		if p.ToSiteID != nil && *p.ToSiteID != l.ToSiteID {
			l.ToSiteID = *p.ToSiteID
			changed = append(changed, "to")
		}
		if p.ClearProbe {
			if l.Probe != nil {
				changed = append(changed, "probe removed")
			}
			l.Probe = nil
		} else if p.Probe != nil {
			l.Probe = cleanProbe(p.Probe)
			changed = append(changed, "probe")
		}
		if err := checkLinkEnds(d, l, id); err != nil {
			return "", err
		}
		d.Links[i] = l
		out = l
		if len(changed) == 0 {
			return "No fields changed", nil
		}
		return fmt.Sprintf("Link %s → %s updated: %s", siteName(d, l.FromSiteID), siteName(d, l.ToSiteID), strings.Join(changed, ", ")), nil
	})
	return out, err
}

// RemoveLink deletes a link: a link is configuration, not a fact, so it is removed rather than retired. The change
// log keeps what it joined and why it went.
func (s *Store) RemoveLink(actor, id, reason string) error {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return bad("say why the link is removed")
	}
	_, err := s.mutate(actor, "link", id, "removed", reason, func(d *wire.NetworkDocument) (string, error) {
		i := linkIndex(d, id)
		if i < 0 {
			return "", ErrNotFound
		}
		l := d.Links[i]
		if names := acquisitionsUsing(d, usesLink(map[string]bool{id: true})); names != "" {
			return "", bad("acquisitions still in use run over this link (%s); change or retire them first", names)
		}
		d.Links = append(d.Links[:i], d.Links[i+1:]...)
		dropLinks(d, map[string]bool{id: true})
		return fmt.Sprintf("%s link removed: %s → %s", capitalise(l.Kind), siteName(d, l.FromSiteID), siteName(d, l.ToSiteID)), nil
	})
	return err
}

func checkLinkEnds(d *wire.NetworkDocument, l wire.Link, self string) error {
	if !contains(wire.LinkKinds, l.Kind) {
		return bad("a link's kind is one of %s", strings.Join(wire.LinkKinds, ", "))
	}
	if l.FromSiteID == "" || l.ToSiteID == "" || l.FromSiteID == l.ToSiteID {
		return bad("a link joins two different places")
	}
	for _, end := range []string{l.FromSiteID, l.ToSiteID} {
		s := findSite(d, end)
		if s == nil {
			return bad("place %s does not exist", end)
		}
		if s.Kind == wire.SiteRoom {
			return bad("links join places, not rooms")
		}
		if s.Retired() {
			return bad("%s is retired", s.DisplayName)
		}
	}
	for _, o := range d.Links {
		if o.ID == self || o.Kind != l.Kind {
			continue
		}
		if (o.FromSiteID == l.FromSiteID && o.ToSiteID == l.ToSiteID) || (o.FromSiteID == l.ToSiteID && o.ToSiteID == l.FromSiteID) {
			return bad("a %s link between these places already exists (%s)", l.Kind, o.ID)
		}
	}
	return nil
}

func cleanProbe(p *wire.LinkProbe) *wire.LinkProbe {
	if p == nil {
		return nil
	}
	c := wire.LinkProbe{Target: strings.TrimSpace(p.Target), SNMP: strings.TrimSpace(p.SNMP), OIDs: p.OIDs}
	if c.SNMP == "" {
		c.OIDs = nil
	}
	if c.Target == "" && c.SNMP == "" {
		return nil
	}
	return &c
}

func linkIndex(d *wire.NetworkDocument, id string) int {
	for i := range d.Links {
		if d.Links[i].ID == id {
			return i
		}
	}
	return -1
}

func siteName(d *wire.NetworkDocument, id string) string {
	if s := findSite(d, id); s != nil {
		if s.Kind == wire.SiteStation {
			return s.Code
		}
		return s.DisplayName
	}
	return id
}
