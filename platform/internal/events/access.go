package events

// Who may do what: permissions checked through the authorization service, and the relationships this service owns.

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

const (
	permCatalogueList         = "events.catalogues.list"
	permCatalogueGet          = "events.catalogues.get"
	permCatalogueCreate       = "events.catalogues.create"
	permCatalogueCreateOthers = "events.catalogues.createForOthers"
	permCatalogueUpdate       = "events.catalogues.update"
	permCatalogueMembers      = "events.catalogues.readMembers"
	permCatalogueReview       = "events.catalogues.review"
	permEventCreate           = "events.events.create"
	permEventGet              = "events.events.get"
	permEventUpdate           = "events.events.update"
	permEventReview           = "events.events.review"
	permEventPropose          = "events.events.propose"
	permEventMeasure          = "events.events.measure"
	permEventLocate           = "events.events.locate"
	permEventClassify         = "events.events.classify"
	permTypesList             = "events.eventTypes.list"
	permTypesManage           = "events.eventTypes.manage"
	permAssessmentsRead       = "events.assessments.read"
	permAssessmentsWrite      = "events.assessments.write"
	permAssessmentsReview     = "events.assessments.review"
	permAssessmentsSelf       = "events.assessments.publishOwn"
	permEruptionsRead         = "events.eruptions.read"
	permEruptionsDeclare      = "events.eruptions.declare"
	permEruptionsNote         = "events.eruptions.note"
	permAlertsRead            = "events.alerts.read"
	permAlertsAcknowledge     = "events.alerts.acknowledge"
	permRoutingTest           = "events.alertRouting.test"
)

// archivedOK are the permissions an archived catalogue still grants.
var archivedOK = map[string]bool{permCatalogueGet: true, permCatalogueUpdate: true, permEventGet: true}

func catalogueName(id string) string        { return resname.MustBuild("catalogue", id) }
func catalogueObject(id string) string      { return "catalogue:" + id }
func eventName(catalogue, id string) string { return resname.MustBuild("event", catalogue, id) }
func assessmentName(id string) string       { return resname.MustBuild("assessment", id) }
func alertName(id string) string            { return resname.MustBuild("alert", id) }
func eruptionName(id string) string         { return resname.MustBuild("eruption", id) }

var mainName = catalogueName(Main)

// eventTuples are an event's relationships: its catalogue and, for a person or an application, its author.
func eventTuples(catalogue, id, author string) []authz.Tuple {
	ts := []authz.Tuple{{User: catalogueObject(catalogue), Relation: "parent", Object: "event:" + id}}
	if strings.HasPrefix(author, "user:") || strings.HasPrefix(author, "service:") {
		ts = append(ts, authz.Tuple{User: author, Relation: "author", Object: "event:" + id})
	}
	return ts
}

// maxWrite is the most tuples one write to the authorization service carries.
const maxWrite = 100

// relate writes and deletes relationships, in as many requests as it takes.
func (s *Store) relate(ctx context.Context, writes, deletes []authz.Tuple) error {
	if s.Authz == nil {
		return errors.New("events: no authorization service")
	}
	for len(writes)+len(deletes) > 0 {
		nd := min(len(deletes), maxWrite)
		nw := min(len(writes), maxWrite-nd)
		if err := s.Authz.Write(ctx, writes[:nw], deletes[:nd]); err != nil {
			return err
		}
		writes, deletes = writes[nw:], deletes[nd:]
	}
	return nil
}

// rights holds the answers to the permissions asked about one resource.
type rights map[string]bool

// can checks permissions for the caller on one resource, in one request.
func (a *API) can(ctx context.Context, t auth.Token, resource string, perms ...string) (rights, error) {
	reqs := make([]authz.Request, len(perms))
	for i, p := range perms {
		reqs[i] = authz.Request{Permission: p, Resource: resource}
	}
	res, err := a.Store.Authz.BatchCheckToken(ctx, t, reqs)
	if err != nil {
		return nil, err
	}
	out := rights{}
	for i, p := range perms {
		out[p] = res[i]
	}
	return out, nil
}

// require authenticates the request and checks one permission on resource, writing 401, 403 or 503 on failure.
func (a *API) require(w http.ResponseWriter, r *http.Request, perm, resource string) (auth.Token, bool) {
	return a.Store.Authz.Require(w, r, a.Auth, perm, resource)
}

// permit returns the catalogue (main when id is empty) if the caller holds any of perms in it, with the answers.
// A catalogue the caller cannot read is not found, except main, which is forbidden.
func (a *API) permit(ctx context.Context, t auth.Token, id string, perms ...string) (Catalogue, rights, error) {
	if id == "" {
		id = Main
	}
	c, err := a.Store.Catalogue(ctx, id)
	if err != nil {
		return c, nil, err
	}
	r, err := a.can(ctx, t, c.Name, append([]string{permCatalogueGet}, perms...)...)
	if err != nil {
		return c, nil, err
	}
	return c, r, a.decide(c, r, perms, c.Name)
}

func (a *API) decide(c Catalogue, r rights, perms []string, resource string) error {
	for _, p := range perms {
		if r[p] && (c.ArchivedAt == nil || archivedOK[p]) {
			return nil
		}
	}
	if !r[permCatalogueGet] && !r[permEventGet] {
		if c.ID != Main {
			return ErrCatalogueNotFound
		}
		return fmt.Errorf("%w: reading %s is not allowed", errForbidden, resource)
	}
	if c.ArchivedAt != nil {
		return fmt.Errorf("%w: catalogue %s is archived", errForbidden, c.ID)
	}
	return fmt.Errorf("%w: %s on %s is not allowed", errForbidden, perms[0], resource)
}

// eventIn reads an event and checks that the caller holds any of perms on it. An event the caller cannot read is
// not found, except in main, where it is forbidden.
func (a *API) eventIn(ctx context.Context, t auth.Token, id string, perms ...string) (Event, Catalogue, rights, error) {
	e, err := a.Store.Get(ctx, id)
	if err != nil {
		return e, Catalogue{}, nil, err
	}
	c, err := a.Store.Catalogue(ctx, e.Catalogue)
	if err != nil {
		return e, c, nil, err
	}
	ask := append([]string{permEventGet}, perms...)
	r, err := a.can(ctx, t, e.Name, ask...)
	if err == nil && !r[permEventGet] && a.Store.heal(ctx, e) {
		r, err = a.can(ctx, t, e.Name, ask...)
	}
	if err != nil {
		return e, c, nil, err
	}
	err = a.decide(c, r, perms, e.Name)
	if errors.Is(err, ErrCatalogueNotFound) {
		err = ErrNotFound
	}
	return e, c, r, err
}

// heal writes an event's relationships if the start-up reconcile may not have reached it yet; it reports whether
// it wrote them.
func (s *Store) heal(ctx context.Context, e Event) bool {
	if s.reconciled.Load() {
		return false
	}
	if _, done := s.healed.LoadOrStore(e.ID, true); done {
		return false
	}
	if err := s.relate(ctx, eventTuples(e.Catalogue, e.ID, e.authorPrincipal), nil); err != nil {
		s.healed.Delete(e.ID)
		return false
	}
	return true
}

// served fills a catalogue for the caller: every volcano for a catalogue that covers them all, and the members,
// shown only to its members and those who own it.
func (a *API) served(ctx context.Context, t auth.Token, c Catalogue) (Catalogue, error) {
	if len(c.Volcanoes) == 0 {
		c.Volcanoes = make([]string, len(a.cfg().Volcanoes))
		for i, v := range a.cfg().Volcanoes {
			c.Volcanoes[i] = v.ID
		}
	}
	ms, err := a.Store.Members(ctx, c.ID)
	if err != nil {
		return c, err
	}
	ok, err := a.seesMembers(ctx, t, c, ms)
	if err != nil {
		return c, err
	}
	if ok {
		c.Members = ms
	}
	return c, nil
}

func (a *API) seesMembers(ctx context.Context, t auth.Token, c Catalogue, ms []Member) (bool, error) {
	if !a.Store.Authz.AppAllows(t, permCatalogueMembers) {
		return false, nil
	}
	r, err := a.can(ctx, t, c.Name, permCatalogueMembers)
	if err != nil || r[permCatalogueMembers] {
		return r[permCatalogueMembers], err
	}
	now := time.Now()
	groups := map[string]bool{}
	for _, m := range ms {
		if m.ExpiresAt != nil && !m.ExpiresAt.After(now) {
			continue
		}
		if m.Kind == "user" && m.principal() == t.Principal {
			return true, nil
		}
		if m.Kind == "group" && strings.HasPrefix(t.Principal, "user:") {
			groups[m.ID] = true
		}
	}
	for g := range groups {
		ok, err := a.Store.Authz.CheckRelation(ctx, t.Principal, "member", "group:"+g)
		if err != nil || ok {
			return ok, err
		}
	}
	return false, nil
}

const reconcileBatch = 1000

// Reconcile rewrites the relationships the store owns from its own data, so that a failed write heals: every
// catalogue's, then every event's in batches. It retries until the authorization service answers, and returns when
// done or when ctx ends. Until it is done, a check on an event that fails writes that event's relationships first.
func (s *Store) Reconcile(ctx context.Context) {
	cataloguesDone, after := false, "00000000-0000-0000-0000-000000000000"
	n := 0
	for {
		err := func() error {
			if !cataloguesDone {
				if err := s.reconcileCatalogues(ctx); err != nil {
					return err
				}
				cataloguesDone = true
			}
			for {
				ts, last, count, err := s.eventRelations(ctx, after)
				if err != nil {
					return err
				}
				if err := s.relate(ctx, ts, nil); err != nil {
					return err
				}
				n += count
				if count < reconcileBatch {
					return nil
				}
				after = last
			}
		}()
		if err == nil {
			s.reconciled.Store(true)
			s.healed.Clear()
			slog.Info("events: relationships reconciled", "events", n)
			return
		}
		if ctx.Err() != nil {
			return
		}
		slog.Warn("events: reconciling relationships; retrying", "err", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(10 * time.Second):
		}
	}
}

func (s *Store) reconcileCatalogues(ctx context.Context) error {
	cs, err := s.Catalogues(ctx, true)
	if err != nil {
		return err
	}
	for _, c := range cs {
		cur, err := s.Authz.Backend().Read(ctx, authz.Filter{Object: catalogueObject(c.ID)})
		if err != nil {
			return err
		}
		want := c.structural()
		var stale []authz.Tuple
		for _, t := range cur {
			if isStructural(t) {
				stale = append(stale, authz.Tuple{User: t.User, Relation: t.Relation, Object: t.Object})
			}
		}
		if err := s.relate(ctx, want, minus(stale, want)); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) eventRelations(ctx context.Context, after string) ([]authz.Tuple, string, int, error) {
	rows, err := s.db.Query(ctx, `SELECT id::text, catalogue, author_principal FROM events WHERE id > $1::uuid ORDER BY id LIMIT $2`,
		after, reconcileBatch)
	if err != nil {
		return nil, "", 0, err
	}
	defer rows.Close()
	var ts []authz.Tuple
	last, n := after, 0
	for rows.Next() {
		var id, catalogue, author string
		if err := rows.Scan(&id, &catalogue, &author); err != nil {
			return nil, "", 0, err
		}
		ts = append(ts, eventTuples(catalogue, id, author)...)
		last, n = id, n+1
	}
	return ts, last, n, rows.Err()
}
