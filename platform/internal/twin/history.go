package twin

import (
	"context"
	"sort"
	"time"
)

// snapshotAt is the state at a time: from the latest poll on, the current state; earlier, the latest daily snapshot
// before it with the later changes applied in order.
func (s *Service) snapshotAt(ctx context.Context, at time.Time) (*Snapshot, error) {
	w := s.current()
	if !at.Before(w.At) {
		out := &Snapshot{At: w.At, Live: true, Nodes: make([]NodeState, 0, len(w.States))}
		for _, n := range w.Graph.Nodes {
			out.Nodes = append(out.Nodes, w.States[n.ID])
		}
		return out, nil
	}
	base, states, ok, err := s.Store.SnapshotBefore(ctx, at)
	if err != nil {
		return nil, err
	}
	if !ok {
		// Within the retention but before the twin's first record: nothing is known of that time.
		out := &Snapshot{At: at, Live: false, Nodes: make([]NodeState, 0, len(w.Graph.Nodes))}
		for _, n := range w.Graph.Nodes {
			out.Nodes = append(out.Nodes, NodeState{ID: n.ID, Condition: Unknown, Reasons: []string{"not-recorded"}})
		}
		return out, nil
	}
	changes, err := s.Store.StateChanges(ctx, base, at)
	if err != nil {
		return nil, err
	}
	return &Snapshot{At: at, Live: false, Nodes: applyChanges(states, changes, w.Graph)}, nil
}

// applyChanges replays state changes on a snapshot; nodes come in the order of the graph, then any others.
func applyChanges(base []NodeState, changes []StateChange, g *Graph) []NodeState {
	state := map[string]NodeState{}
	for _, n := range base {
		state[n.ID] = n
	}
	for _, c := range changes {
		state[c.State.ID] = c.State
	}
	out := make([]NodeState, 0, len(state))
	seen := map[string]bool{}
	for _, n := range g.Nodes {
		if st, ok := state[n.ID]; ok {
			out = append(out, st)
			seen[n.ID] = true
		}
	}
	for _, id := range keys(state) {
		if !seen[id] {
			out = append(out, state[id])
		}
	}
	return out
}

// timeline is every node's worst condition per step; hours the twin did not record are unknown, and the last step
// includes the condition now.
func (s *Service) timeline(ctx context.Context, from, to time.Time, stepS int) (*Timeline, error) {
	step := time.Duration(stepS) * time.Second
	start := from.Truncate(step)
	hours, err := s.Store.Hours(ctx, start, to)
	if err != nil {
		return nil, err
	}
	w := s.current()
	now := s.now()
	tl := &Timeline{From: start, To: to, StepS: stepS, Times: []time.Time{}, Nodes: map[string]string{}}
	for t := start; !t.After(to); t = t.Add(step) {
		tl.Times = append(tl.Times, t)
	}
	ids := map[string]bool{}
	for _, n := range w.Graph.Nodes {
		ids[n.ID] = true
	}
	for id := range hours {
		ids[id] = true
	}
	for id := range ids {
		row := make([]byte, len(tl.Times))
		for k, t0 := range tl.Times {
			worst, any := byte('o'), false
			for t := t0; t.Before(t0.Add(step)) && !t.After(to); t = t.Add(time.Hour) {
				if c, ok := hours[id][t]; ok {
					any = true
					if charRank[c] > charRank[worst] {
						worst = c
					}
				}
			}
			if k == len(tl.Times)-1 && !to.Before(now.Add(-time.Hour)) {
				if st, ok := w.States[id]; ok {
					any = true
					if c := conditionChar[st.Condition]; charRank[c] > charRank[worst] {
						worst = c
					}
				}
			}
			if !any {
				worst = 'u'
			}
			row[k] = worst
		}
		tl.Nodes[id] = string(row)
	}
	return tl, nil
}

// changes is the merged log between two times, newest first. With a node: its own changes, those of what it
// directly needs, and those of its station.
func (s *Service) changes(ctx context.Context, from, to time.Time, node string) ([]Change, error) {
	all, err := s.Store.Changes(ctx, from, to)
	if err != nil {
		return nil, err
	}
	var out []Change
	if node == "" {
		out = all
	} else {
		wanted := map[string]bool{node: true}
		for _, e := range s.current().Graph.Edges {
			if e.From == node {
				wanted[e.To] = true
			}
		}
		for _, c := range all {
			if wanted[c.NodeID] || c.Station == node {
				out = append(out, c)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].At.Equal(out[j].At) {
			return out[i].At.After(out[j].At)
		}
		return out[i].ID < out[j].ID
	})
	if out == nil {
		out = []Change{}
	}
	return out, nil
}
