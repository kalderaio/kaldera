import type { ChannelKind, ConsentSource, GroupColour, Language, OrgType } from "../api/schemas";

/** Fictional agencies and people around a fictional volcano; every number and address is reserved for examples. */

export const ORGS: [id: string, name: string, type: OrgType, region: string][] = [
  ["org-dmo-town1", "Disaster Management Office, Regency 1", "disaster_management", "Town 1"],
  ["org-dmo-town2", "Disaster Management Office, Regency 2", "disaster_management", "Town 2"],
  ["org-observatory", "Sample Volcano Observatory", "observatory", "Town 1"],
  ["org-regency", "Regency 1 Government", "local_government", "Town 1"],
  ["org-village1", "Village 1 Office", "village", "Village 1"],
  ["org-village6", "Village 6 Office", "village", "Village 6"],
  ["org-village3", "Village 3 Office", "village", "Village 3"],
  ["org-village7", "Village 7 Office", "village", "Village 7"],
  ["org-sd-village1", "Village 1 State Primary School 2", "school", "Village 1"],
  ["org-smp-village6", "Village 6 State Junior High School 1", "school", "Village 6"],
  ["org-police", "Town 1 District Police", "police", "Town 1"],
  ["org-health", "Town 1 Health Office", "health", "Town 1"],
  ["org-clinic", "Village 6 Community Health Centre", "health", "Village 6"],
  ["org-radio", "Radio Suara Lereng", "media", "Town 1"],
  ["org-daily", "Local News Daily", "media", "Town 2"],
  ["org-volunteers", "Lereng Volunteer Network", "community", "Village 3"],
];

export const GROUPS: [id: string, name: string, colour: GroupColour, description: string][] = [
  ["g-village-heads", "Village heads", "red", "Heads and secretaries of the villages within the hazard zones."],
  ["g-responders", "Emergency responders", "orange", "Disaster management offices and police on duty."],
  ["g-schools", "Schools", "amber", "Principals and safety officers of schools near the slopes."],
  ["g-health", "Health", "green", "Health office and community health centres."],
  ["g-media", "Media", "blue", "Newsrooms that relay advisories to the public."],
  ["g-staff", "Observatory staff", "teal", "Observatory duty officers and field technicians."],
  ["g-volunteers", "Volunteers", "violet", "Community volunteers who pass warnings on in their hamlets."],
  ["g-leadership", "Regency leadership", "slate", "Regent's office and heads of agencies."],
];

type Person = {
  name: string;
  org: string;
  role: string;
  region?: string;
  lang?: Language;
  email?: string | false;
  wa?: boolean;
  tg?: string;
  groups: string[];
  consent?: Partial<Record<ChannelKind, ["in" | "out", ConsentSource]>>;
  notes?: string;
};

const W: Person["consent"] = { whatsapp: ["in", "written"], sms: ["in", "written"], email: ["in", "written"] };
const V: Person["consent"] = { whatsapp: ["in", "verbal"], sms: ["in", "verbal"] };

export const PEOPLE: Person[] = [
  { name: "Rina Kusumawati", org: "org-dmo-town1", role: "Head of emergency operations", groups: ["g-responders", "g-leadership"], consent: W, tg: "@rina_kusuma" },
  { name: "Bambang Hartono", org: "org-dmo-town1", role: "Operations duty officer", groups: ["g-responders"], consent: W },
  { name: "Dewi Lestari", org: "org-dmo-town1", role: "Logistics coordinator", groups: ["g-responders"], consent: W },
  { name: "Yusuf Pratama", org: "org-dmo-town2", role: "Head of emergency operations", region: "Town 2", groups: ["g-responders", "g-leadership"], consent: W },
  { name: "Maria Setiawati", org: "org-dmo-town2", role: "Early warning officer", region: "Town 2", groups: ["g-responders"], consent: W, tg: "@maria_ews" },
  { name: "Hendra Wijaya", org: "org-observatory", role: "Head of observatory", groups: ["g-staff", "g-leadership"], consent: W, tg: "@hendra_obs" },
  { name: "Siti Rahmawati", org: "org-observatory", role: "Duty seismologist", groups: ["g-staff"], consent: W, tg: "@siti_seis" },
  { name: "Andi Saputra", org: "org-observatory", role: "Field technician", groups: ["g-staff"], consent: W },
  { name: "Lukas Brenner", org: "org-observatory", role: "Visiting volcanologist", lang: "en", groups: ["g-staff"], consent: { email: ["in", "written"], whatsapp: ["in", "written"] }, tg: "@lbrenner" },
  { name: "Joko Susilo", org: "org-regency", role: "Regional secretary", groups: ["g-leadership"], consent: W },
  { name: "Nur Aini", org: "org-regency", role: "Head of public communication", groups: ["g-leadership", "g-media"], consent: W },
  { name: "Slamet Riyadi", org: "org-village1", role: "Village head", region: "Village 1", email: false, groups: ["g-village-heads"], consent: V },
  { name: "Wahyu Nugroho", org: "org-village1", role: "Village secretary", region: "Village 1", groups: ["g-village-heads"], consent: V },
  { name: "Sri Wahyuni", org: "org-village6", role: "Village head", region: "Village 6", email: false, groups: ["g-village-heads"], consent: V },
  { name: "Ibu Sri Wahyuni", org: "org-village6", role: "Village head", region: "Village 6", email: false, groups: [], notes: "Entered again from the 2024 village list." },
  { name: "Darmaji", org: "org-village6", role: "Hamlet head, Delta", region: "Village 6", email: false, groups: ["g-village-heads"], consent: { sms: ["in", "verbal"] }, wa: false },
  { name: "Sutrisno", org: "org-village3", role: "Village head", region: "Village 3", email: false, groups: ["g-village-heads"], consent: V },
  { name: "Puji Astuti", org: "org-village3", role: "Village secretary", region: "Village 3", groups: ["g-village-heads"], consent: { whatsapp: ["in", "verbal"], sms: ["out", "keyword_stop"] } },
  { name: "Agus Salim", org: "org-village7", role: "Village head", region: "Village 7", groups: ["g-village-heads"], consent: V },
  { name: "Agus Salim", org: "org-village7", role: "Kepala desa", region: "Village 7", groups: [], notes: "Imported from the regency spreadsheet." },
  { name: "Mulyono", org: "org-village7", role: "Hamlet head, Gemer", region: "Village 7", email: false, groups: ["g-village-heads"] },
  { name: "Endang Purwanti", org: "org-sd-village1", role: "Principal", region: "Village 1", groups: ["g-schools"], consent: W },
  { name: "Teguh Santoso", org: "org-sd-village1", role: "School safety officer", region: "Village 1", groups: ["g-schools"], consent: W },
  { name: "Ratna Sari", org: "org-smp-village6", role: "Principal", region: "Village 6", groups: ["g-schools"], consent: W },
  { name: "Budi Hermawan", org: "org-smp-village6", role: "Vice principal", region: "Village 6", groups: ["g-schools"] },
  { name: "AKP Dimas Prakoso", org: "org-police", role: "Head of operations", groups: ["g-responders"], consent: W },
  { name: "Iptu Rudi Hartanto", org: "org-police", role: "Traffic unit commander", groups: ["g-responders"], consent: W },
  { name: "Bripka Wulan Sari", org: "org-police", role: "Community liaison officer", groups: ["g-responders"], consent: { whatsapp: ["in", "written"] } },
  { name: "dr. Anisa Putri", org: "org-health", role: "Head of health office", groups: ["g-health", "g-leadership"], consent: W },
  { name: "Fajar Ramadhan", org: "org-health", role: "Emergency health coordinator", groups: ["g-health"], consent: W },
  { name: "Lina Marlina", org: "org-clinic", role: "Head nurse", region: "Village 6", groups: ["g-health"], consent: W },
  { name: "dr. Bayu Aji", org: "org-clinic", role: "Head of health centre", region: "Village 6", groups: ["g-health"], consent: { email: ["in", "written"], whatsapp: ["in", "written"] } },
  { name: "Arif Budiman", org: "org-radio", role: "News editor", groups: ["g-media"], consent: { email: ["in", "web_form"], whatsapp: ["in", "web_form"] }, tg: "@arif_radio" },
  { name: "Yanti Kurnia", org: "org-radio", role: "Morning presenter", groups: ["g-media"], consent: { email: ["in", "web_form"] } },
  { name: "Galih Permana", org: "org-daily", role: "Disaster desk reporter", region: "Town 2", groups: ["g-media"], consent: { email: ["in", "web_form"], whatsapp: ["in", "web_form"], telegram: ["in", "web_form"] }, tg: "@galih_news" },
  { name: "Sarah Mitchell", org: "org-daily", role: "Foreign correspondent", region: "Town 2", lang: "en", groups: ["g-media"], consent: { email: ["in", "web_form"] }, wa: false },
  { name: "Eko Prasetyo", org: "org-volunteers", role: "Network coordinator", region: "Village 3", groups: ["g-volunteers"], consent: V, tg: "@eko_lereng" },
  { name: "Tri Handayani", org: "org-volunteers", role: "Radio operator", region: "Village 3", groups: ["g-volunteers"], consent: V },
  { name: "Rizky Maulana", org: "org-volunteers", role: "Volunteer, Village 1", region: "Village 1", email: false, groups: ["g-volunteers"], consent: V },
  { name: "Wening Palupi", org: "org-volunteers", role: "Volunteer, Village 7", region: "Village 7", email: false, groups: ["g-volunteers"], consent: { whatsapp: ["in", "verbal"], sms: ["out", "manual"] } },
  { name: "Gunawan", org: "org-volunteers", role: "Volunteer, Village 6", region: "Village 6", email: false, groups: ["g-volunteers"] },
  { name: "Kartika Dewi", org: "org-regency", role: "Head of education office", groups: ["g-leadership", "g-schools"], consent: W },
  { name: "Heru Cahyono", org: "org-dmo-town1", role: "Radio room operator", groups: ["g-responders"], consent: W, tg: "@heru_pusdalops" },
  { name: "Nanda Fitriani", org: "org-observatory", role: "Public information officer", groups: ["g-staff", "g-media"], consent: W },
  { name: "Wartini", org: "org-village1", role: "Hamlet head, Kalitengah", region: "Village 1", email: false, wa: false, groups: ["g-village-heads"] },
  { name: "Paulus Hadi", org: "org-health", role: "Ambulance coordinator", groups: ["g-health", "g-responders"], consent: W },
];

export type TemplateSeed = {
  id: string;
  name: string;
  purpose: "activity_level" | "ashfall" | "road_closure" | "evacuation" | "drill" | "meeting" | "general";
  priority: "routine" | "advisory" | "warning" | "emergency";
  status: "draft" | "in_review" | "approved" | "rejected";
  variants: { language: Language; subject: string; email: string; wa: string; wa_status: "not_submitted" | "pending" | "approved" | "rejected"; wa_reason?: string; sms: string; tg: string }[];
};

export const TEMPLATES: TemplateSeed[] = [
  {
    id: "tpl-level",
    name: "Activity level change",
    purpose: "activity_level",
    priority: "warning",
    status: "approved",
    variants: [
      {
        language: "id",
        subject: "Status {{volcano}} naik menjadi {{level}}",
        email:
          "Yth. {{name}},\n\nSejak {{date}} pukul {{time}} status aktivitas {{volcano}} dinaikkan menjadi {{level}}.\n\nWarga dalam radius {{distance_km}} km dari puncak diminta mengikuti arahan petugas dan menyiapkan evakuasi. Mohon teruskan informasi ini kepada warga di wilayah {{region}}.\n\nSalam,\nObservatorium Gunung Api Contoh",
        wa: "Yth. {{name}}, status {{volcano}} naik menjadi {{level}} sejak {{date}} pukul {{time}}. Warga dalam radius {{distance_km}} km dari puncak agar mengikuti arahan petugas. Balas 1 bila pesan ini sudah diterima.",
        wa_status: "approved",
        sms: "STATUS {{volcano}}: {{level}} sejak {{date}} {{time}}. Radius {{distance_km}} km dari puncak: ikuti arahan petugas. Balas 1 bila diterima.",
        tg: "*Status {{volcano}}: {{level}}*\nSejak {{date}} pukul {{time}}. Warga dalam radius {{distance_km}} km dari puncak agar mengikuti arahan petugas.",
      },
      {
        language: "en",
        subject: "{{volcano}} activity level raised to {{level}}",
        email:
          "Dear {{name}},\n\nAs of {{date}} at {{time}} the activity level of {{volcano}} is raised to {{level}}.\n\nPeople within {{distance_km}} km of the summit should follow the instructions of local officers and prepare to evacuate.\n\nRegards,\nSample Volcano Observatory",
        wa: "Dear {{name}}, the activity level of {{volcano}} is raised to {{level}} as of {{date}} {{time}}. Within {{distance_km}} km of the summit, follow local officers' instructions. Reply 1 to confirm you received this.",
        wa_status: "approved",
        sms: "{{volcano}} LEVEL {{level}} from {{date}} {{time}}. Within {{distance_km}} km of the summit follow officers' instructions. Reply 1 to confirm.",
        tg: "*{{volcano}}: {{level}}*\nAs of {{date}} {{time}}. Within {{distance_km}} km of the summit, follow local officers' instructions.",
      },
    ],
  },
  {
    id: "tpl-ash",
    name: "Ash fall advisory",
    purpose: "ashfall",
    priority: "advisory",
    status: "approved",
    variants: [
      {
        language: "id",
        subject: "Imbauan hujan abu di {{area}}",
        email:
          "Yth. {{name}},\n\nHujan abu tipis berpotensi terjadi di {{area}} pada {{date}}. Gunakan masker, tutup sumber air, dan kurangi kegiatan di luar ruangan.\n\nObservatorium Gunung Api Contoh",
        wa: "Imbauan hujan abu: {{area}} berpotensi terkena hujan abu tipis pada {{date}}. Gunakan masker, tutup sumber air, dan kurangi kegiatan di luar ruangan.",
        wa_status: "approved",
        sms: "HUJAN ABU {{area}} {{date}}: pakai masker, tutup sumber air, kurangi kegiatan di luar.",
        tg: "*Imbauan hujan abu*\n{{area}}, {{date}}. Gunakan masker, tutup sumber air, kurangi kegiatan di luar ruangan.",
      },
      {
        language: "en",
        subject: "Ash fall advisory for {{area}}",
        email: "Dear {{name}},\n\nLight ash fall is possible in {{area}} on {{date}}. Wear a mask, cover water supplies and limit time outdoors.\n\nSample Volcano Observatory",
        wa: "Ash fall advisory: light ash fall is possible in {{area}} on {{date}}. Wear a mask, cover water supplies and limit time outdoors.",
        wa_status: "pending",
        sms: "ASH FALL {{area}} {{date}}: wear a mask, cover water, limit time outdoors.",
        tg: "*Ash fall advisory*\n{{area}}, {{date}}. Wear a mask, cover water supplies and limit time outdoors.",
      },
    ],
  },
  {
    id: "tpl-road",
    name: "Road closure",
    purpose: "road_closure",
    priority: "advisory",
    status: "approved",
    variants: [
      {
        language: "id",
        subject: "Penutupan jalan {{road}}",
        email: "Yth. {{name}},\n\nJalan {{road}} ditutup sejak {{date}} pukul {{time}} karena aliran lahar. Gunakan jalur alternatif yang ditunjuk petugas.\n\nObservatorium Gunung Api Contoh",
        wa: "Info penutupan jalan: {{road}} ditutup sejak {{date}} {{time}} karena lahar. Gunakan jalur alternatif. Info lengkap: http://example.org/jalan",
        wa_status: "rejected",
        wa_reason: "url_insecure",
        sms: "JALAN DITUTUP: {{road}} sejak {{date}} {{time}} (lahar). Gunakan jalur alternatif.",
        tg: "*Penutupan jalan*\n{{road}} ditutup sejak {{date}} {{time}} karena aliran lahar.",
      },
    ],
  },
  {
    id: "tpl-evac",
    name: "Evacuation order",
    purpose: "evacuation",
    priority: "emergency",
    status: "approved",
    variants: [
      {
        language: "id",
        subject: "PERINTAH EVAKUASI: {{area}}",
        email: "PERINTAH EVAKUASI\n\nWarga {{area}} segera mengungsi ke {{venue}}. Ikuti jalur evakuasi dan arahan petugas. Jangan kembali sampai ada pemberitahuan resmi.",
        wa: "PERINTAH EVAKUASI: warga {{area}} segera mengungsi ke {{venue}}. Ikuti jalur evakuasi dan arahan petugas. Jangan kembali sampai ada pemberitahuan resmi.",
        wa_status: "approved",
        sms: "EVAKUASI SEKARANG: warga {{area}} mengungsi ke {{venue}}. Ikuti jalur evakuasi dan arahan petugas.",
        tg: "*PERINTAH EVAKUASI*\nWarga {{area}} segera mengungsi ke {{venue}}.",
      },
    ],
  },
  {
    id: "tpl-drill",
    name: "Evacuation drill notice",
    purpose: "drill",
    priority: "routine",
    status: "in_review",
    variants: [
      {
        language: "id",
        subject: "Simulasi evakuasi {{date}}",
        email: "Yth. {{name}},\n\nSimulasi evakuasi akan diadakan pada {{date}} pukul {{time}} di {{area}}. Sirene akan dibunyikan; ini BUKAN keadaan darurat.\n\nTitik kumpul: {{venue}}.",
        wa: "Pemberitahuan: simulasi evakuasi di {{area}} pada {{date}} pukul {{time}}. Sirene akan berbunyi, ini BUKAN keadaan darurat. Titik kumpul: {{venue}}.",
        wa_status: "not_submitted",
        sms: "SIMULASI evakuasi {{area}} {{date}} {{time}}. Sirene berbunyi, BUKAN darurat. Titik kumpul {{venue}}.",
        tg: "",
      },
    ],
  },
  {
    id: "tpl-meeting",
    name: "Coordination meeting",
    purpose: "meeting",
    priority: "routine",
    status: "approved",
    variants: [
      {
        language: "id",
        subject: "Undangan rapat koordinasi {{date}}",
        email: "Yth. {{name}},\n\nKami mengundang {{organisation}} pada rapat koordinasi kesiapsiagaan {{volcano}} pada {{date}} pukul {{time}} di {{venue}}.\n\nMohon konfirmasi kehadiran dengan membalas surel ini.",
        wa: "Undangan rapat koordinasi kesiapsiagaan {{volcano}}: {{date}} pukul {{time}} di {{venue}}. Mohon konfirmasi kehadiran.",
        wa_status: "approved",
        sms: "",
        tg: "",
      },
      {
        language: "en",
        subject: "Coordination meeting on {{date}}",
        email: "Dear {{name}},\n\nWe invite {{organisation}} to the {{volcano}} preparedness meeting on {{date}} at {{time}}, {{venue}}.\n\nPlease reply to confirm attendance.",
        wa: "",
        wa_status: "not_submitted",
        sms: "",
        tg: "",
      },
    ],
  },
  {
    id: "tpl-monthly",
    name: "Monthly activity summary",
    purpose: "general",
    priority: "routine",
    status: "draft",
    variants: [
      {
        language: "en",
        subject: "{{volcano}} activity in {{date}}",
        email: "Dear {{name}},\n\nThe monthly summary of {{volcano}} activity is attached and published at {{link}}.\n\nSample Volcano Observatory",
        wa: "",
        wa_status: "not_submitted",
        sms: "",
        tg: "",
      },
    ],
  },
];
