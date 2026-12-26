package twin

import (
	"context"
	"errors"
	"log/slog"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/api"
)

const (
	forecastHistoryDays = 30
	forecastHorizonDays = 30
	predictionHorizon   = 45 * 24 * time.Hour
	minConfidence       = 0.25
)

var metricUnit = map[string]string{"battery_v": "V", "mass_position": "%", "storage_pct": "%", "loss_pct": "%"}
var predictionKind = map[string]string{"battery_v": "battery", "mass_position": "mass_recentre", "storage_pct": "storage", "loss_pct": "link"}

// leadDays is how long before a crossing a visit must be planned, per kind of work.
var leadDays = map[string]int{"battery": 3, "mass_recentre": 3, "storage": 2, "link": 3}

// series picks the shape a forecast is fitted to: one value per day once the history spans three days, otherwise one
// per hour (with less weight, since the history is short). Nil when there is too little to fit.
func series(samples []sample, useMin bool, now time.Time) ([]sample, float64, string) {
	if len(samples) == 0 {
		return nil, 0, ""
	}
	sort.Slice(samples, func(i, j int) bool { return samples[i].T < samples[j].T })
	spanDays := (samples[len(samples)-1].T - samples[0].T) / dayMs
	what := "maximum"
	if useMin {
		what = "minimum"
	}
	if spanDays >= 3 {
		daily := bucket(samples, dayMs, useMin)
		// Today is not over: its minimum or maximum is not yet the day's.
		today := math.Floor(float64(now.UnixMilli())/dayMs)*dayMs + dayMs/2
		if len(daily) > 0 && daily[len(daily)-1].T == today {
			daily = daily[:len(daily)-1]
		}
		return daily, spanDays, "linear trend of the daily " + what
	}
	if spanDays >= 0.5 {
		return bucket(samples, 3_600_000, useMin), spanDays, "linear trend of the hourly " + what + " (less than three days of history)"
	}
	return nil, 0, ""
}

// Forecasts fits every wearing condition that has a real series: battery voltage and mass position from quality
// control's state-of-health history, and the link loss and storage the twin itself keeps hourly. A condition without
// a series gets no forecast.
func (s *Service) computeForecasts(ctx context.Context, w *World) []Forecast {
	now := s.now()
	from := now.Add(-forecastHistoryDays * 24 * time.Hour)
	L := w.Limits
	var out []Forecast
	g := w.Graph
	make1 := func(node, metric, component string, samples []sample, warning, fault float64, falling bool) {
		pts, spanDays, method := series(samples, falling, now)
		if pts == nil {
			return
		}
		r := forecastSeries(pts, spanDays, warning, fault, falling, now, forecastHorizonDays)
		if r == nil {
			return
		}
		id := "fc-" + metric + "-" + node
		if component != "" {
			id += "-" + component
		}
		f := Forecast{ID: id, NodeID: node, Station: g.stationOf(node), Metric: metric, Component: component, Unit: metricUnit[metric],
			Projection: r.projection, SlopePerDay: round(r.fit.slope*dayMs, 3), Warning: warning, Fault: fault,
			Confidence: r.confidence, R2: round(r.fit.r2, 2), Method: method, Direction: "rising"}
		if falling {
			f.Direction = "falling"
		}
		for _, p := range pts {
			f.History = append(f.History, Point{T: msTime(p.T), V: round(p.V, 2)})
		}
		// Under three days, an hourly fit follows the day's own swing (a battery charging and discharging), so it
		// is drawn but gives no crossing.
		short := spanDays < 3
		if r.crossesWarning != nil && !short {
			t := msTime(*r.crossesWarning)
			f.CrossesWarningAt = &t
		}
		if r.crossesFault != nil && !short {
			t := msTime(*r.crossesFault)
			f.CrossesFaultAt = &t
		}
		out = append(out, f)
	}

	netOf := map[string]string{}
	if w.Poll.Doc != nil {
		for _, st := range w.Poll.Doc.Sites {
			if st.Kind == wire.SiteStation {
				netOf[st.Code] = st.NetworkCode
			}
		}
	}
	for _, n := range g.Nodes {
		if n.Kind != "station" || netOf[n.Station] == "" {
			continue
		}
		readings, err := s.Sources.SOH(ctx, netOf[n.Station]+"_"+n.Station, from, now)
		if err != nil {
			if !errors.Is(err, ErrNoSource) {
				slog.Warn("twin: state-of-health history not read", "station", n.Station, "err", err)
			}
			continue
		}
		var battery []sample
		comps := map[string][]sample{}
		var latest map[string]float64
		for _, r := range readings {
			t := float64(r.At.UnixMilli())
			if r.BatteryV != nil {
				battery = append(battery, sample{t, *r.BatteryV})
			}
			for c, v := range r.MassPos {
				comps[c] = append(comps[c], sample{t, math.Abs(v)})
			}
			if len(r.MassPos) > 0 {
				latest = r.MassPos
			}
		}
		make1(n.ID, "battery_v", "", battery, L.BatteryWarningV, L.BatteryFaultV, true)
		// Mass position: the component furthest off centre now.
		worst, wv := "", -1.0
		for _, c := range keys(latest) {
			if math.Abs(latest[c]) > wv {
				worst, wv = c, math.Abs(latest[c])
			}
		}
		if worst != "" {
			make1(n.ID, "mass_position", worst, comps[worst], L.MassWarningPct, L.MassFaultPct, false)
		}
	}
	for _, m := range []struct {
		metric         string
		warning, fault float64
	}{{"loss_pct", L.LossWarningPct, L.LossFaultPct}, {"storage_pct", L.StorageWarningPct, L.StorageFaultPct}} {
		ss, err := s.Store.Samples(ctx, m.metric, from)
		if err != nil {
			slog.Warn("twin: samples not read", "metric", m.metric, "err", err)
			continue
		}
		by := map[string][]sample{}
		for _, x := range ss {
			by[x.NodeID] = append(by[x.NodeID], sample{float64(x.Hour.Add(30 * time.Minute).UnixMilli()), x.V})
		}
		for _, id := range keys(by) {
			if _, ok := g.node(id); ok {
				make1(id, m.metric, "", by[id], m.warning, m.fault, false)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func suggestedTask(kind string, untilDue time.Duration) SuggestedTask {
	priority := "normal"
	switch {
	case untilDue <= 3*24*time.Hour:
		priority = "urgent"
	case untilDue <= 10*24*time.Hour:
		priority = "high"
	}
	switch kind {
	case "battery":
		return SuggestedTask{Action: "replace_battery", Kind: "maintenance", Priority: priority, EstimateHours: 6}
	case "mass_recentre":
		return SuggestedTask{Action: "recentre_mass", Kind: "maintenance", Priority: priority, EstimateHours: 3}
	case "storage":
		return SuggestedTask{Action: "free_storage", Kind: "maintenance", Priority: priority, EstimateHours: 2}
	}
	return SuggestedTask{Action: "inspect_link", Kind: "inspection", Priority: priority, EstimateHours: 4}
}

// RunForecasts refits the forecasts and brings the predictions up to date: a forecast that crosses a limit within
// the horizon with enough confidence opens a prediction (or updates the one already there), an open prediction whose
// forecast no longer crosses closes, and a planned one closes when its Planner task is done.
func (s *Service) RunForecasts(ctx context.Context) error {
	w := s.current()
	if w.Poll.Doc == nil {
		return nil
	}
	now := s.now()
	fcs := s.computeForecasts(ctx, w)
	if err := s.Store.PutForecasts(ctx, fcs); err != nil {
		return err
	}
	preds, err := s.Store.Predictions(ctx)
	if err != nil {
		return err
	}
	active := map[string]Prediction{}
	for _, p := range preds {
		if p.State != PredClosed {
			active[p.Kind+"\x00"+p.NodeID] = p
		}
	}
	seen := map[string]bool{}
	for _, f := range fcs {
		cross := f.CrossesWarningAt
		if cross == nil {
			cross = f.CrossesFaultAt
		}
		if cross == nil || cross.Sub(now) > predictionHorizon || f.Confidence < minConfidence {
			continue
		}
		kind := predictionKind[f.Metric]
		key := kind + "\x00" + f.NodeID
		seen[key] = true
		due := actBy(*cross, now, leadDays[kind])
		severity := "warning"
		if f.CrossesFaultAt != nil && f.CrossesFaultAt.Sub(now) <= 14*24*time.Hour {
			severity = "fault"
		}
		p, ok := active[key]
		if !ok {
			id := api.NewID("pr")
			p = Prediction{ID: id, Name: resname.MustBuild("twin_prediction", id), NodeID: f.NodeID, Kind: kind, State: PredOpen, CreatedAt: now}
		}
		p.ForecastID, p.Station, p.Severity, p.CrossesAt, p.Due, p.Confidence = f.ID, f.Station, severity, *cross, due, f.Confidence
		p.Suggested = suggestedTask(kind, due.Sub(now))
		if err := s.Store.PutPrediction(ctx, p); err != nil {
			return err
		}
	}
	var done map[string]bool
	for key, p := range active {
		closeIt := false
		switch {
		case p.State == PredPlanned && p.TaskID != "":
			if done == nil {
				done = s.finishedTasks(ctx)
			}
			closeIt = done[p.TaskID]
		case p.State == PredOpen && !seen[key]:
			closeIt = true
		}
		if closeIt {
			_, err := s.Store.UpdatePrediction(ctx, p.ID, func(x *Prediction) error {
				x.State, x.ClosedAt = PredClosed, now.Format(time.RFC3339)
				return nil
			})
			if err != nil {
				return err
			}
			slog.Info("twin: prediction closed", "audit", true, "name", p.Name, "by", "service:twin", "was", p.State)
		}
	}
	return nil
}

// finishedTasks are the Planner tasks that are done or cancelled. Nil when the Planner did not answer, so nothing
// closes on a guess.
func (s *Service) finishedTasks(ctx context.Context) map[string]bool {
	tasks, err := s.Sources.Tasks(ctx)
	if err != nil {
		slog.Warn("twin: Planner tasks not read; planned predictions stay planned", "err", err)
		return map[string]bool{}
	}
	out := map[string]bool{}
	for _, t := range tasks {
		if t.Status == "done" || t.Status == "cancelled" {
			out[t.ID] = true
		}
	}
	return out
}

// RunForecastJobs refits every interval while this replica leads.
func (s *Service) RunForecastJobs(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if s.leader() {
			if err := s.RunForecasts(ctx); err != nil && ctx.Err() == nil {
				slog.Error("twin: forecasts failed", "err", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (s *Service) visibleForecasts(ctx context.Context, v view) ([]Forecast, error) {
	fcs, err := s.Store.Forecasts(ctx)
	if err != nil {
		return nil, err
	}
	g := s.current().Graph
	out := []Forecast{}
	for _, f := range fcs {
		if v.nodeID(g, f.NodeID) && (f.Station == "" || v.nodeID(g, f.Station)) {
			out = append(out, f)
		}
	}
	return out, nil
}

func (s *Service) visiblePredictions(ctx context.Context, v view) ([]Prediction, error) {
	ps, err := s.Store.Predictions(ctx)
	if err != nil {
		return nil, err
	}
	g := s.current().Graph
	out := []Prediction{}
	for _, p := range ps {
		if v.nodeID(g, p.NodeID) && (p.Station == "" || v.nodeID(g, p.Station)) {
			out = append(out, p)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].Due.Equal(out[j].Due) {
			return out[i].Due.Before(out[j].Due)
		}
		return out[i].ID < out[j].ID
	})
	return out, nil
}

func (s *Service) listForecasts(c *call) (int, any, error) {
	fcs, err := s.visibleForecasts(c.ctx(), c.view)
	if err != nil {
		return 0, nil, err
	}
	q := c.r.URL.Query()
	node, station := q.Get("node"), q.Get("station")
	out := []Forecast{}
	for _, f := range fcs {
		if (node == "" || f.NodeID == node) && (station == "" || f.Station == station) {
			out = append(out, f)
		}
	}
	return 200, map[string]any{"forecasts": out}, nil
}

func (s *Service) listPredictions(c *call) (int, any, error) {
	q := c.r.URL.Query()
	state, station := q.Get("state"), q.Get("station")
	if state != "" && state != PredOpen && state != PredPlanned && state != PredDismissed && state != PredClosed {
		return 0, nil, fail(400, "state must be one of open, planned, dismissed, closed")
	}
	ps, err := s.visiblePredictions(c.ctx(), c.view)
	if err != nil {
		return 0, nil, err
	}
	out := []Prediction{}
	for _, p := range ps {
		if state == "" && p.State == PredClosed || state != "" && p.State != state {
			continue
		}
		if station != "" && p.Station != station && p.NodeID != station {
			continue
		}
		out = append(out, p)
	}
	return 200, map[string]any{"predictions": out}, nil
}

func (s *Service) onePrediction(c *call) (Prediction, error) {
	ps, err := s.visiblePredictions(c.ctx(), c.view)
	if err != nil {
		return Prediction{}, err
	}
	id := c.r.PathValue("id")
	for _, p := range ps {
		if p.ID == id {
			return p, nil
		}
	}
	return Prediction{}, fail(404, "no such prediction")
}

func (s *Service) getPrediction(c *call) (int, any, error) {
	p, err := s.onePrediction(c)
	return 200, p, err
}

func (s *Service) updatePrediction(c *call, fn func(p *Prediction) error) (int, any, error) {
	p, err := s.Store.UpdatePrediction(c.ctx(), c.r.PathValue("id"), fn)
	if errors.Is(err, errNotFound) {
		return 0, nil, fail(404, "no such prediction")
	}
	return 200, p, err
}

func (s *Service) dismissPrediction(c *call) (int, any, error) {
	var b struct {
		Reason any `json:"reason"`
	}
	if err := c.decode(&b); err != nil {
		return 0, nil, err
	}
	reason, _ := b.Reason.(string)
	reason = strings.TrimSpace(reason)
	status, p, err := s.updatePrediction(c, func(p *Prediction) error {
		switch p.State {
		case PredPlanned:
			return fail(409, "a planned prediction has a Planner task; close the task instead")
		case PredDismissed:
			return fail(409, "already dismissed")
		case PredClosed:
			return fail(409, "the prediction is closed")
		}
		if reason == "" {
			return fail(400, "reason is required")
		}
		if len([]rune(reason)) > 500 {
			return fail(400, "reason is at most 500 characters")
		}
		p.State, p.DismissedReason, p.DismissedBy, p.DismissedAt = PredDismissed, reason, c.actor(), s.now().Format(time.RFC3339)
		return nil
	})
	if err == nil {
		c.audit("prediction dismissed", p.(Prediction).Name, "reason", reason)
	}
	return status, p, err
}

func (s *Service) restorePrediction(c *call) (int, any, error) {
	status, p, err := s.updatePrediction(c, func(p *Prediction) error {
		if p.State != PredDismissed {
			return fail(409, "only a dismissed prediction can be restored")
		}
		p.State, p.DismissedReason, p.DismissedBy, p.DismissedAt = PredOpen, "", "", ""
		return nil
	})
	if err == nil {
		c.audit("prediction restored", p.(Prediction).Name)
	}
	return status, p, err
}

func (s *Service) recordTask(c *call) (int, any, error) {
	var b struct {
		TaskID   any `json:"task_id"`
		TaskName any `json:"task_name"`
	}
	if err := c.decode(&b); err != nil {
		return 0, nil, err
	}
	taskID, _ := b.TaskID.(string)
	taskName, _ := b.TaskName.(string)
	taskID = strings.TrimSpace(taskID)
	status, p, err := s.updatePrediction(c, func(p *Prediction) error {
		if taskID == "" {
			return fail(400, "task_id is required")
		}
		if p.State == PredPlanned || p.TaskID != "" {
			return fail(409, "a Planner task is already recorded for this prediction")
		}
		if p.State == PredClosed {
			return fail(409, "the prediction is closed")
		}
		p.State, p.TaskID, p.TaskName = PredPlanned, taskID, taskName
		p.DismissedReason, p.DismissedBy, p.DismissedAt = "", "", ""
		return nil
	})
	if err == nil {
		c.audit("prediction planned", p.(Prediction).Name, "task", taskID)
	}
	return status, p, err
}
