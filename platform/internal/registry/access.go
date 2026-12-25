package registry

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// Caller is what one principal may see, from the authorization model.
type Caller struct {
	// All is set for a viewer of the platform. Otherwise Views holds, per type of the model, the ids of the objects
	// the caller is a viewer of.
	All   bool
	Views map[string]map[string]bool
	// Precise is set for a precise_location_reader of the platform. Otherwise PreciseOn holds the volcanoes,
	// stations and sites whose precise locations the caller may read.
	Precise   bool
	PreciseOn map[string]map[string]bool
}

func (c Caller) views(typ, id string) bool { return c.All || c.Views[typ][id] }

func (c Caller) precise(typ, id string) bool { return c.Precise || c.PreciseOn[typ][id] }

// The permissions a caller's view is listed with, per type of the model.
var (
	viewPermissions = map[string]string{
		"volcano": "registry.volcanoes.get", "station": "registry.stations.get", "site": "registry.sites.get",
		"instrument": "registry.instruments.get", "asset": "registry.assets.get",
		"acquisition": "registry.acquisitions.get", "link": "registry.links.get", "dataset": "registry.datasets.get",
	}
	precisePermissions = map[string]string{
		"volcano": "registry.volcanoes.readPreciseLocation", "station": "registry.stations.readPreciseLocation",
		"site": "registry.sites.readPreciseLocation",
	}
)

type cachedCaller struct {
	c  Caller
	at time.Time
}

// callers caches each token's view (by principal and app) for authz.CacheTTL, so a page that loads the document several times asks
// the authorization service once.
type callers struct {
	mu sync.Mutex
	m  map[string]cachedCaller
}

func (cs *callers) forget() {
	cs.mu.Lock()
	cs.m = nil
	cs.mu.Unlock()
}

func (a *API) callerFor(ctx context.Context, t auth.Token) (Caller, error) {
	key := t.Principal + "\x00" + t.Kind + "\x00" + t.Audience
	a.callers.mu.Lock()
	if cc, ok := a.callers.m[key]; ok && time.Since(cc.at) < authz.CacheTTL {
		a.callers.mu.Unlock()
		return cc.c, nil
	}
	a.callers.mu.Unlock()

	both, err := a.Authz.BatchCheckToken(ctx, t, []authz.Request{
		{Permission: "registry.network.read", Resource: resname.Platform},
		{Permission: "registry.network.readPreciseLocation", Resource: resname.Platform},
	})
	if err != nil {
		return Caller{}, err
	}
	c := Caller{All: both[0], Precise: both[1]}
	list := func(perms map[string]string) (map[string]map[string]bool, error) {
		out := map[string]map[string]bool{}
		for typ, perm := range perms {
			ids, err := a.Authz.ListObjectsToken(ctx, t, perm)
			if err != nil {
				return nil, err
			}
			out[typ] = make(map[string]bool, len(ids))
			for _, id := range ids {
				out[typ][id] = true
			}
		}
		return out, nil
	}
	if !c.All {
		if c.Views, err = list(viewPermissions); err != nil {
			return Caller{}, err
		}
	}
	if !c.Precise {
		if c.PreciseOn, err = list(precisePermissions); err != nil {
			return Caller{}, err
		}
	}
	a.callers.mu.Lock()
	if a.callers.m == nil || len(a.callers.m) > 10000 {
		a.callers.m = map[string]cachedCaller{}
	}
	a.callers.m[key] = cachedCaller{c, time.Now()}
	a.callers.mu.Unlock()
	return c, nil
}

// allow checks that the caller holds permission on every resource, writing 403 or 503 when not.
func (a *API) allow(w http.ResponseWriter, r *http.Request, who auth.Token, permission string, resources ...string) bool {
	reqs := make([]authz.Request, len(resources))
	for i, res := range resources {
		reqs[i] = authz.Request{Permission: permission, Resource: res}
	}
	ok, err := a.Authz.BatchCheckToken(r.Context(), who, reqs)
	if err != nil {
		writeErr(w, http.StatusServiceUnavailable, "authorization unavailable")
		return false
	}
	for i, allowed := range ok {
		if !allowed {
			writeErr(w, http.StatusForbidden, fmt.Sprintf("forbidden: %s needs %s", permission, resources[i]))
			return false
		}
	}
	return true
}

// SyncStructure writes the change in the registry's relationships between two versions of the document. A failure
// is logged; the reconcile at the next start repairs what it left out.
func (a *API) SyncStructure(prev, next *wire.NetworkDocument) {
	writes, deletes := diffTuples(Structure(prev), Structure(next))
	if len(writes)+len(deletes) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := writeBatched(ctx, a.Authz, writes, deletes); err != nil {
		slog.Error("registry: relationships not written; the next start reconciles them", "err", err,
			"writes", len(writes), "deletes", len(deletes))
	}
	a.callers.forget()
}

// Reconcile writes every relationship of the current document. It is idempotent; relationships of objects that no
// longer exist are removed by the change that removed them, not here.
func (a *API) Reconcile(ctx context.Context) error {
	doc, err := a.Store.Snapshot()
	if err != nil {
		return err
	}
	ts := Structure(doc)
	if err := writeBatched(ctx, a.Authz, ts, nil); err != nil {
		return err
	}
	a.callers.forget()
	slog.Info("registry: relationships reconciled", "tuples", len(ts))
	return nil
}

// ReconcileUntilDone retries Reconcile until it succeeds or ctx ends.
func (a *API) ReconcileUntilDone(ctx context.Context) {
	wait := time.Second
	for {
		err := a.Reconcile(ctx)
		if err == nil || ctx.Err() != nil {
			return
		}
		slog.Warn("registry: reconcile failed; retrying", "err", err, "in", wait)
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		wait = min(wait*2, time.Minute)
	}
}

const writeBatch = 100

func writeBatched(ctx context.Context, az *authz.Authorizer, writes, deletes []authz.Tuple) error {
	var errs []error
	for len(deletes) > 0 {
		n := min(len(deletes), writeBatch)
		errs = append(errs, az.Write(ctx, nil, deletes[:n]))
		deletes = deletes[n:]
	}
	for len(writes) > 0 {
		n := min(len(writes), writeBatch)
		errs = append(errs, az.Write(ctx, writes[:n], nil))
		writes = writes[n:]
	}
	return errors.Join(errs...)
}

// siteParents names where a new or moved site goes: a room into its parent, any other place into the volcanoes it
// monitors, or else the platform.
func siteParents(d *wire.NetworkDocument, kind, parentID string, monitors []string) []string {
	if kind == wire.SiteRoom && parentID != "" {
		return []string{existing(d, "site", parentID)}
	}
	var out []string
	for _, v := range volcanoesOf(d, wire.Site{Monitors: monitors}) {
		out = append(out, build("volcano", v))
	}
	if len(out) == 0 {
		out = []string{resname.Platform}
	}
	return out
}

// linkParents names the sites at a link's ends, or the platform when neither exists.
func linkParents(d *wire.NetworkDocument, from, to string) []string {
	var out []string
	for _, id := range []string{from, to} {
		if n := build("site", id); id != "" && findSite(d, id) != nil && !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	if len(out) == 0 {
		out = []string{resname.Platform}
	}
	return out
}

// existing is the full name of an object of d, or the platform's when there is none, so a request about an object
// that does not exist is checked on the platform and then answered with 404.
func existing(d *wire.NetworkDocument, typ, id string) string {
	found := false
	switch typ {
	case "link":
		found = linkIndex(d, id) >= 0
	case "acquisition":
		found = acquisitionIndex(d, id) >= 0
	case "attachment":
		found = hasAttachment(d, id)
	default:
		found = objectExists(d, typ, id)
	}
	if !found || id == "" {
		return resname.Platform
	}
	return authzObject(d, typ, id)
}

// acquisitionParents names the places an acquisition is in: its station and its computer's place.
func acquisitionParents(d *wire.NetworkDocument, stationCode, hostAssetID string) []string {
	var out []string
	if st := stationByCode(d, stationCode); st != nil && stationCode != "" {
		out = append(out, StationName(d, stationCode))
	}
	if h := findAsset(d, hostAssetID); h != nil && h.SiteID != "" {
		out = append(out, existing(d, "site", h.SiteID))
	}
	if len(out) == 0 {
		out = []string{resname.Platform}
	}
	return out
}

// allowOn checks permission on an object of the registry by its type and id. For an object that does not exist,
// an operator of the platform is let through to the 404.
func (a *API) allowOn(w http.ResponseWriter, r *http.Request, who auth.Token, permission, typ, id string) bool {
	d, ok := a.doc(w)
	if !ok {
		return false
	}
	res := existing(d, typ, id)
	if res == resname.Platform && authz.Permissions[permission].Type != "*" {
		permission = "registry.records.write"
	}
	return a.allow(w, r, who, permission, res)
}
