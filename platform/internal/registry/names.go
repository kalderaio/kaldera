package registry

import (
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// NoVolcano stands for the volcano in the name of a station that monitors none.
const NoVolcano = "-"

func build(typ string, ids ...string) string {
	n, err := resname.Build(typ, ids...)
	if err != nil {
		return ""
	}
	return n
}

// StationName is the full name of the station with code in d; a station not in d is named under NoVolcano. Checks
// on it need only the code, so callers that do not know the volcano may use NoVolcano too.
func StationName(d *wire.NetworkDocument, code string) string {
	for _, s := range d.Sites {
		if s.Kind == wire.SiteStation && s.Code == code {
			return build("station", stationVolcano(d, s), code)
		}
	}
	return build("station", NoVolcano, code)
}

// stationVolcano is the volcano a station is named under: the first one it monitors that exists.
func stationVolcano(d *wire.NetworkDocument, s wire.Site) string {
	if vs := volcanoesOf(d, s); len(vs) > 0 {
		return vs[0]
	}
	return NoVolcano
}

func volcanoesOf(d *wire.NetworkDocument, s wire.Site) []string {
	var out []string
	for _, id := range s.Monitors {
		for _, v := range d.Volcanoes {
			if v.ID == id {
				out = append(out, id)
				break
			}
		}
	}
	return out
}

// streamID is a stream's object id: its FDSN source identifier without the "FDSN:" prefix, as in
// XX_ST01_00_H_H_Z. Only channels with a three-letter FDSN code have one.
func streamID(network, station, location, channel string) string {
	if len(channel) != 3 || network == "" || station == "" {
		return ""
	}
	return strings.Join([]string{network, station, location, channel[:1], channel[1:2], channel[2:]}, "_")
}

// objectName returns the full name of an object of the change log and attachments, by its registry type.
func objectName(d *wire.NetworkDocument, typ, id string) string {
	switch typ {
	case "site", "asset", "instrument", "acquisition", "link", "dataset", "volcano", "network", "attachment":
		return build(typ, id)
	}
	return ""
}

// authzObject is the object a write about a registry object is checked on, as a full name. Objects the model has
// no type for (networks, units) are checked on the platform.
func authzObject(d *wire.NetworkDocument, typ, id string) string {
	switch typ {
	case "site", "asset", "instrument", "acquisition", "link", "dataset", "volcano":
		if n := build(typ, id); n != "" {
			return n
		}
	}
	return resname.Platform
}

// withNames returns d with every object's full name filled in. d is modified.
func withNames(d *wire.NetworkDocument) *wire.NetworkDocument {
	for i := range d.Volcanoes {
		d.Volcanoes[i].Name = build("volcano", d.Volcanoes[i].ID)
	}
	for i := range d.Networks {
		d.Networks[i].Name = build("network", d.Networks[i].ID)
	}
	stationOf := map[string]wire.Site{}
	for i := range d.Sites {
		s := &d.Sites[i]
		s.Name = build("site", s.ID)
		if s.Kind == wire.SiteStation && s.Code != "" {
			s.StationName = build("station", stationVolcano(d, *s), s.Code)
			stationOf[s.ID] = *s
		}
	}
	instSite := map[string]string{}
	for i := range d.Instruments {
		d.Instruments[i].Name = build("instrument", d.Instruments[i].ID)
		instSite[d.Instruments[i].ID] = d.Instruments[i].SiteID
	}
	for i := range d.SensorChannels {
		c := &d.SensorChannels[i]
		if st, ok := stationOf[instSite[c.InstrumentID]]; ok {
			if sid := streamID(st.NetworkCode, st.Code, c.Location, c.Code); sid != "" {
				c.Name = build("stream", stationVolcano(d, st), st.Code, sid)
			}
		}
	}
	for i := range d.Links {
		d.Links[i].Name = build("link", d.Links[i].ID)
	}
	for i := range d.Assets {
		d.Assets[i].Name = build("asset", d.Assets[i].ID)
	}
	for i := range d.Acquisitions {
		d.Acquisitions[i].Name = build("acquisition", d.Acquisitions[i].ID)
	}
	for i := range d.Datasets {
		d.Datasets[i].Name = build("dataset", d.Datasets[i].ID)
	}
	for i := range d.Attachments {
		d.Attachments[i].Name = build("attachment", d.Attachments[i].ID)
	}
	for i := range d.Events {
		d.Events[i].ObjectName = objectName(d, d.Events[i].ObjectType, d.Events[i].ObjectID)
	}
	return d
}

// Structure returns the containment relationships the registry owns for d: volcanoes in the platform, stations in
// the volcanoes they monitor, each place in its volcanoes or station, and equipment, acquisitions and datasets in
// their places, links in the sites at their ends; and each station's agent as its device. Streams are placed in their stations by fdsnws, from the
// inventory.
func Structure(d *wire.NetworkDocument) []authz.Tuple {
	var out []authz.Tuple
	seen := map[authz.Tuple]bool{}
	add := func(user, relation, object string) {
		t := authz.Tuple{User: user, Relation: relation, Object: object}
		if !seen[t] && validObject(user) && validObject(object) {
			seen[t] = true
			out = append(out, t)
		}
	}
	for _, v := range d.Volcanoes {
		add(authz.Platform, "parent", "volcano:"+v.ID)
	}
	byID := map[string]wire.Site{}
	for _, s := range d.Sites {
		byID[s.ID] = s
	}
	// parents returns the objects a site is contained in; a room is in its parent's.
	var parents func(s wire.Site, depth int) []string
	parents = func(s wire.Site, depth int) []string {
		switch {
		case s.Kind == wire.SiteStation && s.Code != "":
			return []string{"station:" + s.Code}
		case s.Kind == wire.SiteRoom && s.ParentID != "" && depth < 10:
			if p, ok := byID[s.ParentID]; ok {
				return parents(p, depth+1)
			}
		}
		var ps []string
		for _, v := range volcanoesOf(d, s) {
			ps = append(ps, "volcano:"+v)
		}
		if len(ps) == 0 {
			ps = []string{authz.Platform}
		}
		return ps
	}
	for _, s := range d.Sites {
		if s.Kind == wire.SiteStation && s.Code != "" {
			vs := volcanoesOf(d, s)
			for _, v := range vs {
				add("volcano:"+v, "parent", "station:"+s.Code)
			}
			if len(vs) == 0 {
				add(authz.Platform, "parent", "station:"+s.Code)
			}
			add("device:"+s.Code, "device", "station:"+s.Code)
		}
		for _, p := range parents(s, 0) {
			add(p, "parent", "site:"+s.ID)
		}
	}
	for _, in := range d.Instruments {
		add(siteOr(byID, in.SiteID), "parent", "instrument:"+in.ID)
	}
	assetSite := map[string]string{}
	for _, a := range d.Assets {
		assetSite[a.ID] = a.SiteID
		add(siteOr(byID, a.SiteID), "parent", "asset:"+a.ID)
	}
	for _, a := range d.Acquisitions {
		n := 0
		if st := stationByCode(d, a.StationCode); st != nil && a.StationCode != "" {
			add("station:"+a.StationCode, "parent", "acquisition:"+a.ID)
			n++
		}
		if _, ok := byID[assetSite[a.HostAssetID]]; ok {
			add("site:"+assetSite[a.HostAssetID], "parent", "acquisition:"+a.ID)
			n++
		}
		if n == 0 {
			add(authz.Platform, "parent", "acquisition:"+a.ID)
		}
	}
	for _, l := range d.Links {
		ends := 0
		for _, id := range []string{l.FromSiteID, l.ToSiteID} {
			if _, ok := byID[id]; ok && id != "" {
				add("site:"+id, "parent", "link:"+l.ID)
				ends++
			}
		}
		if ends == 0 {
			add(authz.Platform, "parent", "link:"+l.ID)
		}
	}
	for _, ds := range d.Datasets {
		add(siteOr(byID, ds.SiteID), "parent", "dataset:"+ds.ID)
	}
	return out
}

func siteOr(byID map[string]wire.Site, id string) string {
	if _, ok := byID[id]; ok && id != "" {
		return "site:" + id
	}
	return authz.Platform
}

func validObject(o string) bool {
	typ, id := authz.SplitObject(o)
	return typ != "" && id != "" && !strings.ContainsAny(id, "/:#*? \t\r\n")
}

// diffTuples returns what is in next and not in prev, and what is in prev and not in next.
func diffTuples(prev, next []authz.Tuple) (writes, deletes []authz.Tuple) {
	in := func(ts []authz.Tuple) map[authz.Tuple]bool {
		m := make(map[authz.Tuple]bool, len(ts))
		for _, t := range ts {
			m[t] = true
		}
		return m
	}
	p, n := in(prev), in(next)
	for _, t := range next {
		if !p[t] {
			writes = append(writes, t)
		}
	}
	for _, t := range prev {
		if !n[t] {
			deletes = append(deletes, t)
		}
	}
	return writes, deletes
}
