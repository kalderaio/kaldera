package fdsnws

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

// ReconcileStreams writes the containment the inventory defines, each stream in its station, so grants on a
// station reach its streams. Streams the inventory no longer gives a station are removed from it. It is
// idempotent; stations that left the inventory keep their last streams.
func ReconcileStreams(ctx context.Context, a *authz.Authorizer, inv *inventory.Inventory) (written, deleted int, err error) {
	want := map[string]map[string]bool{}
	for _, n := range inv.Networks {
		for _, st := range n.Stations {
			if !dataaccess.ValidID(st.Code) {
				slog.Warn("fdsnws: station code cannot name an authorization object", "station", st.Code)
				continue
			}
			if want[st.Code] == nil {
				want[st.Code] = map[string]bool{}
			}
			for _, x := range st.Streams {
				if id := dataaccess.StreamID(x.SID); dataaccess.ValidID(id) {
					want[st.Code][id] = true
				}
			}
		}
	}
	var writes, deletes []authz.Tuple
	for code, streams := range want {
		station := "station:" + code
		have, err := a.Backend().Read(ctx, authz.Filter{User: station, Relation: "parent", Object: "stream:"})
		if err != nil {
			return 0, 0, fmt.Errorf("read the streams of %s: %w", station, err)
		}
		held := map[string]bool{}
		for _, t := range have {
			_, id := authz.SplitObject(t.Object)
			held[id] = true
			if !streams[id] {
				deletes = append(deletes, t)
			}
		}
		for id := range streams {
			if !held[id] {
				writes = append(writes, authz.Tuple{User: station, Relation: "parent", Object: "stream:" + id})
			}
		}
	}
	// Deletes go first, so a stream that moved never belongs to both stations.
	for len(deletes) > 0 {
		n := min(len(deletes), 100)
		if err := a.Write(ctx, nil, deletes[:n]); err != nil {
			return written, deleted, err
		}
		deleted += n
		deletes = deletes[n:]
	}
	for len(writes) > 0 {
		n := min(len(writes), 100)
		if err := a.Write(ctx, writes[:n], nil); err != nil {
			return written, deleted, err
		}
		written += n
		writes = writes[n:]
	}
	return written, deleted, nil
}
