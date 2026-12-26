package broadcast

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

// The demo's contacts and messages: fictional agencies and people around a fictional volcano (every email address
// is at example.org, every number in +62 812-0000-xxxx), groups and segments, reviewed templates, channels on the
// simulated provider, and broadcasts in each state.

const (
	seedOfficer  = "ops.officer@example.org"
	seedReviewer = "duty.reviewer@example.org"
	day          = 24 * time.Hour
)

type seedOrg struct{ id, name, typ, region string }

var seedOrgs = []seedOrg{
	{"org-dmo-town1", "Disaster Management Office, Regency 1", "disaster_management", "Town 1"},
	{"org-dmo-town2", "Disaster Management Office, Regency 2", "disaster_management", "Town 2"},
	{"org-observatory", "Sample Volcano Observatory", "observatory", "Town 1"},
	{"org-regency", "Regency 1 Government", "local_government", "Town 1"},
	{"org-village1", "Village 1 Office", "village", "Village 1"},
	{"org-village6", "Village 6 Office", "village", "Village 6"},
	{"org-village3", "Village 3 Office", "village", "Village 3"},
	{"org-village7", "Village 7 Office", "village", "Village 7"},
	{"org-sd-village1", "Village 1 State Primary School 2", "school", "Village 1"},
	{"org-smp-village6", "Village 6 State Junior High School 1", "school", "Village 6"},
	{"org-police", "Town 1 District Police", "police", "Town 1"},
	{"org-health", "Town 1 Health Office", "health", "Town 1"},
	{"org-clinic", "Village 6 Community Health Centre", "health", "Village 6"},
	{"org-radio", "Radio Suara Lereng", "media", "Town 1"},
	{"org-daily", "Local News Daily", "media", "Town 2"},
	{"org-volunteers", "Lereng Volunteer Network", "community", "Village 3"},
}

var seedGroups = [][4]string{
	{"g-village-heads", "Village heads", "red", "Heads and secretaries of the villages within the hazard zones."},
	{"g-responders", "Emergency responders", "orange", "Disaster management offices and police on duty."},
	{"g-schools", "Schools", "amber", "Principals and safety officers of schools near the slopes."},
	{"g-health", "Health", "green", "Health office and community health centres."},
	{"g-media", "Media", "blue", "Newsrooms that relay advisories to the public."},
	{"g-staff", "Observatory staff", "teal", "Observatory duty officers and field technicians."},
	{"g-volunteers", "Volunteers", "violet", "Community volunteers who pass warnings on in their hamlets."},
	{"g-leadership", "Regency leadership", "slate", "Regent's office and heads of agencies."},
}

type seedPerson struct {
	name, org, role, region, lang, tg, notes string
	noEmail, noWA                            bool
	groups                                   []string
	consent                                  map[string][2]string
}

var (
	cW = map[string][2]string{"whatsapp": {"in", "written"}, "sms": {"in", "written"}, "email": {"in", "written"}}
	cV = map[string][2]string{"whatsapp": {"in", "verbal"}, "sms": {"in", "verbal"}}
)

func gs(ids ...string) []string { return ids }

var seedPeople = []seedPerson{
	{name: "Rina Kusumawati", org: "org-dmo-town1", role: "Head of emergency operations", groups: gs("g-responders", "g-leadership"), consent: cW, tg: "@rina_kusuma"},
	{name: "Bambang Hartono", org: "org-dmo-town1", role: "Operations duty officer", groups: gs("g-responders"), consent: cW},
	{name: "Dewi Lestari", org: "org-dmo-town1", role: "Logistics coordinator", groups: gs("g-responders"), consent: cW},
	{name: "Yusuf Pratama", org: "org-dmo-town2", role: "Head of emergency operations", region: "Town 2", groups: gs("g-responders", "g-leadership"), consent: cW},
	{name: "Maria Setiawati", org: "org-dmo-town2", role: "Early warning officer", region: "Town 2", groups: gs("g-responders"), consent: cW, tg: "@maria_ews"},
	{name: "Hendra Wijaya", org: "org-observatory", role: "Head of observatory", groups: gs("g-staff", "g-leadership"), consent: cW, tg: "@hendra_obs"},
	{name: "Siti Rahmawati", org: "org-observatory", role: "Duty seismologist", groups: gs("g-staff"), consent: cW, tg: "@siti_seis"},
	{name: "Andi Saputra", org: "org-observatory", role: "Field technician", groups: gs("g-staff"), consent: cW},
	{name: "Lukas Brenner", org: "org-observatory", role: "Visiting volcanologist", lang: "en", groups: gs("g-staff"), consent: map[string][2]string{"email": {"in", "written"}, "whatsapp": {"in", "written"}}, tg: "@lbrenner"},
	{name: "Joko Susilo", org: "org-regency", role: "Regional secretary", groups: gs("g-leadership"), consent: cW},
	{name: "Nur Aini", org: "org-regency", role: "Head of public communication", groups: gs("g-leadership", "g-media"), consent: cW},
	{name: "Slamet Riyadi", org: "org-village1", role: "Village head", region: "Village 1", noEmail: true, groups: gs("g-village-heads"), consent: cV},
	{name: "Wahyu Nugroho", org: "org-village1", role: "Village secretary", region: "Village 1", groups: gs("g-village-heads"), consent: cV},
	{name: "Sri Wahyuni", org: "org-village6", role: "Village head", region: "Village 6", noEmail: true, groups: gs("g-village-heads"), consent: cV},
	{name: "Ibu Sri Wahyuni", org: "org-village6", role: "Village head", region: "Village 6", noEmail: true, notes: "Entered again from the 2024 village list."},
	{name: "Darmaji", org: "org-village6", role: "Hamlet head, Delta", region: "Village 6", noEmail: true, groups: gs("g-village-heads"), consent: map[string][2]string{"sms": {"in", "verbal"}}, noWA: true},
	{name: "Sutrisno", org: "org-village3", role: "Village head", region: "Village 3", noEmail: true, groups: gs("g-village-heads"), consent: cV},
	{name: "Puji Astuti", org: "org-village3", role: "Village secretary", region: "Village 3", groups: gs("g-village-heads"), consent: map[string][2]string{"whatsapp": {"in", "verbal"}, "sms": {"out", "keyword_stop"}}},
	{name: "Agus Salim", org: "org-village7", role: "Village head", region: "Village 7", groups: gs("g-village-heads"), consent: cV},
	{name: "Agus Salim", org: "org-village7", role: "Kepala desa", region: "Village 7", notes: "Imported from the regency spreadsheet."},
	{name: "Mulyono", org: "org-village7", role: "Hamlet head, Gemer", region: "Village 7", noEmail: true, groups: gs("g-village-heads")},
	{name: "Endang Purwanti", org: "org-sd-village1", role: "Principal", region: "Village 1", groups: gs("g-schools"), consent: cW},
	{name: "Teguh Santoso", org: "org-sd-village1", role: "School safety officer", region: "Village 1", groups: gs("g-schools"), consent: cW},
	{name: "Ratna Sari", org: "org-smp-village6", role: "Principal", region: "Village 6", groups: gs("g-schools"), consent: cW},
	{name: "Budi Hermawan", org: "org-smp-village6", role: "Vice principal", region: "Village 6", groups: gs("g-schools")},
	{name: "AKP Dimas Prakoso", org: "org-police", role: "Head of operations", groups: gs("g-responders"), consent: cW},
	{name: "Iptu Rudi Hartanto", org: "org-police", role: "Traffic unit commander", groups: gs("g-responders"), consent: cW},
	{name: "Bripka Wulan Sari", org: "org-police", role: "Community liaison officer", groups: gs("g-responders"), consent: map[string][2]string{"whatsapp": {"in", "written"}}},
	{name: "dr. Anisa Putri", org: "org-health", role: "Head of health office", groups: gs("g-health", "g-leadership"), consent: cW},
	{name: "Fajar Ramadhan", org: "org-health", role: "Emergency health coordinator", groups: gs("g-health"), consent: cW},
	{name: "Lina Marlina", org: "org-clinic", role: "Head nurse", region: "Village 6", groups: gs("g-health"), consent: cW},
	{name: "dr. Bayu Aji", org: "org-clinic", role: "Head of health centre", region: "Village 6", groups: gs("g-health"), consent: map[string][2]string{"email": {"in", "written"}, "whatsapp": {"in", "written"}}},
	{name: "Arif Budiman", org: "org-radio", role: "News editor", groups: gs("g-media"), consent: map[string][2]string{"email": {"in", "web_form"}, "whatsapp": {"in", "web_form"}}, tg: "@arif_radio"},
	{name: "Yanti Kurnia", org: "org-radio", role: "Morning presenter", groups: gs("g-media"), consent: map[string][2]string{"email": {"in", "web_form"}}},
	{name: "Galih Permana", org: "org-daily", role: "Disaster desk reporter", region: "Town 2", groups: gs("g-media"), consent: map[string][2]string{"email": {"in", "web_form"}, "whatsapp": {"in", "web_form"}, "telegram": {"in", "web_form"}}, tg: "@galih_news"},
	{name: "Sarah Mitchell", org: "org-daily", role: "Foreign correspondent", region: "Town 2", lang: "en", groups: gs("g-media"), consent: map[string][2]string{"email": {"in", "web_form"}}, noWA: true},
	{name: "Eko Prasetyo", org: "org-volunteers", role: "Network coordinator", region: "Village 3", groups: gs("g-volunteers"), consent: cV, tg: "@eko_lereng"},
	{name: "Tri Handayani", org: "org-volunteers", role: "Radio operator", region: "Village 3", groups: gs("g-volunteers"), consent: cV},
	{name: "Rizky Maulana", org: "org-volunteers", role: "Volunteer, Village 1", region: "Village 1", noEmail: true, groups: gs("g-volunteers"), consent: cV},
	{name: "Wening Palupi", org: "org-volunteers", role: "Volunteer, Village 7", region: "Village 7", noEmail: true, groups: gs("g-volunteers"), consent: map[string][2]string{"whatsapp": {"in", "verbal"}, "sms": {"out", "manual"}}},
	{name: "Gunawan", org: "org-volunteers", role: "Volunteer, Village 6", region: "Village 6", noEmail: true, groups: gs("g-volunteers")},
	{name: "Kartika Dewi", org: "org-regency", role: "Head of education office", groups: gs("g-leadership", "g-schools"), consent: cW},
	{name: "Heru Cahyono", org: "org-dmo-town1", role: "Radio room operator", groups: gs("g-responders"), consent: cW, tg: "@heru_pusdalops"},
	{name: "Nanda Fitriani", org: "org-observatory", role: "Public information officer", groups: gs("g-staff", "g-media"), consent: cW},
	{name: "Wartini", org: "org-village1", role: "Hamlet head, Kalitengah", region: "Village 1", noEmail: true, noWA: true, groups: gs("g-village-heads")},
	{name: "Paulus Hadi", org: "org-health", role: "Ambulance coordinator", groups: gs("g-health", "g-responders"), consent: cW},
}

type seedVariant struct{ lang, subject, email, wa, waStatus, waReason, sms, tg string }

type seedTemplate struct {
	id, name, purpose, priority, status string
	variants                            []seedVariant
}

var seedTemplates = []seedTemplate{
	{"tpl-level", "Activity level change", "activity_level", "warning", "approved", []seedVariant{
		{"id", "Status {{volcano}} naik menjadi {{level}}",
			"Yth. {{name}},\n\nSejak {{date}} pukul {{time}} status aktivitas {{volcano}} dinaikkan menjadi {{level}}.\n\nWarga dalam radius {{distance_km}} km dari puncak diminta mengikuti arahan petugas dan menyiapkan evakuasi. Mohon teruskan informasi ini kepada warga di wilayah {{region}}.\n\nSalam,\nObservatorium Gunung Api Contoh",
			"Yth. {{name}}, status {{volcano}} naik menjadi {{level}} sejak {{date}} pukul {{time}}. Warga dalam radius {{distance_km}} km dari puncak agar mengikuti arahan petugas. Balas 1 bila pesan ini sudah diterima.",
			"approved", "",
			"STATUS {{volcano}}: {{level}} sejak {{date}} {{time}}. Radius {{distance_km}} km dari puncak: ikuti arahan petugas. Balas 1 bila diterima.",
			"*Status {{volcano}}: {{level}}*\nSejak {{date}} pukul {{time}}. Warga dalam radius {{distance_km}} km dari puncak agar mengikuti arahan petugas."},
		{"en", "{{volcano}} activity level raised to {{level}}",
			"Dear {{name}},\n\nAs of {{date}} at {{time}} the activity level of {{volcano}} is raised to {{level}}.\n\nPeople within {{distance_km}} km of the summit should follow the instructions of local officers and prepare to evacuate.\n\nRegards,\nSample Volcano Observatory",
			"Dear {{name}}, the activity level of {{volcano}} is raised to {{level}} as of {{date}} {{time}}. Within {{distance_km}} km of the summit, follow local officers' instructions. Reply 1 to confirm you received this.",
			"approved", "",
			"{{volcano}} LEVEL {{level}} from {{date}} {{time}}. Within {{distance_km}} km of the summit follow officers' instructions. Reply 1 to confirm.",
			"*{{volcano}}: {{level}}*\nAs of {{date}} {{time}}. Within {{distance_km}} km of the summit, follow local officers' instructions."},
	}},
	{"tpl-ash", "Ash fall advisory", "ashfall", "advisory", "approved", []seedVariant{
		{"id", "Imbauan hujan abu di {{area}}",
			"Yth. {{name}},\n\nHujan abu tipis berpotensi terjadi di {{area}} pada {{date}}. Gunakan masker, tutup sumber air, dan kurangi kegiatan di luar ruangan.\n\nObservatorium Gunung Api Contoh",
			"Imbauan hujan abu: {{area}} berpotensi terkena hujan abu tipis pada {{date}}. Gunakan masker, tutup sumber air, dan kurangi kegiatan di luar ruangan.",
			"approved", "",
			"HUJAN ABU {{area}} {{date}}: pakai masker, tutup sumber air, kurangi kegiatan di luar.",
			"*Imbauan hujan abu*\n{{area}}, {{date}}. Gunakan masker, tutup sumber air, kurangi kegiatan di luar ruangan."},
		{"en", "Ash fall advisory for {{area}}",
			"Dear {{name}},\n\nLight ash fall is possible in {{area}} on {{date}}. Wear a mask, cover water supplies and limit time outdoors.\n\nSample Volcano Observatory",
			"Ash fall advisory: light ash fall is possible in {{area}} on {{date}}. Wear a mask, cover water supplies and limit time outdoors.",
			"pending", "",
			"ASH FALL {{area}} {{date}}: wear a mask, cover water, limit time outdoors.",
			"*Ash fall advisory*\n{{area}}, {{date}}. Wear a mask, cover water supplies and limit time outdoors."},
	}},
	{"tpl-road", "Road closure", "road_closure", "advisory", "approved", []seedVariant{
		{"id", "Penutupan jalan {{road}}",
			"Yth. {{name}},\n\nJalan {{road}} ditutup sejak {{date}} pukul {{time}} karena aliran lahar. Gunakan jalur alternatif yang ditunjuk petugas.\n\nObservatorium Gunung Api Contoh",
			"Info penutupan jalan: {{road}} ditutup sejak {{date}} {{time}} karena lahar. Gunakan jalur alternatif. Info lengkap: http://example.org/jalan",
			"rejected", "url_insecure",
			"JALAN DITUTUP: {{road}} sejak {{date}} {{time}} (lahar). Gunakan jalur alternatif.",
			"*Penutupan jalan*\n{{road}} ditutup sejak {{date}} {{time}} karena aliran lahar."},
	}},
	{"tpl-evac", "Evacuation order", "evacuation", "emergency", "approved", []seedVariant{
		{"id", "PERINTAH EVAKUASI: {{area}}",
			"PERINTAH EVAKUASI\n\nWarga {{area}} segera mengungsi ke {{venue}}. Ikuti jalur evakuasi dan arahan petugas. Jangan kembali sampai ada pemberitahuan resmi.",
			"PERINTAH EVAKUASI: warga {{area}} segera mengungsi ke {{venue}}. Ikuti jalur evakuasi dan arahan petugas. Jangan kembali sampai ada pemberitahuan resmi.",
			"approved", "",
			"EVAKUASI SEKARANG: warga {{area}} mengungsi ke {{venue}}. Ikuti jalur evakuasi dan arahan petugas.",
			"*PERINTAH EVAKUASI*\nWarga {{area}} segera mengungsi ke {{venue}}."},
	}},
	{"tpl-drill", "Evacuation drill notice", "drill", "routine", "in_review", []seedVariant{
		{"id", "Simulasi evakuasi {{date}}",
			"Yth. {{name}},\n\nSimulasi evakuasi akan diadakan pada {{date}} pukul {{time}} di {{area}}. Sirene akan dibunyikan; ini BUKAN keadaan darurat.\n\nTitik kumpul: {{venue}}.",
			"Pemberitahuan: simulasi evakuasi di {{area}} pada {{date}} pukul {{time}}. Sirene akan berbunyi, ini BUKAN keadaan darurat. Titik kumpul: {{venue}}.",
			"not_submitted", "",
			"SIMULASI evakuasi {{area}} {{date}} {{time}}. Sirene berbunyi, BUKAN darurat. Titik kumpul {{venue}}.", ""},
	}},
	{"tpl-meeting", "Coordination meeting", "meeting", "routine", "approved", []seedVariant{
		{"id", "Undangan rapat koordinasi {{date}}",
			"Yth. {{name}},\n\nKami mengundang {{organisation}} pada rapat koordinasi kesiapsiagaan {{volcano}} pada {{date}} pukul {{time}} di {{venue}}.\n\nMohon konfirmasi kehadiran dengan membalas surel ini.",
			"Undangan rapat koordinasi kesiapsiagaan {{volcano}}: {{date}} pukul {{time}} di {{venue}}. Mohon konfirmasi kehadiran.",
			"approved", "", "", ""},
		{"en", "Coordination meeting on {{date}}",
			"Dear {{name}},\n\nWe invite {{organisation}} to the {{volcano}} preparedness meeting on {{date}} at {{time}}, {{venue}}.\n\nPlease reply to confirm attendance.",
			"", "not_submitted", "", "", ""},
	}},
	{"tpl-monthly", "Monthly activity summary", "general", "routine", "draft", []seedVariant{
		{"en", "{{volcano}} activity in {{date}}",
			"Dear {{name}},\n\nThe monthly summary of {{volcano}} activity is attached and published at {{link}}.\n\nSample Volcano Observatory",
			"", "not_submitted", "", "", ""},
	}},
}

type seeder struct {
	s     *Service
	t     tx
	now   time.Time
	added int
}

// put writes an object the first time the seed runs; later runs leave it as people changed it.
func (sd *seeder) put(k docstore.Kind, id string, v any) bool {
	var existing map[string]any
	if sd.t.Get(k, id, &existing) {
		return false
	}
	sd.t.Put(k, id, v)
	sd.added++
	return true
}

func (sd *seeder) ago(d time.Duration) time.Time { return sd.now.Add(-d) }

var seedTitleRe = regexp.MustCompile(`^(ibu|dr\.|akp|iptu|bripka)\s+`)
var seedNonLetter = regexp.MustCompile(`[^a-z\s]`)

func seedSlug(name string) string {
	s := seedTitleRe.ReplaceAllString(strings.ToLower(name), "")
	s = seedNonLetter.ReplaceAllString(s, "")
	return strings.Join(strings.Fields(s), ".")
}

// Seed writes the demo's contacts, templates, channels and broadcasts. It is idempotent: what exists is kept.
func (s *Service) Seed(ctx context.Context) (int, error) {
	sd := &seeder{s: s, now: s.now()}
	err := s.Store.Write(ctx, func(t tx) error {
		sd.t = t
		sd.run()
		return nil
	})
	return sd.added, err
}

func (sd *seeder) run() {
	orgByID := map[string]seedOrg{}
	for i, o := range seedOrgs {
		orgByID[o.id] = o
		sd.put(kOrgs, o.id, &Organisation{ID: o.id, DisplayName: o.name, Type: o.typ, Region: o.region, Phone: fmt.Sprintf("+62812000000%02d", 10+i),
			Email: "info@" + strings.TrimPrefix(o.id, "org-") + ".example.org", CreatedAt: sd.ago(200 * day), UpdatedAt: sd.ago(time.Duration(30+i) * day)})
	}
	for _, g := range seedGroups {
		sd.put(kGroups, g[0], &Group{ID: g[0], DisplayName: g[1], Colour: g[2], Description: g[3], Kind: "static", CreatedAt: sd.ago(180 * day), UpdatedAt: sd.ago(40 * day)})
	}
	sd.put(kGroups, "g-krb3", &Group{ID: "g-krb3", DisplayName: "Hazard zone III villages", Colour: "pink", Kind: "dynamic",
		Description: "Everyone living or working in the four villages closest to the summit.",
		Rules:       &Rules{Regions: []string{"Village 1", "Village 6", "Village 3", "Village 7"}, OrgTypes: []string{}, Organisations: []string{}, Languages: []string{}, Groups: []string{}, HasChannel: []string{}},
		CreatedAt:   sd.ago(90 * day), UpdatedAt: sd.ago(10 * day)})
	sd.put(kGroups, "g-agencies-wa", &Group{ID: "g-agencies-wa", DisplayName: "Agencies on WhatsApp", Colour: "green", Kind: "dynamic",
		Description: "Government agency staff with a WhatsApp number.",
		Rules:       &Rules{Regions: []string{}, OrgTypes: []string{"disaster_management", "local_government", "police", "health"}, Organisations: []string{}, Languages: []string{}, Groups: []string{}, HasChannel: []string{"whatsapp"}},
		CreatedAt:   sd.ago(60 * day), UpdatedAt: sd.ago(60 * day)})
	sd.put(kGroups, "g-english", &Group{ID: "g-english", DisplayName: "English speakers", Colour: "slate", Kind: "dynamic",
		Description: "Contacts who prefer messages in English.",
		Rules:       &Rules{Regions: []string{}, OrgTypes: []string{}, Organisations: []string{}, Languages: []string{"en"}, Groups: []string{}, HasChannel: []string{}},
		CreatedAt:   sd.ago(60 * day), UpdatedAt: sd.ago(60 * day)})

	seen := map[string]int{}
	for i, p := range seedPeople {
		org := orgByID[p.org]
		n := 1001 + i
		key := seedSlug(p.name)
		first, dup := seen[key]
		if !dup {
			seen[key] = i
		}
		phone := fmt.Sprintf("+628120000%d", n)
		if dup && strings.HasPrefix(p.name, "Ibu") {
			phone = fmt.Sprintf("+628120000%d", 1001+first)
		}
		emailUser := key
		if dup && strings.HasPrefix(p.name, "Ibu") {
			emailUser = fmt.Sprintf("%s%d", key, i)
		}
		c := &Contact{ID: fmt.Sprintf("c-%d", n), DisplayName: p.name, OrganisationID: org.id, Role: p.role, Region: firstNonEmpty(p.region, org.region),
			Language: firstNonEmpty(p.lang, "id"), Phones: []Phone{{"mobile", phone}}, Emails: []Email{}, Telegram: p.tg, Notes: p.notes, Groups: nonNil(p.groups),
			Consent: map[string]Consent{}, CreatedAt: sd.ago(time.Duration(150-i) * day), UpdatedAt: sd.ago(time.Duration((i*3)%40)*day + time.Hour), UpdatedBy: seedOfficer}
		if i%5 == 0 {
			c.Phones = append(c.Phones, Phone{"work", fmt.Sprintf("+628120000%d", 2000+n-1000)})
		}
		if !p.noEmail {
			c.Emails = []Email{{"work", emailUser + "@" + strings.TrimPrefix(org.id, "org-") + ".example.org"}}
		}
		if !p.noWA {
			c.WhatsApp = phone
		}
		for _, ch := range channelKinds {
			if v, ok := p.consent[ch]; ok {
				st := "opted_in"
				if v[0] == "out" {
					st = "opted_out"
				}
				c.Consent[ch] = Consent{Status: st, At: sd.ago(time.Duration(20+(i*7)%120) * day), Source: v[1]}
			}
		}
		if sd.put(kContacts, c.ID, c) {
			h := History{ID: "h-created-" + c.ID, ContactID: c.ID, At: c.CreatedAt, Kind: "created", Actor: seedOfficer, Fields: []string{}}
			sd.t.Put(kHistory, h.ID, &h)
		}
	}

	envRef := func(ch, name string) map[string]storedSecret {
		return map[string]storedSecret{name: {Ref: "ref:env:BROADCAST_" + strings.ToUpper(ch+"_"+name)}}
	}
	channel := func(id string, config map[string]string, secret string, quota, rate int, cost float64, optIn bool, tested time.Duration, testTo string) {
		c := &Channel{ID: id, Status: "connected", Config: config, DailyQuota: quota, RatePerMinute: rate, CostPerMessage: cost, Currency: "IDR",
			RequiresOptIn: optIn, UpdatedAt: sd.ago(100 * day), X: channelState{Secrets: map[string]storedSecret{}}}
		if secret != "" {
			c.X.Secrets = envRef(id, secret)
		}
		if tested > 0 {
			c.LastTest = &LastTest{At: sd.ago(tested), To: testTo, OK: true}
			c.UpdatedAt = sd.ago(tested)
		}
		if missing := missingFields(id, config, c.X.Secrets); len(missing) > 0 {
			c.Status, c.StatusDetail = "not_configured", "missing: "+strings.Join(missing, ", ")
		}
		sd.put(kChannels, id, c)
	}
	channel("whatsapp", map[string]string{"phone_number": "+6281200000999", "display_name": "Sample Observatory", "phone_number_id": "109200000000001",
		"business_account_id": "209200000000001"}, "access_token", 1000, 40, 420, true, 3*day, "+6281200001006")
	channel("email", map[string]string{"from_name": "Sample Volcano Observatory", "from_address": "warnings@observatory.example.org",
		"reply_to": "desk@observatory.example.org", "smtp_host": "smtp.example.org", "smtp_port": "587", "smtp_username": "warnings"},
		"smtp_password", 2000, 120, 0, false, 20*day, "desk@observatory.example.org")
	channel("sms", map[string]string{"provider": "Example SMS Gateway", "sender_id": "KALDERA"}, "api_key", 150, 30, 350, false, 12*day, "+6281200001006")
	channel("telegram", map[string]string{}, "", 1000, 60, 0, false, 0, "")
	sd.put(kSettings, "policy", defaultSettings())

	for _, x := range []Suppression{
		{ID: "sup-1", Channel: "email", Address: "old.desk@kabar-town1.example.org", Reason: "hard_bounce", Note: "550 5.1.1 user unknown", CreatedAt: sd.ago(40 * day), CreatedBy: "system"},
		{ID: "sup-2", Channel: "sms", Address: "+6281200009871", Reason: "invalid_number", CreatedAt: sd.ago(25 * day), CreatedBy: "system"},
		{ID: "sup-3", Channel: "whatsapp", Address: "+6281200001040", Reason: "complaint", Note: "Asked by phone not to be messaged on WhatsApp.", CreatedAt: sd.ago(9 * day), CreatedBy: seedOfficer},
	} {
		sd.put(kSuppressions, x.ID, &x)
	}

	for i, st := range seedTemplates {
		version := 1 + i%3
		x := &Template{ID: st.id, DisplayName: st.name, Purpose: st.purpose, Priority: st.priority, Status: st.status, Version: version,
			UpdatedAt: sd.ago(time.Duration(30+i) * day), UpdatedBy: seedOfficer}
		for _, v := range st.variants {
			vv := Variant{Language: v.lang, EmailSubject: v.subject, EmailBody: v.email, WhatsAppBody: v.wa, WhatsAppStatus: v.waStatus, WhatsAppReason: v.waReason,
				SMSBody: v.sms, TelegramBody: v.tg}
			if v.waStatus == "pending" {
				// Submitted, with WhatsApp's decision still to come in the demo.
				vv.WASubmittedAt, vv.WARef = timePtr(sd.now.Add(3650*day)), "sim-template"
			}
			x.Variants = append(x.Variants, vv)
		}
		if st.status == "approved" {
			x.Review = &Review{By: seedReviewer, At: sd.ago(time.Duration(30+i) * day), Decision: "approved"}
		}
		for k := 0; k < version; k++ {
			by, note := seedOfficer, "wording"
			if k%2 == 1 {
				by = seedReviewer
			}
			if k == 0 {
				note = "first version"
			}
			x.Versions = append(x.Versions, VersionNote{Version: k + 1, At: sd.ago(time.Duration(90-k*25-i) * day), By: by, Note: note})
		}
		sd.put(kTemplates, x.ID, x)
	}
	sd.broadcasts()
}

func (sd *seeder) tpl(id string) *Template { return mustTemplate(sd.t, id) }

func (sd *seeder) fill(id string, langs ...string) []Variant {
	var out []Variant
	for _, v := range sd.tpl(id).Variants {
		if len(langs) == 0 || slices.Contains(langs, v.Language) {
			v.WASubmittedAt, v.WARef = nil, ""
			v.WhatsAppStatus, v.WhatsAppReason = "not_submitted", ""
			out = append(out, v)
		}
	}
	return out
}

type seedBroadcast struct {
	id, title, priority, template, mode string
	channels                            []string
	groups                              []string
	content                             []Variant
	vars                                map[string]string
	ack, fallback                       bool
	cap                                 *Cap
	created                             time.Duration
}

func (sd *seeder) draft(x seedBroadcast) *Broadcast {
	b := &Broadcast{ID: x.id, Title: x.title, Priority: x.priority, Cap: x.cap, Audience: Audience{Groups: x.groups, Organisations: []string{}, Contacts: []string{}, Exclude: []string{}},
		Channels: x.channels, FallbackSMS: x.fallback, LanguageMode: firstNonEmpty(x.mode, "auto"), Content: x.content, Variables: x.vars, RequestAck: x.ack,
		Timezone: "Asia/Jakarta", CreatedAt: sd.ago(x.created), CreatedBy: seedOfficer, UpdatedAt: sd.ago(x.created), Phase: "draft"}
	if x.template != "" {
		id := x.template
		b.TemplateID, b.TemplateVersion = &id, &sd.tpl(id).Version
	}
	if b.Variables == nil {
		b.Variables = map[string]string{}
	}
	return b
}

func (sd *seeder) approve(b *Broadcast, ago time.Duration) {
	b.Phase, b.SubmittedAt, b.SubmittedBy = "approved", timePtr(sd.ago(ago+20*time.Minute)), seedOfficer
	b.Review = &Review{By: seedReviewer, At: sd.ago(ago + 5*time.Minute), Decision: "approved"}
}

// launchAt takes the snapshot as if the broadcast had been sent at `at` (quiet hours aside, as the history went
// out before today's policy), then plays the simulated delivery up to now.
func (sd *seeder) launchAt(b *Broadcast, requested, at time.Time, play bool) {
	st := getSettings(sd.t)
	quiet := st.QuietHours.Enabled
	st.QuietHours.Enabled = false
	sd.t.Put(kSettings, "policy", st)
	sd.s.launch(sd.t, b, requested, at, seedOfficer)
	st.QuietHours.Enabled = quiet
	sd.t.Put(kSettings, "policy", st)
	if !play {
		return
	}
	p := newPass(sd.t, sd.now)
	p.broadcasts[b.ID] = b
	rs := recipientsOf(sd.t, b.ID)
	index := map[string]int{}
	for _, r := range rs {
		ch := p.channel(r.Channel)
		sendAt := r.X.Due.Add(time.Duration(index[r.Channel]) * time.Minute / time.Duration(max(1, ch.RatePerMinute)))
		index[r.Channel]++
		sd.playOne(p, b, r, sendAt)
	}
	// SMS fallbacks the failures above queued, sent when they were due.
	for _, r := range recipientsOf(sd.t, b.ID) {
		if r.X.State == stWait && r.FallbackOf != nil && !r.X.Due.After(sd.now) {
			sd.playOne(p, b, r, r.X.Due.Add(2*time.Second))
		}
	}
	p.save()
}

func (sd *seeder) playOne(p *pass, b *Broadcast, r *Recipient, sendAt time.Time) {
	if sendAt.After(sd.now) {
		r.X.Due = sendAt
		sd.t.Put(kRecipients, r.ID, r)
		return
	}
	setStatus(sd.t, b, r, "sent", "", sendAt, "")
	r.X.Ref = "sim-seed-" + r.ID
	r.X.Sim = simOutcome(simKey(r), r.Channel, r.Language, sendAt, r.X.AckExpected, b.RequestAck, r.Attempt)
	sd.s.playSim(p, b, r)
	sd.t.Put(kRecipients, r.ID, r)
}

func (sd *seeder) broadcasts() {
	var exists map[string]any
	if sd.t.Get(kBroadcasts, "bc-level3", &exists) {
		return
	}
	now := sd.now
	cap := func(event, area, severity string, expiresIn time.Duration) *Cap {
		return &Cap{Event: event, Severity: severity, Urgency: "expected", Certainty: "observed", Area: area, Expires: timePtr(now.Add(expiresIn))}
	}
	save := func(b *Broadcast) {
		putBroadcast(sd.t, b)
		sd.added++
	}

	level := sd.draft(seedBroadcast{id: "bc-level3", title: "Gunung Contoh raised to Level III (Siaga)", priority: "warning", channels: []string{"whatsapp", "sms", "email"},
		groups: []string{"g-village-heads", "g-responders", "g-health", "g-schools", "g-leadership"}, template: "tpl-level", content: sd.fill("tpl-level"),
		vars: map[string]string{"volcano": "Gunung Contoh", "level": "Level III (Siaga)", "date": "25 Nov", "time": "14.00 WIB", "distance_km": "5"},
		ack:  true, fallback: true, cap: cap("Volcanic activity", "Within 5 km of the summit: Village 1, Village 6, Village 3, Village 7", "severe", 30*day), created: 6*day + time.Hour})
	sd.approve(level, 6*day)
	sd.launchAt(level, sd.ago(6*day), sd.ago(6*day), true)
	save(level)

	meeting := sd.draft(seedBroadcast{id: "bc-meeting", title: "Preparedness coordination meeting", priority: "routine", channels: []string{"email"},
		groups: []string{"g-leadership", "g-responders"}, template: "tpl-meeting", content: sd.fill("tpl-meeting"),
		vars: map[string]string{"volcano": "Gunung Contoh", "date": "Thursday 21 Nov", "time": "09.00 WIB", "venue": "Regency hall, Town 1"}, created: 9*day + time.Hour})
	sd.launchAt(meeting, sd.ago(9*day), sd.ago(9*day), true)
	save(meeting)

	ash := sd.draft(seedBroadcast{id: "bc-ash-west", title: "Ash fall advisory, western slope", priority: "advisory", channels: []string{"whatsapp", "email"}, mode: "id",
		groups: []string{"g-krb3", "g-media"}, template: "tpl-ash", content: sd.fill("tpl-ash", "id"), vars: map[string]string{"area": "Village 1 and Village 3", "date": "29 Nov"},
		created: 2*day + time.Hour})
	sd.approve(ash, 2*day)
	sd.launchAt(ash, sd.ago(2*day), sd.ago(2*day), true)
	save(ash)

	tgContent := sd.fill("tpl-level", "id")
	tgContent[0].TelegramBody = "Pembaruan harian: aktivitas Gunung Contoh masih tinggi. Status tetap Level III (Siaga)."
	tg := sd.draft(seedBroadcast{id: "bc-telegram", title: "Daily activity update (Telegram)", priority: "routine", channels: []string{"telegram"}, mode: "id",
		groups: []string{"g-staff", "g-media"}, content: tgContent, vars: map[string]string{"volcano": "Gunung Contoh", "level": "Level III (Siaga)", "date": "23 Nov", "time": "08.00 WIB", "distance_km": "5"},
		created: 12*day + time.Hour})
	sd.launchAt(tg, sd.ago(12*day), sd.ago(12*day), false)
	// The bot's token had been revoked: every message failed and can be retried once the channel is set up again.
	for i, r := range recipientsOf(sd.t, tg.ID) {
		setStatus(sd.t, tg, r, "failed", "provider_auth", sd.ago(12*day).Add(1500*time.Millisecond+time.Duration(i)*200*time.Millisecond), "")
		r.X.State = stDone
		sd.t.Put(kRecipients, r.ID, r)
	}
	save(tg)

	drillContent := sd.fill("tpl-drill")
	for i := range drillContent {
		drillContent[i].WhatsAppBody = ""
	}
	drillVars := map[string]string{"area": "Village 1", "date": "Saturday 7 Dec", "time": "08.00 WIB", "venue": "Village 1 village field"}
	drill := sd.draft(seedBroadcast{id: "bc-drill-live", title: "Evacuation drill reminder", priority: "routine", channels: []string{"sms", "email"},
		groups: []string{"g-krb3", "g-schools"}, template: "tpl-drill", content: drillContent, vars: drillVars, created: time.Hour})
	sd.launchAt(drill, sd.ago(25*time.Second), sd.ago(25*time.Second), false)
	save(drill)

	scheduled := sd.draft(seedBroadcast{id: "bc-drill-sat", title: "Drill day: sirens will sound", priority: "routine", channels: []string{"sms", "email"},
		groups: []string{"g-krb3"}, template: "tpl-drill", content: drillContent, vars: drillVars, created: 3 * time.Hour})
	at := nextLocalMidnight(now.Add(day), "Asia/Jakarta").Add(7*time.Hour + 30*time.Minute)
	scheduled.ScheduledAt = &at
	sd.launchAt(scheduled, at, sd.ago(2*time.Hour), false)
	save(scheduled)

	movedContent := sd.fill("tpl-meeting", "id")
	movedContent[0].EmailSubject = "Rapat dipindah ke Jumat"
	movedContent[0].EmailBody = "Yth. {{name}},\n\nRapat koordinasi dipindah ke hari Jumat pada jam yang sama."
	moved := sd.draft(seedBroadcast{id: "bc-moved", title: "Meeting moved to Friday", priority: "routine", channels: []string{"email"}, mode: "id",
		groups: []string{"g-leadership"}, content: movedContent, vars: map[string]string{"volcano": "Gunung Contoh", "date": "Friday", "time": "09.00 WIB", "venue": "Regency hall"},
		created: 5 * day})
	movedAt := sd.ago(4 * day)
	moved.ScheduledAt = &movedAt
	sd.launchAt(moved, movedAt, sd.ago(5*day), false)
	cancelAt := sd.ago(4*day + 3*time.Hour)
	moved.CancelledAt, moved.CancelledBy = &cancelAt, seedOfficer
	for _, r := range recipientsOf(sd.t, moved.ID) {
		setStatus(sd.t, moved, r, "cancelled", "", cancelAt, "")
		r.X.State = stDone
		sd.t.Put(kRecipients, r.ID, r)
	}
	save(moved)

	road := sd.draft(seedBroadcast{id: "bc-road", title: "Road closure: Village 1 – Village 3", priority: "advisory", channels: []string{"sms", "email"}, mode: "id",
		groups: []string{"g-krb3", "g-responders"}, template: "tpl-road", content: sd.fill("tpl-road"),
		vars: map[string]string{"road": "Village 1 – Village 3", "date": "today", "time": "10.00 WIB"}, created: 90 * time.Minute})
	sd.approve(road, time.Hour)
	save(road)

	pending := sd.draft(seedBroadcast{id: "bc-ash-update", title: "Ash fall advisory update, Village 6", priority: "advisory", channels: []string{"whatsapp", "sms"}, mode: "id",
		groups: []string{"g-krb3", "g-volunteers"}, template: "tpl-ash", content: sd.fill("tpl-ash", "id"), vars: map[string]string{"area": "Village 6", "date": "today"},
		created: 40 * time.Minute})
	pending.Phase, pending.SubmittedAt, pending.SubmittedBy = "pending_approval", timePtr(sd.ago(30*time.Minute)), seedOfficer
	save(pending)

	monthly := sd.draft(seedBroadcast{id: "bc-monthly", title: "November activity summary", priority: "routine", channels: []string{"email"},
		groups: []string{"g-leadership", "g-media"}, template: "tpl-monthly", content: sd.fill("tpl-monthly"), vars: map[string]string{"volcano": "Gunung Contoh", "date": "November"},
		created: 2 * time.Hour})
	save(monthly)
}
