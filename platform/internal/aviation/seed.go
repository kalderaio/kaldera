package aviation

import (
	"context"
	"fmt"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

// Seed writes sample data for development: a fictional season of notices for one volcano, fictional recipients
// (example.org addresses, ZZZZ AFTN locations) and plume observations, with times relative to now. Every value is
// sample data: nothing here describes a real observatory, office or person. It is idempotent: what exists is kept.
func (s *Service) Seed(ctx context.Context, volcano SeedVolcano) (int, error) {
	sd := &seeder{now: s.now(), v: volcano}
	err := s.Store.Write(ctx, func(t tx) error {
		sd.t = t
		sd.run()
		return nil
	})
	return sd.added, err
}

// SeedVolcano is the volcano the sample notices are about, as the registry describes it.
type SeedVolcano struct {
	ID, Name, Number, Area string
	Lat, Lon, ElevationM   float64
}

type seeder struct {
	t     tx
	now   time.Time
	v     SeedVolcano
	added int
	seq   int64
}

const (
	seedDrafter  = "analyst@kaldera.local"
	seedApprover = "admin@kaldera.local"
	seedSVO      = "SAMPLE VOLCANO OBSERVATORY"
	seedContacts = "DUTY VOLCANOLOGIST PTEL +62 812-0000-1234 EMAIL DUTY[AT]OBSERVATORY.EXAMPLE.ORG"
)

func (s *seeder) put(k docstore.Kind, id string, v any) {
	var probe map[string]any
	if s.t.Get(k, id, &probe) {
		return
	}
	s.t.Put(k, id, v)
	s.added++
}

func fp(v float64) *float64 { return &v }

func (s *seeder) base() Fields {
	f := emptyFields()
	f.Volcano, f.VolcanoName, f.VolcanoNumber, f.Area = s.v.ID, s.v.Name, s.v.Number, s.v.Area
	f.Lat, f.Lon, f.SourceElevM = fp(s.v.Lat), fp(s.v.Lon), fp(s.v.ElevationM)
	f.SVO, f.Contacts = seedSVO, seedContacts
	return f
}

type seedStep struct {
	daysAgo  float64
	code     string
	exer     bool
	corrects int
	f        func(f *Fields)
}

func unrest(remarks string) func(f *Fields) {
	return func(f *Fields) { f.Activity, f.Remarks = "heightened_unrest", remarks }
}

func (s *seeder) run() {
	st := defaultSettings()
	st.SVO, st.Contacts = seedSVO, seedContacts
	st.Reissue.EruptionHours = intp(6)
	st.AFTN = AFTN{Enabled: true, Originator: "ZZZZYMYX", Priority: "FF"}
	st.EruptionTypes = []string{"AWANPANAS", "EXPLOSION", "GASBURST"}
	s.put(kSettings, "settings", st)

	recipients := []*Recipient{
		{ID: "rcp-vaac", DisplayName: "Regional VAAC (sample)", Kind: "vaac", Channel: "email", Address: "vaac@vaac.example.org", Active: true},
		{ID: "rcp-vaac-aftn", DisplayName: "Regional VAAC, AFTN (sample)", Kind: "vaac", Channel: "aftn", Address: "ZZZZYMYX", Active: true},
		{ID: "rcp-acc", DisplayName: "Area Control Centre (sample)", Kind: "acc", Channel: "aftn", Address: "ZZZZZQZX", Active: true},
		{ID: "rcp-mwo", DisplayName: "Meteorological Watch Office (sample)", Kind: "mwo", Channel: "email", Address: "mwo@met.example.org", Active: true},
		{ID: "rcp-nof", DisplayName: "NOTAM office (sample)", Kind: "ais", Channel: "aftn", Address: "ZZZZYNYX", Active: true},
		{ID: "rcp-airline-a", DisplayName: "Sample Air operations control", Kind: "airline", Channel: "email", Address: "ops@sampleair.example.org", Active: true},
		{ID: "rcp-airline-b", DisplayName: "Example Wings dispatch", Kind: "airline", Channel: "email", Address: "dispatch@examplewings.example.org", Notes: "Paused while their address changes."},
	}
	for _, r := range recipients {
		s.put(kRecipients, r.ID, r)
	}

	obs := s.observations()
	if s.v.ID == "" {
		return
	}
	steps := []seedStep{
		{daysAgo: 118, code: "yellow", f: unrest("INCREASED VT SEISMICITY AND INFLATION SINCE 10 DAYS. NO ERUPTION.")},
		{daysAgo: 104, code: "yellow", f: unrest("UNREST CONTINUES AT A SIMILAR LEVEL.")},
		{daysAgo: 90, code: "yellow", f: unrest("UNREST CONTINUES. SOLFATARIC PLUME 100M ABOVE SUMMIT.")},
		{daysAgo: 76, code: "orange", f: unrest("SHALLOW SEISMICITY AND ROCKFALLS INCREASING. ERUPTION POSSIBLE WITH LITTLE WARNING.")},
		{daysAgo: 69, code: "orange", f: unrest("UNREST CONTINUES AT A HIGH LEVEL.")},
		{daysAgo: 62, code: "orange", exer: true, f: func(f *Fields) {
			f.Activity, f.OnsetKind, f.DurationKind, f.CloudKind, f.Movement = "eruption_occurred", "unknown", "unknown", "unknown", "unknown"
			f.Remarks = "EXERCISE EXERCISE EXERCISE. DO NOT USE OPERATIONALLY."
		}},
		{daysAgo: 55, code: "red", f: func(f *Fields) {
			f.Activity, f.OnsetKind, f.DurationKind, f.CloudKind, f.CloudHeightM = "eruption_ongoing", "time", "ongoing_cons", "height", fp(6000)
			f.HeightSource, f.Movement, f.Remarks = "GND OBSERVER", "SW", "EXPLOSIVE ERUPTION WITH DARK GREY ASH COLUMN. PDC ON SW FLANK."
		}},
		{daysAgo: 54.9, code: "red", corrects: 7, f: func(f *Fields) {
			f.Activity, f.OnsetKind, f.DurationKind, f.CloudKind, f.CloudHeightM, f.CloudAbove = "eruption_ongoing", "time", "ongoing_cons", "height", fp(7500), true
			f.HeightSource, f.Movement, f.Remarks = "WEBCAM", "SW", "CORRECTS CLOUD HEIGHT. TOP OBSCURED BY MET CLOUD."
		}},
		{daysAgo: 54, code: "orange", f: func(f *Fields) {
			f.Activity, f.DurationKind, f.DurationValue = "last_va_emission", "hr", fp(5)
			f.Remarks = "ASH EMISSION ENDED. SEISMICITY DECLINING BUT REMAINS ELEVATED."
		}},
		{daysAgo: 47, code: "orange", f: func(f *Fields) {
			f.Activity, f.Remarks = "decreased_unrest", "NO FURTHER ASH EMISSION. LAVA DOME GROWTH CONTINUES."
		}},
		{daysAgo: 40, code: "orange", f: unrest("DOME GROWTH CONTINUES. ROCKFALLS UP TO 1.5 KM.")},
		{daysAgo: 33, code: "orange", f: func(f *Fields) {
			f.Activity, f.OnsetKind, f.DurationKind, f.DurationValue, f.CloudKind, f.CloudHeightM = "eruption_occurred", "time", "min", fp(12), "height", fp(4500)
			f.HeightSource, f.Movement, f.Remarks = "GND OBSERVER", "W", "SHORT ASH EMISSION FROM DOME COLLAPSE."
		}},
		{daysAgo: 26, code: "orange", f: unrest("NO ASH SINCE PREVIOUS NOTICE. DOME GROWTH CONTINUES.")},
		{daysAgo: 19, code: "orange", f: unrest("UNREST CONTINUES AT A HIGH LEVEL.")},
		{daysAgo: 12, code: "orange", f: unrest("UNREST CONTINUES. INTERMITTENT STEAM PLUME 300M ABOVE SUMMIT.")},
		{daysAgo: 6.3, code: "orange", f: unrest("DOME GROWTH RATE STEADY. ROCKFALLS TO SW.")},
	}
	prev := "unassigned"
	seq := map[string]int{}
	for i, step := range steps {
		at := s.now.Add(-time.Duration(step.daysAgo * float64(24*time.Hour))).Truncate(time.Minute)
		f := s.base()
		f.CurrentCode = step.code
		if step.exer {
			f.StatusIndicator = "EXER"
		}
		step.f(&f)
		if f.Activity == "last_va_emission" {
			f.LastEmissionAt = ptime(at.Add(-2 * time.Hour))
		}
		if f.OnsetKind == "time" {
			f.OnsetAt = ptime(at.Add(-25 * time.Minute))
		}
		key := fmt.Sprintf("%s:%d", f.StatusIndicator, at.Year())
		seq[key]++
		id := fmt.Sprintf("vona-s%02d", i+1)
		n := &Notice{ID: id, Status: "sent", Fields: f, ObservationIDs: []string{}, CreatedAt: at.Add(-40 * time.Minute), CreatedBy: seedDrafter,
			UpdatedAt: at, SubmittedBy: seedDrafter, ApprovedBy: seedApprover, SentAt: ptime(at), SentBy: seedApprover}
		s.issue(n, at, fmt.Sprintf("%d/%d", at.Year(), seq[key]), prev)
		if step.corrects > 0 {
			c := fmt.Sprintf("vona-s%02d", step.corrects)
			n.Corrects = &c
		}
		s.put(kNotices, id, n)
		s.history(id, at.Add(-40*time.Minute), seedDrafter, "created")
		s.history(id, at.Add(-10*time.Minute), seedDrafter, "submitted")
		s.history(id, at, seedApprover, "approved")
		s.history(id, at, seedApprover, "sent")
		s.deliveries(id, at, recipients, i == len(steps)-1)
		if !step.exer {
			prev = step.code
		}
	}

	at := s.now.Add(-35 * time.Minute).Truncate(time.Minute)
	f := s.base()
	f.CurrentCode = "orange"
	unrest("UNREST CONTINUES. DOME VOLUME INCREASING. ROCKFALLS TO SW UP TO 2 KM.")(&f)
	n := &Notice{ID: "vona-pending", Status: "pending_approval", Fields: f, ObservationIDs: []string{}, CreatedAt: at.Add(-20 * time.Minute),
		CreatedBy: seedDrafter, UpdatedAt: at, SubmittedBy: seedDrafter}
	if len(obs) > 7 {
		n.ObservationIDs = []string{obs[7]}
	}
	s.issue(n, at, fmt.Sprintf("%d/%d", at.Year(), seq[fmt.Sprintf(":%d", at.Year())]+1), prev)
	var others []*Notice
	s.t.List(kNotices, docstore.Query{Where: map[string]string{"volcano": s.v.ID, "status": "pending_approval"}}, &others)
	if len(others) == 0 {
		s.put(kNotices, n.ID, n)
		s.history(n.ID, at.Add(-20*time.Minute), seedDrafter, "created")
		s.history(n.ID, at, seedDrafter, "submitted")
	}
}

func ptime(t time.Time) *time.Time { return &t }

func (s *seeder) issue(n *Notice, at time.Time, number, prev string) {
	text := render(&n.Fields, issue{At: at, Number: number, PreviousCode: prev})
	subj := subject(&n.Fields, number)
	n.IssuedAt, n.Number, n.PreviousCode, n.Text, n.Subject = ptime(at), &number, &prev, &text, &subj
}

func (s *seeder) history(noticeID string, at time.Time, by, action string) {
	id := fmt.Sprintf("h-%s-%s", noticeID, action)
	s.put(kHistory, id, &historyDoc{ID: id, NoticeID: noticeID, At: at, By: by, Action: action, Seq: at.UnixNano() + s.seq})
	s.seq++
}

func (s *seeder) deliveries(noticeID string, at time.Time, rs []*Recipient, oneFails bool) {
	i := 0
	for _, r := range rs {
		if !r.Active {
			continue
		}
		t := func(m int) time.Time { return at.Add(time.Duration(m) * time.Minute) }
		d := &Delivery{NoticeID: noticeID, RecipientID: r.ID, RecipientName: r.DisplayName, Kind: r.Kind, Channel: r.Channel, Address: r.Address}
		d.Events = []DeliveryEvent{{At: t(0), Status: "queued"}}
		switch {
		case r.Channel == "aftn":
			d.Status, d.Reason = "sent", "gateway_stub"
			d.Events = append(d.Events, DeliveryEvent{At: t(1), Status: "sent", Detail: "gateway_stub"})
		case oneFails && i == 5:
			d.Status, d.Reason, d.Retryable = "failed", "mailbox_full", true
			d.Events = append(d.Events, DeliveryEvent{At: t(1), Status: "sent"}, DeliveryEvent{At: t(3), Status: "failed", Detail: "mailbox_full"})
		default:
			d.Status = "delivered"
			if i%3 == 0 {
				d.Status = "read"
			}
			d.Events = append(d.Events, DeliveryEvent{At: t(1), Status: "sent"}, DeliveryEvent{At: t(3), Status: d.Status})
		}
		d.UpdatedAt = ptime(t(3))
		s.put(kDeliveries, noticeID+"/"+r.ID, d)
		i++
	}
}

func (s *seeder) observations() []string {
	type row struct {
		daysAgo        float64
		height         float64
		dir, src, col  string
		notes          string
		obscured, none bool
	}
	rows := []row{
		{55.02, 6000, "SW", "visual", "dark", "Dark grey ash column from the summit; pyroclastic flows on the SW flank.", false, false},
		{54.95, 7500, "SW", "camera", "dark", "Column top above the cloud deck; height from the summit camera's scale.", true, false},
		{54.9, 9100, "SW", "pilot", "dark", "Pilot report: ash at FL300 SW of the volcano (sample).", false, false},
		{54.85, 8800, "SW", "satellite", "grey", "Satellite cloud-top temperature height (sample).", false, false},
		{33.0, 4500, "W", "visual", "grey", "Short ash emission after a dome collapse.", false, false},
		{12.2, 300, "vertical", "camera", "white", "Steam plume 300 m above the summit.", false, false},
		{5.1, 400, "SW", "visual", "white", "Steam plume drifting SW.", false, false},
		{2.4, 600, "W", "camera", "white", "Dense steam plume, no ash seen.", false, false},
		{0.6, 0, "unknown", "visual", "unknown", "Summit in cloud; no observation possible.", false, true},
	}
	var ids []string
	if s.v.ID == "" {
		return ids
	}
	for i, r := range rows {
		at := s.now.Add(-time.Duration(r.daysAgo * float64(24*time.Hour))).Truncate(time.Minute)
		o := &Observation{ID: fmt.Sprintf("obs-s%d", i+1), Volcano: s.v.ID, ObservedAt: at, HeightRef: "amsl", TopObscured: r.obscured, Direction: r.dir,
			Source: r.src, Colour: r.col, Notes: r.notes, Frames: []Frame{}, CreatedBy: seedDrafter, CreatedAt: at, UpdatedAt: at}
		if !r.none {
			h := r.height
			if r.height < 1000 {
				h = s.v.ElevationM + r.height
				o.HeightRef = "amsl"
			}
			o.HeightM = &h
		}
		s.put(kObservations, o.ID, o)
		ids = append(ids, o.ID)
	}
	return ids
}
