package registry

import (
	"fmt"
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// RetireSite marks a place as no longer in use. It stays in the document with its instruments, log, files
// and readings. Its rooms are retired with it, and its links are removed, since nothing travels over them any more.
// It is refused while equipment is still installed or in repair there: move or decommission it first, so the
// asset register says where everything is.
func (s *Store) RetireSite(actor, id, reason string) (wire.Site, error) {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return wire.Site{}, bad("say why the place is retired")
	}
	var out wire.Site
	_, err := s.mutate(actor, "site", id, "retired", reason, func(d *wire.NetworkDocument) (string, error) {
		site := findSite(d, id)
		if site == nil {
			return "", ErrNotFound
		}
		if site.Retired() {
			return "", bad("%s is already retired", site.DisplayName)
		}
		within := map[string]bool{id: true}
		for _, r := range d.Sites {
			if r.ParentID == id {
				within[r.ID] = true
			}
		}
		var busy []string
		for _, a := range d.Assets {
			if within[a.SiteID] && (a.Lifecycle == "installed" || a.Lifecycle == "in_repair") {
				busy = append(busy, a.AssetTag)
			}
		}
		if len(busy) > 0 {
			return "", bad("%s still has equipment installed or in repair (%s); move or decommission it first", site.DisplayName, strings.Join(busy, ", "))
		}
		gone := map[string]bool{}
		for _, l := range d.Links {
			if l.FromSiteID == id || l.ToSiteID == id {
				gone[l.ID] = true
			}
		}
		used := acquisitionsUsing(d, func(q wire.Acquisition) bool {
			return usesInstrumentAt(d, within)(q) || usesLink(gone)(q) || (site.Kind == wire.SiteStation && q.StationCode == site.Code)
		})
		if used != "" {
			return "", bad("%s is still used by acquisitions (%s); retire or change them first", site.DisplayName, used)
		}
		now := s.now().UTC()
		rooms := 0
		for i := range d.Sites {
			if within[d.Sites[i].ID] && !d.Sites[i].Retired() {
				d.Sites[i].RetiredAt = &now
				d.Sites[i].RetiredReason = reason
				if d.Sites[i].ID != id {
					rooms++
				}
			}
		}
		kept := d.Links[:0]
		removed := 0
		for _, l := range d.Links {
			if l.FromSiteID == id || l.ToSiteID == id {
				removed++
				continue
			}
			kept = append(kept, l)
		}
		d.Links = kept
		dropLinks(d, gone)
		out = *findSite(d, id)
		summary := fmt.Sprintf("%s retired", siteName(d, id))
		var also []string
		if rooms > 0 {
			also = append(also, fmt.Sprintf("%d room(s) retired with it", rooms))
		}
		if removed > 0 {
			also = append(also, fmt.Sprintf("%d link(s) removed", removed))
		}
		if len(also) > 0 {
			summary += "; " + strings.Join(also, ", ")
		}
		return summary, nil
	})
	return out, err
}

// RestoreSite puts a retired place back in use, with its rooms retired at the same time. Its links are not
// restored: add them again, since the radios may have changed.
func (s *Store) RestoreSite(actor, id string) (wire.Site, error) {
	var out wire.Site
	_, err := s.mutate(actor, "site", id, "restored", "", func(d *wire.NetworkDocument) (string, error) {
		site := findSite(d, id)
		if site == nil {
			return "", ErrNotFound
		}
		if !site.Retired() {
			return "", bad("%s is not retired", site.DisplayName)
		}
		if site.ParentID != "" {
			if p := findSite(d, site.ParentID); p != nil && p.Retired() {
				return "", bad("restore %s first; a room follows its building", p.DisplayName)
			}
		}
		when := *site.RetiredAt
		for i := range d.Sites {
			ds := &d.Sites[i]
			if ds.ID == id || (ds.ParentID == id && ds.RetiredAt != nil && ds.RetiredAt.Equal(when)) {
				ds.RetiredAt, ds.RetiredReason = nil, ""
			}
		}
		out = *findSite(d, id)
		return fmt.Sprintf("%s back in use", siteName(d, id)), nil
	})
	return out, err
}

// DeleteSite removes a place registered by mistake: one with nothing recorded against it. Anything with a history
// is retired instead, so the record stays.
func (s *Store) DeleteSite(actor, id, reason string) error {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return bad("say why the place is deleted")
	}
	_, err := s.mutate(actor, "site", id, "deleted", reason, func(d *wire.NetworkDocument) (string, error) {
		i := -1
		for j := range d.Sites {
			if d.Sites[j].ID == id {
				i = j
				break
			}
		}
		if i < 0 {
			return "", ErrNotFound
		}
		site := d.Sites[i]
		name := siteName(d, id)
		refuse := func(what string) (string, error) {
			return "", bad("%s has %s; retire it instead", name, what)
		}
		for _, r := range d.Sites {
			if r.ParentID == id {
				return refuse("rooms")
			}
		}
		for _, in := range d.Instruments {
			if in.SiteID == id {
				return refuse("instruments")
			}
		}
		for _, a := range d.Assets {
			if a.SiteID == id {
				return refuse("equipment")
			}
		}
		for _, l := range d.Links {
			if l.FromSiteID == id || l.ToSiteID == id {
				return refuse("links")
			}
		}
		for _, e := range d.Events {
			if e.ObjectType == "site" && e.ObjectID == id && e.Kind != "created" && e.Kind != "updated" {
				return refuse("a history (" + e.Summary + ")")
			}
		}
		for _, at := range d.Attachments {
			if at.ObjectType == "site" && at.ObjectID == id {
				return refuse("files")
			}
		}
		for _, ds := range d.Datasets {
			if ds.SiteID == id {
				return refuse("surveys")
			}
		}
		for _, m := range d.ManualObservations {
			if m.SiteID == id || m.ObservedFromSiteID == id {
				return refuse("readings")
			}
		}
		d.Sites = append(d.Sites[:i], d.Sites[i+1:]...)
		return fmt.Sprintf("%s %s deleted", capitalise(site.Kind), name), nil
	})
	return err
}
