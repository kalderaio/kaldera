package planner

import (
	"context"
	"fmt"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

// The demo's work plan: the demo sign-ins and a few fictional colleagues, a survey campaign under way, plans in
// each state with pages, everyday tasks, and maintenance of the demo registry's stations, posts and equipment.
const (
	seedAdmin      = "admin@kaldera.local"
	seedAnalyst    = "analyst@kaldera.local"
	seedViewer     = "viewer@kaldera.local"
	seedIntern     = "intern@kaldera.local"
	seedResearcher = "researcher@partner.example"
	seedAyu        = "ayu.lestari@example.org"
	seedBima       = "bima.santoso@example.org"
	seedCitra      = "citra.wulandari@example.org"
	seedDimas      = "dimas.pratama@example.org"
	seedEka        = "eka.putri@example.org"
	seedFajar      = "fajar.nugroho@example.org"
)

type seeder struct {
	t     tx
	today string
	loc   *time.Location
	seq   int
	added int
	tasks []*Task
}

func (s *seeder) id(prefix string) string {
	s.seq++
	return fmt.Sprintf("%s-seed%04d", prefix, s.seq)
}

func (s *seeder) d(n int) string { return addDays(s.today, n) }

func (s *seeder) at(day string, hour int) time.Time {
	t := parseDay(day)
	return time.Date(t.Year(), t.Month(), t.Day(), hour, 0, 0, 0, s.loc).UTC()
}

// put writes an object the first time the seed runs; later runs leave it as people changed it.
func (s *seeder) put(k docstore.Kind, id string, v any) {
	var existing map[string]any
	if s.t.Get(k, id, &existing) {
		return
	}
	s.t.Put(k, id, v)
	s.added++
}

// Seed writes the demo's work plan, with dates around today. It is idempotent: what exists is kept.
func (s *Service) Seed(ctx context.Context) (int, error) {
	loc := s.Location
	if loc == nil {
		loc = time.UTC
	}
	sd := &seeder{today: s.today(), loc: loc}
	err := s.Store.Write(ctx, func(t tx) error {
		sd.t = t
		sd.run()
		return nil
	})
	return sd.added, err
}

func (s *seeder) person(email, name, team, title string, capacity float64, absences ...Absence) {
	s.put(kPeople, email, &Person{Email: email, DisplayName: name, Team: team, Title: title, CapacityHours: capacity, Absences: append([]Absence{}, absences...)})
}

func (s *seeder) absence(kind string, from, to int, note string) Absence {
	return Absence{ID: s.id("abs"), Kind: kind, From: s.d(from), To: s.d(to), Note: note}
}

func (s *seeder) task(x Task) *Task {
	if x.ID == "" {
		x.ID = s.id("t")
	}
	anchor := s.today
	if x.Start != nil {
		anchor = *x.Start
	} else if x.Due != nil {
		anchor = *x.Due
	}
	created := x.CreatedAt
	if created.IsZero() {
		day := addDays(anchor, -(6 + len(s.tasks)%9))
		if day >= s.today {
			day = s.d(-1)
		}
		created = s.at(day, 9)
	}
	x.CreatedAt, x.UpdatedAt = created, created
	if x.CreatedBy == "" {
		x.CreatedBy = seedAdmin
	}
	if x.Kind == "" {
		x.Kind = "task"
	}
	if x.Status == "" {
		x.Status = "todo"
	}
	if x.Priority == "" {
		x.Priority = "normal"
	}
	for _, p := range []*[]string{&x.Assignees, &x.Watchers, &x.Stations, &x.Sites, &x.Assets, &x.DependsOn} {
		if *p == nil {
			*p = []string{}
		}
	}
	x.Watchers = union(x.Watchers, x.Assignees)
	if x.TimeEntries == nil {
		x.TimeEntries = []TimeEntry{}
	}
	for _, e := range x.TimeEntries {
		x.LoggedHours += e.Hours
	}
	if x.Checklist == nil {
		x.Checklist = []ChecklistItem{}
	}
	if x.Links == nil {
		x.Links = []Link{}
	}
	if x.Comments == nil {
		x.Comments = []Comment{}
	}
	x.Activity = append([]Activity{{ID: s.id("a"), At: created, By: x.CreatedBy, Kind: "created"}}, x.Activity...)
	if x.Status == "done" && x.CompletedAt == nil {
		if x.Due != nil {
			x.CompletedAt = ptr(*x.Due)
		} else {
			x.CompletedAt = ptr(s.today)
		}
		x.Activity = append(x.Activity, Activity{ID: s.id("a"), At: s.at(*x.CompletedAt, 15), By: x.CreatedBy, Kind: "status", From: "in_progress", To: "done"})
	}
	s.tasks = append(s.tasks, &x)
	s.put(kTasks, x.ID, &x)
	return &x
}

func (s *seeder) work(by, day string, hours float64, note string) TimeEntry {
	return TimeEntry{ID: s.id("te"), By: by, At: s.at(day, 16), Day: day, Hours: hours, Note: note}
}

func (s *seeder) items(texts ...any) []ChecklistItem {
	var out []ChecklistItem
	for i := 0; i+1 < len(texts); i += 2 {
		out = append(out, ChecklistItem{ID: s.id("ci"), Text: texts[i].(string), Done: texts[i+1].(bool)})
	}
	return out
}

func (s *seeder) review(by, day, action, from, to, comment string) Review {
	return Review{ID: s.id("rv"), At: s.at(day, 10), By: by, Action: action, From: from, To: to, Comment: comment}
}

func (s *seeder) eq(item string, quantity int, packed bool) Equipment {
	return Equipment{ID: s.id("eq"), Item: item, Quantity: quantity, Packed: packed}
}

func (s *seeder) risk(title string, likelihood, impact int, mitigation, owner, status string) Risk {
	return Risk{ID: s.id("r"), Title: title, Likelihood: likelihood, Impact: impact, Mitigation: mitigation, Owner: owner, Status: status}
}

func (s *seeder) plan(p Plan) {
	for _, l := range []*[]string{&p.Stations} {
		if *l == nil {
			*l = []string{}
		}
	}
	if p.Team == nil {
		p.Team = []TeamMember{}
	}
	if p.Equipment == nil {
		p.Equipment = []Equipment{}
	}
	if p.Risks == nil {
		p.Risks = []Risk{}
	}
	if p.Reviews == nil {
		p.Reviews = []Review{}
	}
	p.UpdatedAt = s.at(s.d(-1), 11)
	s.put(kPlans, p.ID, &p)
}

func (s *seeder) doc(planID, id, title, by string, daysAgo int, body string, pinned bool) {
	at := s.at(s.d(-daysAgo), 11)
	s.put(kDocs, id, &Doc{ID: id, PlanID: planID, Title: title, Body: body, Version: 1, Pinned: pinned, Revisions: []DocRevision{},
		CreatedAt: at, CreatedBy: by, UpdatedAt: at, UpdatedBy: by})
}

type schedSeed struct {
	id, station, site, asset, title string
	every                           int
	unit                            string
	ago                             int // days since the last visit; -1 for never
	assignee                        string
	checklist                       []string
	hours                           float64
	lateEvery, autoOpen             int
	workType                        string
}

func (s *seeder) schedule(x schedSeed) {
	if x.lateEvery == 0 {
		x.lateEvery = 4
	}
	sch := &Schedule{ID: x.id, Station: x.station, SiteID: x.site, AssetID: x.asset, Title: x.title, Every: x.every, Unit: x.unit, Checklist: x.checklist,
		DefaultAssignee: x.assignee, EstimateHours: x.hours, AutoOpenDays: x.autoOpen, WorkType: x.workType, Log: []MaintenanceLog{},
		CreatedAt: s.at(s.d(-400), 9)}
	if sch.WorkType == "" {
		sch.WorkType = "inspection"
	}
	if x.ago >= 0 {
		last := s.d(-x.ago)
		sch.LastDone = &last
		day := last
		for k := 0; k < 14; k++ {
			prev := addInterval(day, -x.every, x.unit)
			if prev < s.d(-400) {
				break
			}
			late := k%x.lateEvery == 1
			due := addDays(day, 2)
			notes := ""
			if late {
				due, notes = addDays(day, -6), "Visit postponed: access road closed."
			}
			results := make([]VisitResult, len(x.checklist))
			for i, c := range x.checklist {
				results[i] = VisitResult{Text: c, OK: !(late && i == 0)}
			}
			sch.Log = append(sch.Log, MaintenanceLog{ID: s.id("ml"), Day: day, By: x.assignee, At: s.at(day, 14), Notes: notes, Due: ptr(due),
				OnTime: day <= due, Results: results, Registry: "skipped"})
			day = prev
		}
		sch.UpdatedAt = s.at(last, 14)
	} else {
		sch.UpdatedAt = s.at(s.d(-30), 9)
	}
	s.put(kSchedules, sch.ID, sch)
}

func (s *seeder) run() {
	d := s.d
	s.person(seedAdmin, "Admin", "Instrumentation", "Head of instrumentation", 32)
	s.person(seedAnalyst, "Ana Analyst", "Seismology", "Seismic analyst", 40)
	s.person(seedViewer, "Vera Viewer", "Management", "Observer", 0)
	s.person(seedIntern, "Ivan Intern", "Geodesy", "Intern", 24, s.absence("training", 8, 9, "Field safety course"))
	s.person(seedResearcher, "Rafa Researcher", "Partners", "Visiting researcher", 16)
	s.person(seedAyu, "Ayu Lestari", "Geodesy", "Geodetic surveyor", 40, s.absence("field", 14, 20, "EDM remeasurement"))
	s.person(seedBima, "Bima Santoso", "Instrumentation", "Field technician", 40, s.absence("leave", 3, 7, "Annual leave"))
	s.person(seedCitra, "Citra Wulandari", "Geochemistry", "Head of geochemistry", 36, s.absence("training", -2, 1, "Lab safety course"))
	s.person(seedDimas, "Dimas Pratama", "Geology", "Field geologist", 40)
	s.person(seedEka, "Eka Putri", "Geodesy", "Deformation specialist", 40)
	s.person(seedFajar, "Fajar Nugroho", "Instrumentation", "Technician and driver", 40)

	// The summit GNSS campaign, under way.
	gnss := "plan-gnss-summit"
	prep := s.task(Task{ID: "t-seed-gnss-prep", Title: "Check and charge campaign receivers", Status: "done", Priority: "high", Assignees: []string{seedFajar},
		Start: ptr(d(-9)), Due: ptr(d(-7)), PlanID: gnss, EstimateHours: 6, TimeEntries: []TimeEntry{s.work(seedFajar, d(-8), 5, "")}})
	permit := s.task(Task{ID: "t-seed-gnss-permit", Title: "Confirm access permits with the park office", Kind: "admin", Status: "done", Assignees: []string{seedAdmin},
		Start: ptr(d(-9)), Due: ptr(d(-6)), PlanID: gnss, EstimateHours: 2, TimeEntries: []TimeEntry{s.work(seedAdmin, d(-7), 1.5, "")}})
	occ1 := s.task(Task{ID: "t-seed-gnss-bm1", Title: "Occupy benchmark BM-W1 near ST01", Kind: "field_survey", Status: "done", Assignees: []string{seedAyu, seedEka},
		Start: ptr(d(-5)), Due: ptr(d(-4)), Stations: []string{"ST01"}, Sites: []string{"site-st01"}, PlanID: gnss, DependsOn: []string{prep.ID, permit.ID}, EstimateHours: 16,
		TimeEntries: []TimeEntry{s.work(seedAyu, d(-5), 8, ""), s.work(seedEka, d(-4), 8, "")}})
	occ2 := s.task(Task{ID: "t-seed-gnss-bm2", Title: "Occupy benchmark BM-E2 near ST02", Kind: "field_survey", Status: "in_progress", Priority: "high",
		Assignees: []string{seedAyu, seedEka}, Start: ptr(d(-2)), Due: ptr(d(0)), Stations: []string{"ST02"}, PlanID: gnss, DependsOn: []string{occ1.ID}, EstimateHours: 16,
		TimeEntries: []TimeEntry{s.work(seedAyu, d(-1), 8, "")},
		Checklist:   s.items("Session 1 (8 h)", true, "Session 2 (8 h)", false, "Antenna height measured three times", true),
		Comments: []Comment{{ID: s.id("c"), By: seedEka, At: s.at(d(-1), 17), Body: "First session logged cleanly. @ayu.lestari can you bring the spare tribrach tomorrow?",
			Mentions: []string{seedAyu}}}})
	occ3 := s.task(Task{ID: "t-seed-gnss-bm3", Title: "Occupy benchmark BM-S3 near ST03", Kind: "field_survey", Assignees: []string{seedEka, seedIntern},
		Start: ptr(d(1)), Due: ptr(d(3)), Stations: []string{"ST03"}, PlanID: gnss, DependsOn: []string{occ2.ID}, EstimateHours: 16})
	occ4 := s.task(Task{ID: "t-seed-gnss-bm4", Title: "Occupy benchmark BM-N4 near ST04", Kind: "field_survey", Status: "blocked", Priority: "high", Assignees: []string{seedAyu},
		Start: ptr(d(2)), Due: ptr(d(4)), Stations: []string{"ST04"}, PlanID: gnss, DependsOn: []string{occ2.ID}, EstimateHours: 16,
		BlockedReason: "Northern access track closed after the landslide; waiting for the district to clear it."})
	proc := s.task(Task{ID: "t-seed-gnss-process", Title: "Process baselines against the reference station", Kind: "data_processing", Assignees: []string{seedEka},
		Start: ptr(d(5)), Due: ptr(d(8)), PlanID: gnss, DependsOn: []string{occ3.ID, occ4.ID}, EstimateHours: 16})
	s.task(Task{ID: "t-seed-gnss-report", Title: "Campaign report", Kind: "admin", Assignees: []string{seedAdmin}, Due: ptr(d(9)), PlanID: gnss, DependsOn: []string{proc.ID},
		EstimateHours: 4, Milestone: true, Watchers: []string{seedCitra}})

	// The approved quarterly service; its comparison with the campaign waits on the campaign's processing.
	svc := "plan-station-service"
	spares := s.task(Task{ID: "t-seed-svc-spares", Title: "Pack spares and consumables", Assignees: []string{seedBima}, Start: ptr(d(5)), Due: ptr(d(5)), PlanID: svc, EstimateHours: 3})
	visit := s.task(Task{ID: "t-seed-svc-visit", Title: "Service stations ST01–ST06", Kind: "maintenance", Assignees: []string{seedBima, seedFajar}, Start: ptr(d(6)), Due: ptr(d(12)),
		PlanID: svc, DependsOn: []string{spares.ID}, EstimateHours: 40, Stations: []string{"ST01", "ST02", "ST03", "ST04", "ST05", "ST06"}})
	check := s.task(Task{ID: "t-seed-svc-check", Title: "Check data completeness after the visits", Kind: "data_processing", Assignees: []string{seedAnalyst},
		Start: ptr(d(12)), Due: ptr(d(14)), PlanID: svc, DependsOn: []string{visit.ID, proc.ID}, EstimateHours: 4})
	s.task(Task{ID: "t-seed-svc-done", Title: "Service round complete", Kind: "admin", Assignees: []string{seedAdmin}, Due: ptr(d(15)), PlanID: svc, DependsOn: []string{check.ID},
		Milestone: true, EstimateHours: 1})

	// The finished geology mapping.
	geo := "plan-geology-lava"
	s.task(Task{ID: "t-seed-geo-map", Title: "Map the new lava deposit margins", Kind: "field_survey", Status: "done", Assignees: []string{seedDimas}, Start: ptr(d(-60)),
		Due: ptr(d(-50)), PlanID: geo, EstimateHours: 40, TimeEntries: []TimeEntry{s.work(seedDimas, d(-55), 38, "")}, CreatedAt: s.at(d(-70), 9), CompletedAt: ptr(d(-51))})
	s.task(Task{ID: "t-seed-geo-digitise", Title: "Digitise the map and publish the layer", Kind: "data_processing", Status: "done", Assignees: []string{seedDimas, seedIntern},
		Start: ptr(d(-49)), Due: ptr(d(-42)), PlanID: geo, EstimateHours: 12, TimeEntries: []TimeEntry{s.work(seedIntern, d(-45), 10, "")}, CreatedAt: s.at(d(-70), 9),
		CompletedAt: ptr(d(-43))})

	// Everyday work.
	radio := s.task(Task{ID: "t-seed-radio-st05", Title: "Install new radio at ST05", Kind: "installation", Status: "in_progress", Priority: "high",
		Assignees: []string{seedAdmin, seedFajar}, Watchers: []string{seedAnalyst}, Start: ptr(d(-3)), Due: ptr(d(2)), Stations: []string{"ST05"}, EstimateHours: 12,
		Description: "The old 900 MHz radio drops packets in the afternoon heat. Replace it with the new unit and re-aim the antenna towards the post.",
		Links:       []Link{{ID: s.id("l"), Title: "Radio configuration sheet", URL: "https://example.org/docs/radio-st05"}},
		TimeEntries: []TimeEntry{s.work(seedAdmin, d(-2), 3, "Bench configuration")}})
	s.task(Task{ID: "t-seed-radio-bench", Title: "Configure the radio on the bench", Status: "done", Assignees: []string{seedAdmin}, Due: ptr(d(-2)), ParentID: radio.ID,
		Stations: []string{"ST05"}, EstimateHours: 3})
	s.task(Task{ID: "t-seed-radio-mount", Title: "Mount and aim the antenna", Kind: "installation", Assignees: []string{seedFajar}, Due: ptr(d(1)), ParentID: radio.ID,
		Stations: []string{"ST05"}, EstimateHours: 4})
	s.task(Task{ID: "t-seed-radio-verify", Title: "Confirm packet loss below 1 % for a day", Kind: "inspection", Assignees: []string{seedAdmin}, Due: ptr(d(2)), ParentID: radio.ID,
		Stations: []string{"ST05"}, EstimateHours: 1})
	s.task(Task{ID: "t-seed-batt-st01", Title: "Replace battery at ST01", Kind: "repair", Priority: "urgent", Assignees: []string{seedAdmin}, Due: ptr(d(-2)),
		Stations: []string{"ST01"}, Sites: []string{"site-st01"}, Assets: []string{"ins-st01-batt"}, EstimateHours: 4,
		Description: "Battery voltage falls below 11.8 V every night."})
	s.task(Task{ID: "t-seed-completeness", Title: "Review last week's data completeness", Kind: "data_processing", Assignees: []string{seedAnalyst}, Due: ptr(d(0)),
		EstimateHours: 2, Recurrence: &Recurrence{Every: 1, Unit: "week"}})
	s.task(Task{ID: "t-seed-intern-picks", Title: "Approve intern picking exercises", Kind: "admin", Status: "in_progress", Assignees: []string{seedAnalyst}, Due: ptr(d(1)),
		EstimateHours: 3, Watchers: []string{seedIntern}})
	s.task(Task{ID: "t-seed-order", Title: "Order spare charge controllers", Kind: "admin", Status: "blocked", Priority: "high", Assignees: []string{seedAdmin}, Due: ptr(d(4)),
		EstimateHours: 1, BlockedReason: "Waiting for the supplier's quotation."})
	s.task(Task{ID: "t-seed-tilt-vault", Title: "Inspect tiltmeter vault at ST01", Kind: "inspection", Assignees: []string{seedBima}, Due: ptr(d(-1)), Stations: []string{"ST01"},
		Assets: []string{"ast-tilt-st01"}, EstimateHours: 3})
	s.task(Task{ID: "t-seed-metadata", Title: "Update station metadata after the sensor swap", Kind: "data_processing", Assignees: []string{seedAnalyst}, Due: ptr(d(3)),
		Stations: []string{"ST02"}, Assets: []string{"ins-st02-seis"}, EstimateHours: 2})
	s.task(Task{ID: "t-seed-solar-st06", Title: "Clear vegetation around the solar panels at ST06", Kind: "maintenance", Assignees: []string{seedFajar}, Due: ptr(d(6)),
		Stations: []string{"ST06"}, EstimateHours: 5})
	s.task(Task{ID: "t-seed-summary", Title: "Prepare monthly activity summary", Kind: "admin", Assignees: []string{seedAnalyst, seedCitra}, Due: ptr(d(7)), EstimateHours: 6})
	s.task(Task{ID: "t-seed-camera-alpha", Title: "Re-aim the crater camera at Alpha", Kind: "repair", Assignees: []string{seedAnalyst}, Due: ptr(d(2)),
		Sites: []string{"site-pos-alpha"}, Assets: []string{"ast-cam-alpha"}, EstimateHours: 2,
		Description: "The view drifted to the left after the last storm; the crater rim is cut off."})
	s.task(Task{ID: "t-seed-wx-bravo", Title: "Swap the rain gauge funnel at Bravo", Kind: "repair", Priority: "low", Assignees: []string{seedFajar}, Due: ptr(d(10)),
		Sites: []string{"site-pos-bravo"}, Assets: []string{"ins-bravo-wx"}, EstimateHours: 1})
	s.task(Task{ID: "t-seed-rockfall", Title: "Survey the rockfall scar on the southern flank", Kind: "field_survey", Assignees: []string{seedDimas}, Due: ptr(d(11)),
		Stations: []string{"ST03"}, EstimateHours: 10})
	s.task(Task{ID: "t-seed-lens-procedure", Title: "Write the procedure for camera lens cleaning", Kind: "admin", Priority: "low", Due: ptr(d(18)), EstimateHours: 2})
	s.task(Task{ID: "t-seed-grounding", Title: "Check lightning protection grounding", Kind: "inspection", Due: ptr(d(9)), Stations: []string{"ST01", "ST02"}, EstimateHours: 4})
	s.task(Task{ID: "t-seed-research-data", Title: "Share the swarm waveforms with the partner team", Kind: "data_processing", Assignees: []string{seedAnalyst},
		Watchers: []string{seedResearcher}, Due: ptr(d(5)), EstimateHours: 3})

	// Completed work over the last eight weeks, for the trends.
	past := []string{"Swap failed SD card", "Re-level the tiltmeter", "Clean the camera housing", "Replace solar charge controller", "Retrieve campaign data",
		"Check radio repeater", "Tighten guy wires", "Update the contact list", "Restart the digitiser", "Replace the fuse", "Upload calibration sheets", "Clean the rain gauge"}
	kinds := []string{"repair", "maintenance", "inspection", "task"}
	who := []string{seedAdmin, seedBima, seedFajar, seedAnalyst, seedEka}
	for i := range 22 {
		created := d(-56 + i*2)
		done := addDays(created, 3+i%5)
		w := who[i%5]
		s.task(Task{ID: fmt.Sprintf("t-seed-past-%02d", i), Title: past[i%len(past)], Kind: kinds[i%4], Status: "done", Assignees: []string{w},
			Due: ptr(addDays(created, 5)), CreatedAt: s.at(created, 9), CompletedAt: ptr(done), Stations: []string{fmt.Sprintf("ST0%d", i%6+1)},
			EstimateHours: float64(2 + i%4), TimeEntries: []TimeEntry{s.work(w, done, float64(2+i%3), "")}})
	}

	s.plan(Plan{ID: gnss, Title: "Summit GNSS campaign, dry season", Kind: "gnss", Status: "in_progress", Start: d(-9), End: d(9), BaselineStart: ptr(d(-11)),
		BaselineEnd: ptr(d(7)), TemplateID: "tpl-gnss-campaign",
		Objectives: "Measure the inflation of the summit since the last campaign at four benchmarks, with two 8-hour sessions each, to within 5 mm horizontally.",
		Team:       []TeamMember{{seedAdmin, "lead"}, {seedAyu, "surveyor"}, {seedEka, "surveyor"}, {seedIntern, "surveyor"}, {seedFajar, "driver"}},
		Stations:   []string{"ST01", "ST02", "ST03", "ST04"},
		Equipment: []Equipment{s.eq("Campaign GNSS receiver", 4, true), s.eq("Choke-ring antenna", 4, true), s.eq("Tripod and tribrach", 4, true),
			s.eq("12 V battery", 8, true), s.eq("Solar panel 50 W", 2, false)},
		Logistics: "Base at the western observation post. Leave at 05:00 to reach the benchmarks before the clouds. Radio check-in every two hours on the field channel.",
		Risks: []Risk{s.risk("Weather closes the access road", 3, 4, "Keep two spare days at the end of the window.", seedAyu, "open"),
			s.risk("Activity rises and the danger zone widens", 2, 5, "Follow the daily activity report; abandon benchmarks inside the zone.", seedAdmin, "open"),
			s.risk("Receiver fails in the field", 2, 3, "Carry a fifth receiver.", seedFajar, "mitigated")},
		Reviews: []Review{s.review(seedAdmin, d(-20), "submit", "draft", "proposed", ""),
			s.review(seedCitra, d(-12), "approve", "proposed", "approved", "Approved. Keep the escort informed of daily positions."),
			s.review(seedAdmin, d(-9), "start", "approved", "in_progress", "")},
		ApprovedBy: seedCitra, ApprovedAt: ptr(d(-12)), CreatedBy: seedAdmin, CreatedAt: s.at(d(-25), 9)})
	s.plan(Plan{ID: "plan-edm-south", Title: "EDM line remeasurement, southern flank", Kind: "edm", Status: "proposed", Start: d(14), End: d(20),
		Objectives: "Remeasure the six EDM lines from the southern reflector array to compare with the GNSS results.",
		Team:       []TeamMember{{seedAyu, "lead"}, {seedDimas, "surveyor"}, {seedFajar, "driver"}}, Stations: []string{"ST03", "ST05"},
		Equipment: []Equipment{s.eq("Total station", 1, false), s.eq("Reflector prism set", 6, false), s.eq("Meteorological sensor", 1, false)},
		Logistics: "Two vehicles. Night camping at the southern post.",
		Risks:     []Risk{s.risk("Reflectors damaged by ash", 3, 3, "Bring two spare prisms.", seedAyu, "open")},
		Reviews:   []Review{s.review(seedAyu, d(-1), "submit", "draft", "proposed", "Ready for review; dates fit the dry season window.")},
		CreatedBy: seedAyu, CreatedAt: s.at(d(-6), 9)})
	s.plan(Plan{ID: "plan-gas-summit", Title: "Summit fumarole gas sampling", Kind: "gas_sampling", Status: "draft", Start: d(30), End: d(34), TemplateID: "tpl-gas-sampling",
		Objectives: "Sample the three main fumaroles for CO₂/SO₂ ratio and temperature.", Team: []TeamMember{{seedCitra, "lead"}}, Stations: []string{"ST01"},
		Equipment: []Equipment{s.eq("Evacuated bottles", 12, false), s.eq("Gas masks", 4, false)},
		Risks:     []Risk{s.risk("High SO₂ concentration at the vent", 4, 4, "Masks, wind check, never alone.", seedCitra, "open")},
		CreatedBy: seedAdmin, CreatedAt: s.at(d(-3), 9)})
	s.plan(Plan{ID: svc, Title: "Quarterly station service", Kind: "other", Status: "approved", Start: d(5), End: d(15), BaselineStart: ptr(d(5)), BaselineEnd: ptr(d(15)),
		TemplateID: "tpl-station-service", Objectives: "Service every station: power, sensors, radio and site.",
		Team: []TeamMember{{seedBima, "lead"}, {seedFajar, "technician"}, {seedAdmin, "technician"}}, Stations: []string{"ST01", "ST02", "ST03", "ST04", "ST05", "ST06"},
		Equipment: []Equipment{s.eq("Spare batteries", 4, false), s.eq("Cable kit", 1, true)}, Logistics: "One vehicle; two stations a day.",
		Risks: []Risk{s.risk("Access track washed out", 2, 3, "Check with the post before leaving.", seedBima, "open")},
		Reviews: []Review{s.review(seedBima, d(-8), "submit", "draft", "proposed", ""),
			s.review(seedCitra, d(-6), "approve", "proposed", "approved", "")},
		ApprovedBy: seedCitra, ApprovedAt: ptr(d(-6)), CreatedBy: seedBima, CreatedAt: s.at(d(-10), 9)})
	s.plan(Plan{ID: geo, Title: "Mapping of new lava deposits", Kind: "geology_mapping", Status: "done", Start: d(-60), End: d(-42), BaselineStart: ptr(d(-60)),
		BaselineEnd: ptr(d(-45)), Objectives: "Map the margins and thickness of the deposits from the last lava flow.",
		Team: []TeamMember{{seedDimas, "lead"}, {seedIntern, "analyst"}}, Stations: []string{"ST03"},
		Equipment: []Equipment{s.eq("Handheld GNSS", 1, true), s.eq("Drone", 1, true)},
		Reviews: []Review{s.review(seedDimas, d(-66), "submit", "draft", "proposed", ""), s.review(seedCitra, d(-64), "approve", "proposed", "approved", ""),
			s.review(seedDimas, d(-60), "start", "approved", "in_progress", ""), s.review(seedDimas, d(-42), "complete", "in_progress", "done", "")},
		ApprovedBy: seedCitra, ApprovedAt: ptr(d(-64)), CreatedBy: seedDimas, CreatedAt: s.at(d(-70), 9)})

	s.doc(gnss, "doc-seed-gnss-brief", "Field briefing", seedAdmin, 10, `## Purpose
Remeasure the four summit benchmarks and compare with the last dry-season campaign.

## Daily routine
1. Leave the western post at **05:00**.
2. Radio check-in every two hours on the field channel.
3. Back below the 2 000 m line by 14:00 or when the clouds close in.

## Safety
- Follow the morning activity report; the danger zone decides which benchmarks we visit.
- Never alone above the tree line. @fajar.nugroho drives and keeps the vehicle ready.

## Contacts
| Role | Who |
|---|---|
| Lead | Admin |
| Surveyors | Ayu Lestari, Eka Putri, Ivan Intern |
| Driver | Fajar Nugroho |
`, true)
	s.doc(gnss, "doc-seed-gnss-day3", "Day 3 field notes", seedEka, 1, `BM-E2 first session logged cleanly (8 h 02 min, 1 Hz).

- Antenna height: 1.512 m, 1.513 m, 1.512 m.
- Light ash on the tripod in the afternoon; cleaned before the second session.

Next: second session tomorrow, then move to BM-S3 if the track is open.`, false)
	s.doc(svc, "doc-seed-svc-route", "Route and station order", seedBima, 6, `Two stations a day, west to east:

1. ST01 and ST02 (summit) — power and seismometer checks
2. ST03 and ST04 (flanks) — tiltmeter levelling at ST04
3. ST05 and ST06 (valleys) — radio at ST05, vegetation at ST06

Carry the **spare charge controller**: ST03's has logged faults twice this month.`, true)
	s.doc(geo, "doc-seed-geo-report", "Mapping report", seedDimas, 41, `The new deposits cover about **0.42 km²**, with margins up to 18 m thick at the front.

The digitised layer is published in the map service as *Lava 2026*.`, true)

	// Maintenance of the registry's places and equipment; how long ago each was done decides its state today.
	power := []string{"Battery voltage at rest above 12.4 V", "Charge controller log has no faults", "Solar panel clean and undamaged", "Terminals free of corrosion"}
	seis := []string{"Mass positions within ±20 %", "Vault dry, lid sealed", "Cable glands tight", "Timing locked (GPS)"}
	radioList := []string{"RSSI better than −75 dBm", "Antenna aligned and fixed", "Lightning arrester intact"}
	siteList := []string{"Vegetation cleared 3 m around", "Fence intact", "Signage readable"}
	for _, x := range []schedSeed{
		{id: "ms-seed-st01-power", station: "ST01", site: "site-st01", asset: "ins-st01-batt", title: "Power system check", every: 1, unit: "month", ago: 20, assignee: seedFajar, checklist: power, hours: 2, autoOpen: 7},
		{id: "ms-seed-st01-seis", station: "ST01", site: "site-st01", asset: "ins-st01-seis", title: "Seismometer and vault check", every: 3, unit: "month", ago: 40, assignee: seedBima, checklist: seis, hours: 3},
		{id: "ms-seed-st01-tilt", station: "ST01", site: "site-st01", asset: "ast-tilt-st01", title: "Tiltmeter levelling", every: 2, unit: "month", ago: 50, assignee: seedBima,
			checklist: []string{"Bubble centred", "Output within ±100 µrad", "Vault temperature logged"}, hours: 3, lateEvery: 3, workType: "calibration"},
		{id: "ms-seed-st02-power", station: "ST02", site: "site-st02", asset: "ins-st02-batt", title: "Power system check", every: 1, unit: "month", ago: 36, assignee: seedFajar, checklist: power, hours: 2},
		{id: "ms-seed-st02-seis", station: "ST02", site: "site-st02", asset: "ins-st02-seis", title: "Seismometer and vault check", every: 3, unit: "month", ago: 85, assignee: seedBima, checklist: seis, hours: 3},
		{id: "ms-seed-st03-power", station: "ST03", site: "site-st03", title: "Power system check", every: 1, unit: "month", ago: 41, assignee: seedBima, checklist: power, hours: 2, lateEvery: 2},
		{id: "ms-seed-st04-site", station: "ST04", site: "site-st04", title: "Site clearing", every: 3, unit: "month", ago: 30, assignee: seedFajar, checklist: siteList, hours: 4, workType: "cleaning"},
		{id: "ms-seed-st05-radio", station: "ST05", site: "site-st05", title: "Radio link check", every: 6, unit: "month", ago: 178, assignee: seedAdmin, checklist: radioList, hours: 2},
		{id: "ms-seed-st06-power", station: "ST06", site: "site-st06", title: "Power system check", every: 1, unit: "month", ago: 5, assignee: seedFajar, checklist: power, hours: 2},
		{id: "ms-seed-alpha-camera", site: "site-pos-alpha", asset: "ast-cam-alpha", title: "Camera lens cleaning", every: 2, unit: "week", ago: 16, assignee: seedAnalyst,
			checklist: []string{"Lens clean", "Housing sealed", "View covers the crater rim"}, hours: 1, workType: "cleaning"},
		{id: "ms-seed-bravo-weather", site: "site-pos-bravo", asset: "ins-bravo-wx", title: "Weather station check", every: 3, unit: "month", ago: -1, assignee: seedFajar,
			checklist: []string{"Rain gauge funnel clear", "Anemometer turns freely", "Logger clock correct"}, hours: 2},
		{id: "ms-seed-server-radio", site: "site-kantor-server", asset: "ast-radio-01", title: "Base radio check", every: 6, unit: "month", ago: 90, assignee: seedAdmin, checklist: radioList, hours: 1},
	} {
		s.schedule(x)
	}

	// ST03's power check is overdue and already has an open task.
	var st03 Schedule
	var existing map[string]any
	if !s.t.Get(kTasks, "t-seed-st03-power", &existing) && s.t.Get(kSchedules, "ms-seed-st03-power", &st03) && st03.OpenTaskID == "" && st03.LastDone != nil {
		task := s.task(Task{ID: "t-seed-st03-power", Title: "Power system check (ST03)", Kind: "maintenance", Priority: "high", Assignees: []string{seedBima},
			Due: ptr(addInterval(*st03.LastDone, 1, "month")), Stations: []string{"ST03"}, ScheduleID: st03.ID, EstimateHours: 2,
			Checklist: s.items(power[0], false, power[1], false, power[2], false, power[3], false)})
		st03.OpenTaskID = task.ID
		s.t.Put(kSchedules, st03.ID, &st03)
	}

	s.put(kTaskTemplates, "tt-seed-battery", &TaskTemplate{ID: "tt-seed-battery", Title: "Replace a station battery", Kind: "repair", Priority: "high",
		Description: "Swap the battery bank and log the old one's resting voltage.", Checklist: []string{"Isolate the solar panel", "Swap the battery",
			"Resting voltage above 12.4 V", "Station back online"}, EstimateHours: 3, CreatedAt: s.at(d(-30), 9), CreatedBy: seedAdmin})
	s.put(kTaskTemplates, "tt-seed-weekly-qc", &TaskTemplate{ID: "tt-seed-weekly-qc", Title: "Weekly data quality review", Kind: "data_processing",
		Priority: "normal", Description: "Gaps, timing and noise of every station over the last week.", Checklist: []string{"Gaps over 10 min explained",
			"Timing quality above 90 %", "Noise spectra within limits"}, EstimateHours: 2, Recurrence: &Recurrence{Every: 1, Unit: "week"},
		CreatedAt: s.at(d(-30), 9), CreatedBy: seedAnalyst})

	for _, v := range []*View{
		{ID: "v-seed-field-week", Owner: seedAdmin, Title: "Field work this week", Query: "kind=field_survey&kind=maintenance&due=week", Shared: true},
		{ID: "v-seed-urgent", Owner: seedAdmin, Title: "Urgent and blocked", Query: "priority=urgent&status=blocked"},
		{ID: "v-seed-mine", Owner: seedAnalyst, Title: "My open work", Query: "assignee=me&status=todo&status=in_progress&status=blocked"},
	} {
		v.CreatedAt = s.at(d(-14), 9)
		s.put(kViews, v.ID, v)
	}

	for _, n := range []Notification{
		{ID: "n-seed-1", To: seedAyu, At: s.at(d(-1), 17), Kind: "mention", By: seedEka, TaskID: occ2.ID, Title: occ2.Title},
		{ID: "n-seed-2", To: seedAdmin, At: s.at(d(-1), 10), Kind: "plan_submitted", By: seedAyu, PlanID: "plan-edm-south", Title: "EDM line remeasurement, southern flank"},
		{ID: "n-seed-3", To: seedFajar, At: s.at(d(-3), 9), Kind: "assigned", By: seedAdmin, TaskID: radio.ID, Title: radio.Title, Read: true},
		{ID: "n-seed-4", To: seedAnalyst, At: s.at(d(-2), 8), Kind: "assigned", By: seedAdmin, TaskID: "t-seed-camera-alpha", Title: "Re-aim the crater camera at Alpha"},
		{ID: "n-seed-5", To: seedFajar, At: s.at(d(-10), 11), Kind: "doc_mention", By: seedAdmin, PlanID: gnss, DocID: "doc-seed-gnss-brief", Title: "Field briefing"},
	} {
		s.put(kNotifications, n.ID, &n)
	}

	// The feed's history: what happened lately, newest last.
	for i, x := range s.tasks {
		if i%3 != 0 {
			continue
		}
		e := FeedEntry{ID: fmt.Sprintf("f-seed-%03d", i), At: x.CreatedAt, By: x.CreatedBy, Kind: "created", ObjectType: "task", ObjectID: x.ID, PlanID: x.PlanID, Title: x.Title}
		s.put(kFeed, e.ID, &e)
		if x.Status == "done" && x.CompletedAt != nil {
			by := x.CreatedBy
			if len(x.Assignees) > 0 {
				by = x.Assignees[0]
			}
			e2 := FeedEntry{ID: fmt.Sprintf("f-seed-%03dd", i), At: s.at(*x.CompletedAt, 15), By: by, Kind: "status", ObjectType: "task", ObjectID: x.ID,
				PlanID: x.PlanID, Title: x.Title, From: "in_progress", To: "done"}
			s.put(kFeed, e2.ID, &e2)
		}
	}
	s.put(kFeed, "f-seed-edm-submit", &FeedEntry{ID: "f-seed-edm-submit", At: s.at(d(-1), 10), By: seedAyu, Kind: "plan_submit", ObjectType: "plan",
		ObjectID: "plan-edm-south", PlanID: "plan-edm-south", Title: "EDM line remeasurement, southern flank", To: "proposed"})
	s.put(kFeed, "f-seed-day3", &FeedEntry{ID: "f-seed-day3", At: s.at(d(-1), 11), By: seedEka, Kind: "doc_created", ObjectType: "doc", ObjectID: "doc-seed-gnss-day3",
		PlanID: gnss, Title: "Day 3 field notes"})
}
