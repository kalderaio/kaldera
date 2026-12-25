package events

// The FDSN event web service (fdsnws-event 1.2): the catalogue as QuakeML or text, for SeisComP, ObsPy and other
// catalogues. Reading needs what GET /v1/events needs: the catalogue's viewer role.

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"path"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

const fdsnEventVersion = "1.2.0"

func (a *API) mountFDSNEvent(mux *http.ServeMux) {
	mux.HandleFunc("GET /fdsnws/event/1/query", a.fdsnEventQuery)
	mux.HandleFunc("GET /fdsnws/event/1/version", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprintln(w, fdsnEventVersion)
	})
	mux.HandleFunc("GET /fdsnws/event/1/application.wadl", a.fdsnEventWADL)
	mux.HandleFunc("GET /fdsnws/event/1/catalogs", a.fdsnCatalogs)
	mux.HandleFunc("GET /fdsnws/event/1/contributors", a.fdsnContributors)
}

// FDSNEventQuery is a parsed fdsnws-event query.
type FDSNEventQuery struct {
	Start, End                     time.Time
	MinLat, MaxLat, MinLon, MaxLon *float64
	Lat, Lon                       *float64
	MinRadius, MaxRadius           float64 // degrees
	MinDepth, MaxDepth             *float64
	MinMag, MaxMag                 *float64
	MagType                        string
	EventTypes                     []string
	AllOrigins, AllMagnitudes      bool
	Arrivals                       bool
	EventID                        string
	Limit, Offset                  int
	OrderBy                        string
	Catalog                        string
	Contributor                    string
	UpdatedAfter                   *time.Time
	Format                         string
	NoData                         int
}

// fdsnAliases maps short parameter names to their long ones.
var fdsnAliases = map[string]string{"start": "starttime", "end": "endtime", "minlat": "minlatitude", "maxlat": "maxlatitude",
	"minlon": "minlongitude", "maxlon": "maxlongitude", "lat": "latitude", "lon": "longitude", "minmag": "minmagnitude",
	"maxmag": "maxmagnitude"}

var fdsnKnown = map[string]bool{"starttime": true, "endtime": true, "minlatitude": true, "maxlatitude": true,
	"minlongitude": true, "maxlongitude": true, "latitude": true, "longitude": true, "minradius": true, "maxradius": true,
	"mindepth": true, "maxdepth": true, "minmagnitude": true, "maxmagnitude": true, "magnitudetype": true, "eventtype": true,
	"includeallorigins": true, "includeallmagnitudes": true, "includearrivals": true, "eventid": true, "limit": true,
	"offset": true, "orderby": true, "catalog": true, "contributor": true, "updatedafter": true, "format": true, "nodata": true}

func fdsnTime(s string) (time.Time, error) {
	for _, l := range []string{"2006-01-02T15:04:05.999999999Z07:00", "2006-01-02T15:04:05.999999999", "2006-01-02"} {
		if t, err := time.Parse(l, s); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("bad time %q", s)
}

// ParseFDSNEventQuery reads a query's parameters; now dates the default window, the last 30 days.
func ParseFDSNEventQuery(vals url.Values, now time.Time) (FDSNEventQuery, error) {
	q := FDSNEventQuery{MaxRadius: 180, OrderBy: "time", Format: "xml", NoData: http.StatusNoContent, Limit: maxCompare,
		AllOrigins: false, AllMagnitudes: false}
	p := map[string]string{}
	for k, v := range vals {
		lk := strings.ToLower(k)
		if long, ok := fdsnAliases[lk]; ok {
			lk = long
		}
		if !fdsnKnown[lk] {
			return q, fmt.Errorf("unsupported parameter %q", k)
		}
		if _, dup := p[lk]; dup || len(v) != 1 {
			return q, fmt.Errorf("parameter %q given more than once", lk)
		}
		p[lk] = v[0]
	}
	fl := func(name string, lo, hi float64) (*float64, error) {
		s, ok := p[name]
		if !ok {
			return nil, nil
		}
		f, err := strconv.ParseFloat(s, 64)
		if err != nil || math.IsNaN(f) || f < lo || f > hi {
			return nil, fmt.Errorf("%s must be a number from %g to %g", name, lo, hi)
		}
		return &f, nil
	}
	bl := func(name string) (bool, error) {
		switch strings.ToLower(p[name]) {
		case "", "false":
			return false, nil
		case "true":
			return true, nil
		}
		return false, fmt.Errorf("%s must be true or false", name)
	}
	var err error
	set := func(dst **float64, name string, lo, hi float64) {
		if err == nil {
			*dst, err = fl(name, lo, hi)
		}
	}
	set(&q.MinLat, "minlatitude", -90, 90)
	set(&q.MaxLat, "maxlatitude", -90, 90)
	set(&q.MinLon, "minlongitude", -180, 180)
	set(&q.MaxLon, "maxlongitude", -180, 180)
	set(&q.Lat, "latitude", -90, 90)
	set(&q.Lon, "longitude", -180, 180)
	set(&q.MinDepth, "mindepth", -10, 1000)
	set(&q.MaxDepth, "maxdepth", -10, 1000)
	set(&q.MinMag, "minmagnitude", -10, 15)
	set(&q.MaxMag, "maxmagnitude", -10, 15)
	var minR, maxR *float64
	set(&minR, "minradius", 0, 180)
	set(&maxR, "maxradius", 0, 180)
	if err != nil {
		return q, err
	}
	if minR != nil {
		q.MinRadius = *minR
	}
	if maxR != nil {
		q.MaxRadius = *maxR
	}
	if (minR != nil || maxR != nil) && (q.Lat == nil || q.Lon == nil) {
		return q, fmt.Errorf("minradius and maxradius need latitude and longitude")
	}
	if q.Lat == nil && q.Lon != nil || q.Lat != nil && q.Lon == nil {
		return q, fmt.Errorf("latitude and longitude go together")
	}
	if q.Lat == nil {
		q.Lat, q.Lon = nil, nil
	}
	for _, name := range []string{"includeallorigins", "includeallmagnitudes", "includearrivals"} {
		b, err := bl(name)
		if err != nil {
			return q, err
		}
		switch name {
		case "includeallorigins":
			q.AllOrigins = b
		case "includeallmagnitudes":
			q.AllMagnitudes = b
		default:
			q.Arrivals = b
		}
	}
	q.End = now.UTC()
	if s, ok := p["endtime"]; ok {
		if q.End, err = fdsnTime(s); err != nil {
			return q, err
		}
	}
	q.Start = q.End.AddDate(0, 0, -30)
	if s, ok := p["starttime"]; ok {
		if q.Start, err = fdsnTime(s); err != nil {
			return q, err
		}
	}
	if !q.Start.Before(q.End) {
		return q, fmt.Errorf("starttime must be before endtime")
	}
	if s, ok := p["updatedafter"]; ok {
		t, err := fdsnTime(s)
		if err != nil {
			return q, err
		}
		q.UpdatedAfter = &t
	}
	if s, ok := p["limit"]; ok {
		if q.Limit, err = strconv.Atoi(s); err != nil || q.Limit < 1 || q.Limit > maxCompare {
			return q, fmt.Errorf("limit must be 1 to %d", maxCompare)
		}
	}
	if s, ok := p["offset"]; ok {
		if q.Offset, err = strconv.Atoi(s); err != nil || q.Offset < 1 {
			return q, fmt.Errorf("offset must be at least 1")
		}
		q.Offset--
	}
	if s, ok := p["orderby"]; ok {
		if !slices.Contains([]string{"time", "time-asc", "magnitude", "magnitude-asc"}, s) {
			return q, fmt.Errorf("orderby must be time, time-asc, magnitude or magnitude-asc")
		}
		q.OrderBy = s
	}
	if s, ok := p["format"]; ok {
		if s != "xml" && s != "text" {
			return q, fmt.Errorf("format must be xml or text")
		}
		q.Format = s
	}
	if s, ok := p["nodata"]; ok {
		if s != "204" && s != "404" {
			return q, fmt.Errorf("nodata must be 204 or 404")
		}
		q.NoData, _ = strconv.Atoi(s)
	}
	if s, ok := p["eventtype"]; ok {
		for _, t := range strings.Split(s, ",") {
			if t = strings.TrimSpace(t); t != "" {
				q.EventTypes = append(q.EventTypes, strings.ToLower(t))
			}
		}
	}
	q.MagType, q.EventID, q.Catalog, q.Contributor = p["magnitudetype"], p["eventid"], p["catalog"], p["contributor"]
	return q, nil
}

// typeMatches reports whether an event's QuakeML type, or its local code, matches one of the patterns (* and ?
// are wildcards).
func typeMatches(patterns []string, e Event) bool {
	if len(patterns) == 0 {
		return true
	}
	qt, code := qmlTypeOf(e), strings.ToLower(e.Type)
	for _, p := range patterns {
		if ok, _ := path.Match(p, qt); ok {
			return true
		}
		if ok, _ := path.Match(p, code); ok {
			return true
		}
	}
	return false
}

// fdsnMagnitude is the event's magnitude of the given type (its preferred one when typ is empty).
func fdsnMagnitude(e Event, typ string) *float64 {
	if typ == "" {
		return e.Magnitude
	}
	if e.Magnitude != nil && strings.EqualFold(e.MagnitudeType, typ) {
		return e.Magnitude
	}
	for _, m := range e.Magnitudes {
		if strings.EqualFold(m.Type, typ) {
			v := m.Value
			return &v
		}
	}
	return nil
}

func (q FDSNEventQuery) geographic() bool {
	return q.MinLat != nil || q.MaxLat != nil || q.MinLon != nil || q.MaxLon != nil || q.Lat != nil || q.MinDepth != nil || q.MaxDepth != nil
}

// keep reports whether an event passes the query's filters, contributor being the agency it is credited to.
func (q FDSNEventQuery) keep(e Event, contributor string) bool {
	if e.DeletedAt != nil || !typeMatches(q.EventTypes, e) {
		return false
	}
	if q.UpdatedAfter != nil && !e.UpdatedAt.After(*q.UpdatedAfter) {
		return false
	}
	if q.Contributor != "" && !strings.EqualFold(q.Contributor, contributor) {
		return false
	}
	if q.MinMag != nil || q.MaxMag != nil || q.MagType != "" {
		m := fdsnMagnitude(e, q.MagType)
		if m == nil || (q.MinMag != nil && *m < *q.MinMag) || (q.MaxMag != nil && *m > *q.MaxMag) {
			return false
		}
	}
	o := e.Origin
	if o == nil {
		return !q.geographic()
	}
	if q.MinLat != nil && o.Latitude < *q.MinLat || q.MaxLat != nil && o.Latitude > *q.MaxLat {
		return false
	}
	if q.MinLon != nil && q.MaxLon != nil && *q.MinLon > *q.MaxLon { // across the antimeridian
		if o.Longitude < *q.MinLon && o.Longitude > *q.MaxLon {
			return false
		}
	} else if q.MinLon != nil && o.Longitude < *q.MinLon || q.MaxLon != nil && o.Longitude > *q.MaxLon {
		return false
	}
	if q.MinDepth != nil && o.DepthKm < *q.MinDepth || q.MaxDepth != nil && o.DepthKm > *q.MaxDepth {
		return false
	}
	if q.Lat != nil {
		d := distanceKm(*q.Lat, *q.Lon, o.Latitude, o.Longitude) / kmPerDeg
		if d < q.MinRadius || d > q.MaxRadius {
			return false
		}
	}
	return true
}

// order sorts events as orderby says; events without a magnitude come last.
func (q FDSNEventQuery) order(evs []Event) {
	timeOf := func(e Event) time.Time {
		if e.Origin != nil {
			return e.Origin.Time
		}
		return e.Time
	}
	sort.SliceStable(evs, func(i, j int) bool {
		switch q.OrderBy {
		case "time-asc":
			return timeOf(evs[i]).Before(timeOf(evs[j]))
		case "magnitude", "magnitude-asc":
			mi, mj := evs[i].Magnitude, evs[j].Magnitude
			if mi == nil || mj == nil {
				return mi != nil && mj == nil
			}
			if q.OrderBy == "magnitude" {
				return *mi > *mj
			}
			return *mi < *mj
		}
		return timeOf(evs[i]).After(timeOf(evs[j]))
	})
}

func fdsnError(w http.ResponseWriter, code int, msg string, r *http.Request) {
	w.Header().Set("Content-Type", "text/plain")
	w.WriteHeader(code)
	fmt.Fprintf(w, "Error %d: %s\n\n%s\n\nRequest:\n%s\n\nRequest Submitted:\n%s\n\nService version:\n%s\n", code,
		http.StatusText(code), msg, r.URL.String(), time.Now().UTC().Format(time.RFC3339), fdsnEventVersion)
}

// contributor is the agency a catalogue's events are credited to: an external catalogue's source, else this
// observatory.
func (a *API) contributor(c Catalogue) string {
	if c.Settings.Source != nil {
		return c.Settings.Source.Agency
	}
	return a.QuakeMLAuthority
}

func (a *API) fdsnEventQuery(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	q, err := ParseFDSNEventQuery(r.URL.Query(), time.Now())
	if err != nil {
		fdsnError(w, http.StatusBadRequest, err.Error(), r)
		return
	}
	var evs []Event
	var cat Catalogue
	if q.EventID != "" {
		e, c, _, err := a.eventIn(r.Context(), t, q.EventID, permEventGet)
		if err == nil && q.Catalog != "" && c.ID != q.Catalog {
			err = ErrNotFound
		}
		switch {
		case err == nil:
			evs, cat = []Event{e}, c
		case errors.Is(err, ErrNotFound):
		default:
			a.fdsnFail(w, r, err)
			return
		}
	} else {
		c, _, err := a.permit(r.Context(), t, q.Catalog, permCatalogueGet)
		if err != nil {
			a.fdsnFail(w, r, err)
			return
		}
		cat = c
		var volcanoes []string
		for _, v := range a.cfg().Volcanoes {
			if c.hasVolcano(v.ID) {
				volcanoes = append(volcanoes, v.ID)
			}
		}
		evs, err = a.Store.Selection(r.Context(), c.ID, volcanoes, CopyFilter{Start: q.Start, End: q.End}, maxCompare)
		if err != nil {
			a.fdsnFail(w, r, err)
			return
		}
	}
	contributor := a.contributor(cat)
	kept := evs[:0]
	for _, e := range evs {
		if q.keep(e, contributor) {
			kept = append(kept, e)
		}
	}
	q.order(kept)
	if q.Offset >= len(kept) {
		kept = nil
	} else {
		kept = kept[q.Offset:]
	}
	if len(kept) > q.Limit {
		kept = kept[:q.Limit]
	}
	if len(kept) == 0 {
		w.WriteHeader(q.NoData)
		return
	}
	if q.Format == "text" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(a.fdsnText(kept, contributor))
		return
	}
	types, err := a.Store.Types(r.Context())
	if err != nil {
		a.fdsnFail(w, r, err)
		return
	}
	opt := QuakeMLOptions{PreferredOriginOnly: !q.AllOrigins, PreferredMagnitudeOnly: !q.AllMagnitudes, NoArrivals: !q.Arrivals}
	body := QuakeML(kept, types, a.cfg().byID(), "fdsnws", a.QuakeMLAuthority, time.Now(), opt)
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func (a *API) fdsnFail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrNotFound), errors.Is(err, ErrCatalogueNotFound):
		fdsnError(w, http.StatusBadRequest, "unknown catalog or event", r)
	case errors.Is(err, errForbidden):
		fdsnError(w, http.StatusForbidden, err.Error(), r)
	case errors.Is(err, ErrInvalid):
		fdsnError(w, http.StatusRequestEntityTooLarge, strings.TrimPrefix(err.Error(), ErrInvalid.Error()+": "), r)
	default:
		fail(w, err)
	}
}

func textField(s string) string {
	return strings.NewReplacer("|", " ", "\n", " ", "\r", " ").Replace(s)
}

// fdsnText is the text format: one line per event.
func (a *API) fdsnText(evs []Event, contributor string) []byte {
	var b strings.Builder
	b.WriteString("#EventID|Time|Latitude|Longitude|Depth/km|Author|Catalog|Contributor|ContributorID|MagType|Magnitude|MagAuthor|EventLocationName|EventType\n")
	vols := a.cfg().byID()
	for _, e := range evs {
		lat, lon, depth, at := "", "", "", e.Time
		if o := e.Origin; o != nil {
			lat, lon, depth, at = num(o.Latitude), num(o.Longitude), num(o.DepthKm), o.Time
		}
		mag, magAuthor := "", ""
		if e.Magnitude != nil {
			mag, magAuthor = strconv.FormatFloat(*e.Magnitude, 'f', 2, 64), e.MagnitudeMethod
		}
		contributorID := e.ID
		if e.Source != nil {
			contributorID = e.Source.PublicID
		}
		fields := []string{e.ID, at.UTC().Format("2006-01-02T15:04:05.000000"), lat, lon, depth, e.Author, e.Catalogue,
			contributor, contributorID, e.MagnitudeType, mag, magAuthor, vols[e.Volcano].DisplayName, qmlTypeOf(e)}
		for i, f := range fields {
			fields[i] = textField(f)
		}
		b.WriteString(strings.Join(fields, "|"))
		b.WriteByte('\n')
	}
	return []byte(b.String())
}

func (a *API) fdsnCatalogs(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	cs, err := a.Store.Catalogues(r.Context(), false)
	if err != nil {
		fail(w, err)
		return
	}
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n<Catalogs>")
	for _, c := range cs {
		if _, _, err := a.permit(r.Context(), t, c.ID, permCatalogueGet); err != nil {
			continue
		}
		b.WriteString("<Catalog>" + attr(c.ID) + "</Catalog>")
	}
	b.WriteString("</Catalogs>\n")
	w.Header().Set("Content-Type", "application/xml")
	_, _ = w.Write([]byte(b.String()))
}

func (a *API) fdsnContributors(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	cs, err := a.Store.Catalogues(r.Context(), false)
	if err != nil {
		fail(w, err)
		return
	}
	names := []string{a.QuakeMLAuthority}
	for _, c := range cs {
		if c.Settings.Source == nil || slices.Contains(names, c.Settings.Source.Agency) {
			continue
		}
		if _, _, err := a.permit(r.Context(), t, c.ID, permCatalogueGet); err == nil {
			names = append(names, c.Settings.Source.Agency)
		}
	}
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n<Contributors>")
	for _, n := range names {
		b.WriteString("<Contributor>" + attr(n) + "</Contributor>")
	}
	b.WriteString("</Contributors>\n")
	w.Header().Set("Content-Type", "application/xml")
	_, _ = w.Write([]byte(b.String()))
}

func (a *API) fdsnEventWADL(w http.ResponseWriter, r *http.Request) {
	params := []struct{ name, typ string }{{"starttime", "xs:dateTime"}, {"endtime", "xs:dateTime"},
		{"minlatitude", "xs:double"}, {"maxlatitude", "xs:double"}, {"minlongitude", "xs:double"}, {"maxlongitude", "xs:double"},
		{"latitude", "xs:double"}, {"longitude", "xs:double"}, {"minradius", "xs:double"}, {"maxradius", "xs:double"},
		{"mindepth", "xs:double"}, {"maxdepth", "xs:double"}, {"minmagnitude", "xs:double"}, {"maxmagnitude", "xs:double"},
		{"magnitudetype", "xs:string"}, {"eventtype", "xs:string"}, {"includeallorigins", "xs:boolean"},
		{"includeallmagnitudes", "xs:boolean"}, {"includearrivals", "xs:boolean"}, {"eventid", "xs:string"},
		{"limit", "xs:int"}, {"offset", "xs:int"}, {"orderby", "xs:string"}, {"catalog", "xs:string"},
		{"contributor", "xs:string"}, {"updatedafter", "xs:dateTime"}, {"format", "xs:string"}, {"nodata", "xs:int"}}
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>
<application xmlns="http://wadl.dev.java.net/2009/02" xmlns:xs="http://www.w3.org/2001/XMLSchema">
<resources base="`)
	scheme := "http"
	if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
		scheme = "https"
	}
	b.WriteString(attr(scheme + "://" + r.Host + "/fdsnws/event/1"))
	b.WriteString(`">
<resource path="query"><method name="GET" id="query"><request>
`)
	for _, p := range params {
		fmt.Fprintf(&b, `<param name="%s" style="query" type="%s"/>`+"\n", p.name, p.typ)
	}
	b.WriteString(`</request><response status="200"><representation mediaType="application/xml"/><representation mediaType="text/plain"/></response>
<response status="204 400 401 403 404 413 500 503"><representation mediaType="text/plain"/></response></method></resource>
<resource path="version"><method name="GET"><response><representation mediaType="text/plain"/></response></method></resource>
<resource path="application.wadl"><method name="GET"><response><representation mediaType="application/xml"/></response></method></resource>
<resource path="catalogs"><method name="GET"><response><representation mediaType="application/xml"/></response></method></resource>
<resource path="contributors"><method name="GET"><response><representation mediaType="application/xml"/></response></method></resource>
</resources>
</application>
`)
	w.Header().Set("Content-Type", "application/xml")
	_, _ = w.Write([]byte(b.String()))
}
