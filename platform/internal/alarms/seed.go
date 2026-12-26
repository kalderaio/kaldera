package alarms

import (
	"context"
	"encoding/json"
	"io"
	"sort"
	"strings"
	"time"
)

// SeedPeople reads the people for the sample rota from an IAM user list ({"users": [{email, display_name}]}),
// leaving out disabled accounts and guests.
func SeedPeople(r io.Reader) ([]Member, error) {
	var in struct {
		Users []struct {
			Email       string `json:"email"`
			DisplayName string `json:"display_name"`
			Disabled    bool   `json:"disabled"`
		} `json:"users"`
	}
	if err := json.NewDecoder(r).Decode(&in); err != nil {
		return nil, err
	}
	var out []Member
	for _, u := range in.Users {
		e := strings.ToLower(strings.TrimSpace(u.Email))
		if u.Disabled || !strings.Contains(e, "@") || strings.HasPrefix(e, "guest@") {
			continue
		}
		name := u.DisplayName
		if name == "" {
			name = e
		}
		out = append(out, Member{Email: e, DisplayName: name})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Email < out[j].Email })
	return out, nil
}

// Seed writes two sample teams with short escalation timers and routing rules, when there are no teams yet.
func (s *Service) Seed(ctx context.Context, people []Member) (int, error) {
	if len(people) == 0 {
		return 0, nil
	}
	now := s.now()
	anchor := now.Truncate(24 * time.Hour)
	n := 0
	err := s.Store.Write(ctx, func(t tx) error {
		if len(allTeams(t)) > 0 {
			return nil
		}
		emails := func(ms []Member) []string {
			var out []string
			for _, m := range ms {
				out = append(out, m.Email)
			}
			return out
		}
		duty := people
		if len(duty) > 4 {
			duty = duty[:4]
		}
		ops := people[:min(2, len(people))]
		teams := []Team{
			{ID: "tm-duty", DisplayName: "Duty seismology (sample)", Description: "Sample team: the duty seismologist on 12-hour shifts.",
				Members: duty, Head: duty[0].Email, Rotation: Rotation{Anchor: anchor, ShiftHours: 12, Order: emails(duty)},
				Escalation: []Level{{0, "primary"}, {2, "secondary"}, {5, "head"}}, Channels: []string{"email", "sms"}},
			{ID: "tm-platform", DisplayName: "Platform operations (sample)", Description: "Sample team: platform and field infrastructure on daily shifts.",
				Members: ops, Head: ops[0].Email, Rotation: Rotation{Anchor: anchor, ShiftHours: 24, Order: emails(ops)},
				Escalation: []Level{{0, "primary"}, {3, "secondary"}, {8, "head"}}, Channels: []string{"email"}},
		}
		for i := range teams {
			teams[i].UpdatedAt, teams[i].UpdatedBy = now, "seed"
			t.put(kTeams, teams[i].ID, &teams[i])
			n++
		}
		rules := []Rule{
			{ID: "ru-hazard", DisplayName: "Hazards to the duty seismologist", Order: 10, Sources: []string{"events", "lahar", "aviation", "gas"}, MinSeverity: "medium", TeamID: "tm-duty", Notify: true},
			{ID: "ru-people", DisplayName: "Alarms people raise", Order: 20, Sources: []string{"manual", "signal"}, MinSeverity: "low", TeamID: "tm-duty", Notify: true},
			{ID: "ru-platform", DisplayName: "Platform health", Order: 30, Sources: []string{"health", "drill"}, MinSeverity: "medium", TeamID: "tm-platform", Notify: true},
			{ID: "ru-forecasts", DisplayName: "Station forecasts (no page)", Order: 40, Sources: []string{"twin"}, MinSeverity: "low", TeamID: "tm-platform", Notify: false},
			{ID: "ru-rest", DisplayName: "Everything else (no page)", Order: 100, MinSeverity: "low", TeamID: "tm-duty", Notify: false},
		}
		for i := range rules {
			rules[i].Enabled, rules[i].UpdatedAt, rules[i].UpdatedBy = true, now, "seed"
			t.put(kRules, rules[i].ID, &rules[i])
			n++
		}
		return nil
	})
	return n, err
}
