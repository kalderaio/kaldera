package events

// Importing QuakeML into an external catalogue: from an uploaded document or the catalogue's source FDSN event
// service, always shown first as a plan (new, changed, unchanged, skipped, and the match with a local catalogue),
// then applied by a reviewer.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

const maxImportBytes = 32 << 20

// ImportRequest is the body of POST /v1/catalogues/{id}/import: a QuakeML document, or a query of the source.
type ImportRequest struct {
	QuakeML     string          `json:"quakeml"`
	FileName    string          `json:"file_name"`
	Fetch       *FetchQuery     `json:"fetch"`
	Volcano     string          `json:"volcano"`
	Type        string          `json:"type"`
	CompareWith string          `json:"compare_with"`
	Match       *MatchTolerance `json:"match"`
	DryRun      bool            `json:"dry_run"`
}

// FetchQuery selects the source's events: a period, a circle (default the volcano's summit, 150 km), and a minimum
// magnitude.
type FetchQuery struct {
	Start           time.Time `json:"start"`
	End             time.Time `json:"end"`
	Latitude        *float64  `json:"latitude"`
	Longitude       *float64  `json:"longitude"`
	MaxRadiusKm     float64   `json:"max_radius_km"`
	MinMagnitude    *float64  `json:"min_magnitude"`
	IncludeArrivals bool      `json:"include_arrivals"`
}

// ImportPlan is what an import does, or did.
type ImportPlan struct {
	Catalogue   string         `json:"catalogue"`
	CompareWith string         `json:"compare_with"`
	Volcano     string         `json:"volcano"`
	Type        string         `json:"type"`
	URI         string         `json:"uri"`
	Match       MatchTolerance `json:"match"`
	Start       *time.Time     `json:"start"`
	End         *time.Time     `json:"end"`
	Counts      ImportCounts   `json:"counts"`
	Events      []ImportItem   `json:"events"`
	Local       []EventPoint   `json:"local"` // the compared catalogue's events over the same period
	Applied     bool           `json:"applied"`
}

// ImportCounts sums the plan.
type ImportCounts struct {
	Incoming  int `json:"incoming"`
	New       int `json:"new"`
	Updated   int `json:"updated"`
	Unchanged int `json:"unchanged"`
	Skipped   int `json:"skipped"`
	Matched   int `json:"matched"`
	LocalOnly int `json:"local_only"`
}

// ImportItem is one incoming event and what happens to it.
type ImportItem struct {
	EventPoint
	PublicID string     `json:"public_id"`
	Agency   string     `json:"agency"`
	Action   string     `json:"action"` // new, update, unchanged or skip
	Reason   string     `json:"reason,omitempty"`
	Existing string     `json:"existing,omitempty"` // the event in the external catalogue it updates
	Match    *MatchPair `json:"match"`              // right: the compared catalogue's event
}

// EventPoint is an event drawn on a map and a time axis.
type EventPoint struct {
	ID            string    `json:"id"`
	Time          time.Time `json:"time"`
	Type          string    `json:"type"`
	Latitude      *float64  `json:"latitude"`
	Longitude     *float64  `json:"longitude"`
	DepthKm       *float64  `json:"depth_km"`
	Magnitude     *float64  `json:"magnitude"`
	MagnitudeType string    `json:"magnitude_type"`
}

func eventPoint(e Event) EventPoint {
	p := EventPoint{ID: e.ID, Time: e.Time, Type: e.Type, Magnitude: e.Magnitude, MagnitudeType: e.MagnitudeType}
	if o := e.Origin; o != nil {
		lat, lon, d := o.Latitude, o.Longitude, o.DepthKm
		p.Time, p.Latitude, p.Longitude, p.DepthKm = o.Time, &lat, &lon, &d
	}
	return p
}

// fingerprint is what an import compares to tell a changed event from an unchanged one.
func fingerprint(e Event) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s|%s|%s|%s|%s|", e.Time.UTC().Format(time.RFC3339Nano), e.Type, e.Certainty, e.EvaluationStatus, e.Note)
	if o := e.Origin; o != nil {
		fmt.Fprintf(&b, "%.5f|%.5f|%.3f|%s|%d|", o.Latitude, o.Longitude, o.DepthKm, o.EvaluationStatus, len(o.Arrivals))
	}
	for _, m := range e.Magnitudes {
		fmt.Fprintf(&b, "%s=%.2f;", m.Type, m.Value)
	}
	fmt.Fprintf(&b, "|%d", len(e.Picks))
	return b.String()
}

var magTypeClean = regexp.MustCompile(`[^A-Za-z]+`)

// plan decides each incoming event's action against the existing ones (by source public id) and matches it with
// the local events. The incoming events get the ids of those they update.
func plan(incoming []Event, problems []string, existing map[string]Event, local []Event, tol MatchTolerance, travel travelS) ([]ImportItem, ImportCounts) {
	items := make([]ImportItem, 0, len(incoming)+len(problems))
	counts := ImportCounts{Incoming: len(incoming) + len(problems), Skipped: len(problems)}
	var left []point
	at := map[string]int{}
	for i := range incoming {
		e := &incoming[i]
		it := ImportItem{PublicID: e.Source.PublicID, Agency: e.Source.Agency, Action: "new"}
		if cur, ok := existing[e.Source.PublicID]; ok {
			it.Existing, e.ID = cur.ID, cur.ID
			it.Action = "update"
			if fingerprint(cur) == fingerprint(*e) {
				it.Action = "unchanged"
			}
		}
		pid := e.ID
		if pid == "" {
			pid = "incoming:" + strconv.Itoa(i)
		}
		it.EventPoint = eventPoint(*e)
		it.ID = e.ID
		switch it.Action {
		case "new":
			counts.New++
		case "update":
			counts.Updated++
		default:
			counts.Unchanged++
		}
		at[pid] = len(items)
		p := pointOf(*e)
		p.id = pid
		left = append(left, p)
		items = append(items, it)
	}
	for _, msg := range problems {
		items = append(items, ImportItem{Action: "skip", Reason: msg})
	}
	right := make([]point, len(local))
	for i, e := range local {
		right[i] = pointOf(e)
	}
	pairs := matchPoints(left, right, tol, travel)
	for _, m := range pairs {
		m := m
		i := at[m.Left]
		m.Left = items[i].ID
		items[i].Match = &m
	}
	counts.Matched = len(pairs)
	counts.LocalOnly = len(local) - len(pairs)
	return items, counts
}

func (a *API) importEvents(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	var in ImportRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxImportBytes+1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		fail(w, invalid("body: %v", err))
		return
	}
	c, _, err := a.permit(r.Context(), t, r.PathValue("id"), permCatalogueReview)
	if err != nil {
		fail(w, err)
		return
	}
	if c.Kind != "external" || c.Settings.Source == nil {
		fail(w, invalid("events are imported into an external catalogue"))
		return
	}
	v, err := a.volcano(in.Volcano)
	if err != nil {
		fail(w, err)
		return
	}
	if !c.hasVolcano(v.ID) {
		fail(w, invalid("catalogue %s does not cover volcano %s", c.ID, v.ID))
		return
	}
	types, err := a.Store.TypeSet(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	if !types[in.Type] {
		fail(w, invalid("type must be an active event type, given to every imported event"))
		return
	}
	tol := c.tolerance()
	if in.Match != nil {
		if err := in.Match.check(); err != nil {
			fail(w, err)
			return
		}
		tol = *in.Match
	}
	compareWith := in.CompareWith
	if compareWith == "" {
		compareWith = Main
	}
	with, _, err := a.permit(r.Context(), t, compareWith, permCatalogueGet)
	if err != nil {
		fail(w, err)
		return
	}

	var doc []byte
	uri := in.FileName
	switch {
	case in.QuakeML != "" && in.Fetch == nil:
		doc = []byte(in.QuakeML)
	case in.QuakeML == "" && in.Fetch != nil:
		if c.Settings.Source.FDSNWS == "" {
			fail(w, invalid("catalogue %s names no FDSN event service; upload a QuakeML document", c.ID))
			return
		}
		u, err := fetchURL(c.Settings.Source.FDSNWS, *in.Fetch, v)
		if err != nil {
			fail(w, err)
			return
		}
		uri = u
		if doc, err = a.fetch(r.Context(), u); err != nil {
			fail(w, err)
			return
		}
	default:
		fail(w, invalid("give either quakeml or fetch"))
		return
	}
	if len(uri) > 2000 {
		uri = uri[:2000]
	}
	if len(doc) > 0 && !isQuakeML(doc) {
		fail(w, invalid("the document is not QuakeML 1.2"))
		return
	}
	qevs, err := parseQuakeML(bytes.NewReader(doc))
	if err != nil {
		fail(w, err)
		return
	}
	now := time.Now().UTC()
	var incoming []Event
	var problems []string
	seen := map[string]bool{}
	for _, q := range qevs {
		e, err := q.toEvent(v.ID, in.Type, c.Settings.Source.Agency)
		if err == nil && seen[q.PublicID] {
			err = invalid("event %s appears twice", q.PublicID)
		}
		if err != nil {
			problems = append(problems, strings.TrimPrefix(err.Error(), ErrInvalid.Error()+": "))
			continue
		}
		seen[q.PublicID] = true
		for i := range e.Magnitudes {
			e.Magnitudes[i].Type = magTypeClean.ReplaceAllString(e.Magnitudes[i].Type, "")
			if len(e.Magnitudes[i].Type) > 8 {
				e.Magnitudes[i].Type = e.Magnitudes[i].Type[:8]
			}
		}
		if len(e.Magnitudes) > 0 {
			e.MagnitudeType = e.Magnitudes[0].Type
		}
		e.Catalogue, e.Source.URI, e.Source.ImportedAt, e.Source.ImportedBy = c.ID, uri, now, t.Subject
		incoming = append(incoming, e)
	}

	p := ImportPlan{Catalogue: c.ID, CompareWith: with.ID, Volcano: v.ID, Type: in.Type, URI: uri, Match: tol,
		Events: []ImportItem{}, Local: []EventPoint{}}
	ids := make([]string, len(incoming))
	for i, e := range incoming {
		ids[i] = e.Source.PublicID
		if p.Start == nil || e.Time.Before(*p.Start) {
			p.Start = &e.Time
		}
		if p.End == nil || e.Time.After(*p.End) {
			p.End = &e.Time
		}
	}
	existing, err := a.Store.bySource(r.Context(), c.ID, ids)
	if err != nil {
		fail(w, err)
		return
	}
	var local []Event
	if p.Start != nil {
		f := CopyFilter{Start: p.Start.Add(-10 * time.Minute), End: p.End.Add(10 * time.Minute)}
		if local, err = a.Store.Selection(r.Context(), with.ID, []string{v.ID}, f, maxCompare); err != nil {
			fail(w, err)
			return
		}
	}
	for _, e := range local {
		p.Local = append(p.Local, eventPoint(e))
	}
	p.Events, p.Counts = plan(incoming, problems, existing, local, tol, summitTravel(v))
	if in.DryRun {
		audittrail.Unchanged(r.Context())
		writeJSON(w, http.StatusOK, p)
		return
	}
	created, err := a.Store.Import(r.Context(), c.ID, incoming, t.Subject, t.Principal)
	if err != nil {
		fail(w, err)
		return
	}
	for i := range p.Events {
		if id, ok := created[p.Events[i].PublicID]; ok {
			p.Events[i].ID = id
			if p.Events[i].Match != nil {
				p.Events[i].Match.Left = id
			}
		}
	}
	p.Applied = true
	a.Hub.Wake()
	writeJSON(w, http.StatusOK, p)
}

// fetchURL is the source's fdsnws-event query for q around the volcano.
func fetchURL(base string, q FetchQuery, v Volcano) (string, error) {
	if q.Start.IsZero() || q.End.IsZero() || !q.Start.Before(q.End) || q.End.Sub(q.Start) > 366*24*time.Hour {
		return "", invalid("fetch: start before end, at most a year apart")
	}
	lat, lon := q.Latitude, q.Longitude
	if (lat == nil) != (lon == nil) {
		return "", invalid("fetch: latitude and longitude together")
	}
	if lat == nil {
		if v.Location == nil {
			return "", invalid("fetch: volcano %s has no summit; give latitude and longitude", v.ID)
		}
		lat, lon = &v.Location.Summit.Lat, &v.Location.Summit.Lon
	}
	radius := q.MaxRadiusKm
	if radius == 0 {
		radius = 150
	}
	if !(radius > 0 && radius <= 2000) || *lat < -90 || *lat > 90 || *lon < -180 || *lon > 180 {
		return "", invalid("fetch: max_radius_km above 0 to 2000, latitude and longitude in range")
	}
	vals := url.Values{}
	vals.Set("starttime", q.Start.UTC().Format("2006-01-02T15:04:05"))
	vals.Set("endtime", q.End.UTC().Format("2006-01-02T15:04:05"))
	vals.Set("latitude", strconv.FormatFloat(*lat, 'f', 4, 64))
	vals.Set("longitude", strconv.FormatFloat(*lon, 'f', 4, 64))
	vals.Set("maxradius", strconv.FormatFloat(radius/kmPerDeg, 'f', 4, 64))
	if q.MinMagnitude != nil {
		vals.Set("minmagnitude", strconv.FormatFloat(*q.MinMagnitude, 'f', 1, 64))
	}
	if q.IncludeArrivals {
		vals.Set("includearrivals", "true")
	}
	vals.Set("orderby", "time-asc")
	vals.Set("format", "xml")
	return strings.TrimRight(base, "/") + "/fdsnws/event/1/query?" + vals.Encode(), nil
}

// fetch reads a source's QuakeML. Addresses on private, loopback and link-local networks are refused unless the
// service allows them (a development stack), so an import cannot reach inside the platform.
func (a *API) fetch(ctx context.Context, u string) ([]byte, error) {
	client := a.FetchClient
	if client == nil {
		client = fetchClient(a.FetchPrivate)
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, invalid("fetch: %v", err)
	}
	req.Header.Set("Accept", "application/xml")
	resp, err := client.Do(req)
	if err != nil {
		return nil, invalid("fetch: the source did not answer: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNoContent || resp.StatusCode == http.StatusNotFound {
		return nil, nil // FDSN: no events match
	}
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 300))
		return nil, invalid("fetch: the source answered %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxImportBytes+1))
	if err != nil {
		return nil, invalid("fetch: %v", err)
	}
	if len(b) > maxImportBytes {
		return nil, invalid("fetch: the answer is larger than %d MiB; narrow the selection", maxImportBytes>>20)
	}
	return b, nil
}

var errPrivate = errors.New("the address is on a private network")

func fetchClient(allowPrivate bool) *http.Client {
	d := &net.Dialer{Timeout: 15 * time.Second, Control: func(_, address string, _ syscall.RawConn) error {
		host, _, err := net.SplitHostPort(address)
		if err != nil {
			return err
		}
		ip := net.ParseIP(host)
		if !allowPrivate && (ip == nil || ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() ||
			ip.IsLinkLocalMulticast() || ip.IsMulticast()) {
			return errPrivate
		}
		return nil
	}}
	tr := &http.Transport{DialContext: d.DialContext, TLSHandshakeTimeout: 15 * time.Second, ResponseHeaderTimeout: 90 * time.Second}
	return &http.Client{Transport: tr, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 3 || (req.URL.Scheme != "https" && req.URL.Scheme != "http") {
			return errors.New("too many or unsafe redirects")
		}
		return nil
	}}
}

// bySource returns a catalogue's events (deleted ones too) by their source public ids.
func (s *Store) bySource(ctx context.Context, catalogue string, ids []string) (map[string]Event, error) {
	out := map[string]Event{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.db.Query(ctx, `SELECT `+eventCols+` FROM events WHERE catalogue = $1 AND source IS NOT NULL
		AND source ->> 'public_id' = ANY($2)`, catalogue, ids)
	if err != nil {
		return nil, err
	}
	evs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Event, error) { return scanEvent(r) })
	if err != nil {
		return nil, err
	}
	if err := details(ctx, s.db, evs); err != nil {
		return nil, err
	}
	for _, e := range evs {
		out[e.Source.PublicID] = e
	}
	return out, nil
}

// Import stores incoming events in an external catalogue in one transaction: new ones (no id) are created, the
// others, which name the event they update, replace its fields, picks, origins and magnitudes when they differ.
// It returns the new events' ids by source public id.
func (s *Store) Import(ctx context.Context, catalogue string, incoming []Event, actor, principal string) (map[string]string, error) {
	created := map[string]string{}
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		var ts []authz.Tuple
		for _, e := range incoming {
			action := "create"
			if e.ID == "" {
				e.ID = uuid.New().String()
				if _, err := tx.Exec(ctx, `INSERT INTO events (id, catalogue, volcano, time, duration_s, type, certainty,
					evaluation_mode, evaluation_status, first_station, note, method, author, magnitude, magnitude_type,
					magnitude_method, magnitudes, source, author_principal)
					VALUES ($1, $2, $3, $4, 0, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
					e.ID, catalogue, e.Volcano, e.Time, e.Type, e.Certainty, e.EvaluationMode, e.EvaluationStatus, e.FirstStation,
					e.Note, e.Method, e.Author, e.Magnitude, e.MagnitudeType, e.MagnitudeMethod, e.Magnitudes, e.Source, principal); err != nil {
					return err
				}
				created[e.Source.PublicID] = e.ID
				ts = append(ts, eventTuples(catalogue, e.ID, principal)...)
			} else {
				cur, err := get(ctx, tx, e.ID, true)
				if err != nil {
					return err
				}
				if fingerprint(cur) == fingerprint(e) {
					continue
				}
				action = "update"
				if _, err := tx.Exec(ctx, `UPDATE events SET time = $2, type = $3, certainty = $4, evaluation_mode = $5,
					evaluation_status = $6, first_station = $7, note = $8, author = $9, magnitude = $10, magnitude_type = $11,
					magnitude_method = $12, magnitudes = $13, source = $14, deleted_at = NULL, version = version + 1,
					updated_at = now() WHERE id = $1`, e.ID, e.Time, e.Type, e.Certainty, e.EvaluationMode, e.EvaluationStatus,
					e.FirstStation, e.Note, e.Author, e.Magnitude, e.MagnitudeType, e.MagnitudeMethod, e.Magnitudes, e.Source); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `DELETE FROM moment_tensors WHERE event_id = $1`, e.ID); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `DELETE FROM origins WHERE event_id = $1`, e.ID); err != nil {
					return err
				}
			}
			if err := importDetails(ctx, tx, catalogue, e); err != nil {
				return err
			}
			if _, err := record(ctx, tx, e.ID, actor, action); err != nil {
				return err
			}
		}
		return s.relate(ctx, ts, nil)
	})
	return created, err
}

// importDetails writes an imported event's picks (keeping the ids its arrivals refer to), origins, the preferred
// one, magnitudes on their origins, focal mechanism and moment tensors.
func importDetails(ctx context.Context, tx pgx.Tx, catalogue string, e Event) error {
	linked, err := linkPicks(ctx, tx, e.ID, catalogue, e.Volcano, e.Picks, true)
	if err != nil {
		return err
	}
	ids := map[string]string{}
	for i, p := range e.Picks {
		ids[p.ID] = linked[i].ID
	}
	all := slices.Clone(linked)
	for _, p := range e.extraPicks {
		id := uuid.New().String()
		if err := insertPick(ctx, tx, id, catalogue, e.Volcano, p); err != nil {
			return err
		}
		ids[p.ID] = id
		p.ID = id
		all = append(all, p)
	}
	origins := map[string]string{}
	for _, o := range e.Origins {
		arrivals := make([]Arrival, 0, len(o.Arrivals))
		for _, a := range o.Arrivals {
			if id, ok := ids[a.PickID]; ok {
				a.PickID = id
				arrivals = append(arrivals, a)
			}
		}
		oid, err := insertOrigin(ctx, tx, e.ID, o, arrivals, all, o.Author, 1)
		if err != nil {
			return err
		}
		origins[o.ID] = oid
	}
	for i := range e.Magnitudes {
		e.Magnitudes[i].OriginID = origins[e.Magnitudes[i].OriginID]
	}
	if _, err := tx.Exec(ctx, `UPDATE events SET magnitudes = $2, magnitude_origin_id = $3, focal_mechanism = $4 WHERE id = $1`,
		e.ID, e.Magnitudes, nullUUID(origins[e.MagnitudeOriginID]), e.FocalMechanism); err != nil {
		return err
	}
	if err := choosePreferred(ctx, tx, e.ID, origins[e.PreferredOriginID], "", false); err != nil {
		return err
	}
	for _, m := range e.MomentTensors {
		m.OriginID = origins[m.OriginID]
		author := m.Author
		m.ID, m.Author = "", ""
		doc, err := json.Marshal(m)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO moment_tensors (id, event_id, origin_id, document, evaluation_mode, author)
			VALUES ($1, $2, $3, $4, $5, $6)`, uuid.New().String(), e.ID, nullUUID(m.OriginID), doc, m.EvaluationMode, author); err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, `UPDATE events SET preferred_moment_tensor_id = (SELECT id FROM moment_tensors WHERE event_id = $1
		ORDER BY created_at DESC LIMIT 1) WHERE id = $1`, e.ID)
	return err
}
