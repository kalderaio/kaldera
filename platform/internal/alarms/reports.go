package alarms

import (
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
)

// standingAfter: an alarm open longer than this is a standing alarm.
const standingAfter = 24 * time.Hour

// chatterRaises: an alarm raised this many times within the report's window is chattering.
const chatterRaises = 3

func (s *Service) reportRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/summary", pRead, func(c *call) {
		type duty struct {
			TeamID      string   `json:"team_id"`
			DisplayName string   `json:"display_name"`
			OnDuty      Duty     `json:"on_duty"`
			Next        *Handoff `json:"next_handover"`
			Members     []Member `json:"members"`
		}
		out := struct {
			Active      map[string]int `json:"active"`
			Unacked     int            `json:"unacknowledged"`
			Acked       int            `json:"acknowledged"`
			Shelved     int            `json:"shelved"`
			Standing    int            `json:"standing"`
			Unrouted    int            `json:"unrouted"`
			Mine        int            `json:"mine"`
			BySource    map[string]int `json:"by_source"`
			BySubject   map[string]int `json:"by_subject_kind"`
			RaisedToday int            `json:"raised_24h"`
			Duty        []duty         `json:"duty"`
			Sources     []SourceStatus `json:"sources"`
		}{Active: map[string]int{}, BySource: map[string]int{}, BySubject: map[string]int{}, Duty: []duty{}}
		for _, sev := range severities {
			out.Active[sev] = 0
		}
		c.read(func(t tx) {
			for _, a := range allAlarms(t) {
				if a.RaisedAt.After(c.Now.Add(-24 * time.Hour)) {
					out.RaisedToday++
				}
				if !a.Open() {
					continue
				}
				if a.shelved(c.Now) {
					out.Shelved++
					continue
				}
				out.Active[a.Severity]++
				out.BySource[a.Source]++
				out.BySubject[a.Subject.Kind]++
				if a.State == "raised" {
					out.Unacked++
				} else {
					out.Acked++
				}
				if c.Now.Sub(a.RaisedAt) > standingAfter {
					out.Standing++
				}
				if a.TeamID == "" {
					out.Unrouted++
				}
				if concerns(&a, c.Actor) {
					out.Mine++
				}
			}
			for _, tm := range allTeams(t) {
				ovs := teamOverrides(t, tm.ID)
				out.Duty = append(out.Duty, duty{TeamID: tm.ID, DisplayName: tm.DisplayName, OnDuty: dutyAt(&tm, ovs, c.Now), Next: nextHandoff(&tm, ovs, c.Now), Members: nz(tm.Members)})
			}
			out.Sources = sourceStatuses(t)
		})
		c.Reply(200, out)
	})
	s.handle(mux, "GET /v1/sources", pRead, func(c *call) {
		var out []SourceStatus
		c.read(func(t tx) { out = sourceStatuses(t) })
		c.Reply(200, map[string]any{"sources": out})
	})
	s.handle(mux, "GET /v1/analytics", pRead, func(c *call) {
		days := 7
		if v := c.Query("days"); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 1 || n > 30 {
				api.BadField("days", "days must be from 1 to 30")
			}
			days = n
		}
		c.Reply(200, s.analytics(c, days))
	})
}

func sourceStatuses(t tx) []SourceStatus {
	out := []SourceStatus{}
	for _, src := range sourceKinds {
		var st SourceStatus
		if t.Get(kState, "source."+src, &st) {
			out = append(out, st)
		}
	}
	return out
}

type hourCount struct {
	Hour  time.Time      `json:"hour"`
	Count int            `json:"count"`
	BySev map[string]int `json:"by_severity"`
}

type chatter struct {
	AlarmID  string    `json:"alarm_id"`
	Key      string    `json:"dedup_key"`
	Title    string    `json:"title"`
	Source   string    `json:"source"`
	Subject  Subject   `json:"subject"`
	Severity string    `json:"severity"`
	Raises   int       `json:"raises"`
	Flaps    int       `json:"flaps"`
	Last     time.Time `json:"last"`
}

type standing struct {
	AlarmID  string    `json:"alarm_id"`
	Title    string    `json:"title"`
	Source   string    `json:"source"`
	Subject  Subject   `json:"subject"`
	Severity string    `json:"severity"`
	State    string    `json:"state"`
	RaisedAt time.Time `json:"raised_at"`
	Hours    float64   `json:"hours"`
	Shelved  bool      `json:"shelved"`
}

// analytics follows EEMUA 191's alarm-system measures: raises per hour against the manageable rate, floods,
// the most frequent (chattering) alarms, standing alarms, and how fast people acknowledge.
func (s *Service) analytics(c *call, days int) any {
	from := c.Now.Truncate(time.Hour).Add(-time.Duration(days*24-1) * time.Hour)
	hours := make([]hourCount, days*24)
	for i := range hours {
		hours[i] = hourCount{Hour: from.Add(time.Duration(i) * time.Hour), BySev: map[string]int{}}
	}
	byKey := map[string]*chatter{}
	standings := []standing{}
	bySource := map[string]int{}
	var ackMins []float64
	total := 0
	c.read(func(t tx) {
		for _, a := range allAlarms(t) {
			for _, e := range a.Timeline {
				if (e.Kind != "raised" && e.Kind != "reraised") || e.At.Before(from) {
					continue
				}
				i := int(e.At.Sub(from) / time.Hour)
				if i < 0 || i >= len(hours) {
					continue
				}
				sev := e.Severity
				if sev == "" {
					sev = a.Severity
				}
				hours[i].Count++
				hours[i].BySev[sev]++
				total++
				bySource[a.Source]++
				ch := byKey[a.Key]
				if ch == nil {
					ch = &chatter{AlarmID: a.ID, Key: a.Key, Title: a.Title, Source: a.Source, Subject: a.Subject, Severity: a.Severity}
					byKey[a.Key] = ch
				}
				ch.Raises++
				ch.Flaps += boolInt(e.Kind == "reraised")
				if e.At.After(ch.Last) {
					ch.Last, ch.AlarmID, ch.Title = e.At, a.ID, a.Title
				}
			}
			if a.AckedAt != nil && !a.RaisedAt.Before(from) {
				ackMins = append(ackMins, a.AckedAt.Sub(a.RaisedAt).Minutes())
			}
			if a.Open() && c.Now.Sub(a.RaisedAt) > standingAfter {
				standings = append(standings, standing{AlarmID: a.ID, Title: a.Title, Source: a.Source, Subject: a.Subject, Severity: a.Severity, State: a.State,
					RaisedAt: a.RaisedAt, Hours: round1(c.Now.Sub(a.RaisedAt).Hours()), Shelved: a.shelved(c.Now)})
			}
		}
	})
	chattering := []chatter{}
	for _, ch := range byKey {
		if ch.Raises >= chatterRaises {
			chattering = append(chattering, *ch)
		}
	}
	sort.Slice(chattering, func(i, j int) bool {
		if chattering[i].Raises != chattering[j].Raises {
			return chattering[i].Raises > chattering[j].Raises
		}
		return chattering[i].Last.After(chattering[j].Last)
	})
	if len(chattering) > 10 {
		chattering = chattering[:10]
	}
	sort.Slice(standings, func(i, j int) bool { return standings[i].RaisedAt.Before(standings[j].RaisedAt) })
	peak, floods := 0, 0
	for _, h := range hours {
		peak = max(peak, h.Count)
		if h.Count > 10 {
			floods++
		}
	}
	var mtta *float64
	within := 0
	if len(ackMins) > 0 {
		sum := 0.0
		for _, m := range ackMins {
			sum += m
			within += boolInt(m <= 10)
		}
		mtta = ptr(round1(sum / float64(len(ackMins))))
	}
	return map[string]any{
		"from": from, "to": c.Now, "days": days, "hours": hours, "total": total,
		"per_hour": round1(float64(total) / float64(days*24)), "peak_hour": peak, "flood_hours": floods,
		"chattering": chattering, "standing": standings, "by_source": bySource,
		"acknowledged": len(ackMins), "acknowledged_within_10m": within, "mean_minutes_to_acknowledge": mtta,
		"benchmarks": map[string]any{"manageable_per_hour": 6, "flood_per_hour": 10, "chatter_raises": chatterRaises, "standing_hours": standingAfter.Hours()},
	}
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func round1(f float64) float64 { return float64(int(f*10+0.5)) / 10 }
