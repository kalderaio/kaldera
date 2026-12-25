/**
 * The volcanic event reference for the catalogue's event type codes. Descriptions are qualitative on purpose: frequency bands and durations
 * are the usual textbook ranges, and an observatory's own thresholds (depth limits, durations) belong in its
 * procedures, not here. Colours and active types come live from the events service.
 */
import type { EventReference } from "./types";

export const EVENT_REFERENCE: EventReference[] = [
  {
    code: "VTA",
    name: { en: "Deep volcano-tectonic", id: "Vulkanik dalam" },
    aka: "VT-A",
    what: {
      en: "Brittle shear failure of rock in the volcanic edifice, at depth (kilometres below the summit): an earthquake like a small tectonic one, but caused by stress from the volcano's plumbing.",
      id: "Patahan getas batuan di tubuh gunung api pada kedalaman (beberapa kilometer di bawah puncak): gempa seperti gempa tektonik kecil, tetapi dipicu tegangan dari sistem magma gunung.",
    },
    looks: {
      en: "Impulsive P onset, a clear S arrival a little later, high frequencies (above about 5 Hz), short duration (seconds to a few tens of seconds). The S−P time is noticeably longer than for shallow events.",
      id: "Awal P impulsif, kedatangan S jelas beberapa saat kemudian, frekuensi tinggi (di atas sekitar 5 Hz), durasi pendek (detik hingga beberapa puluh detik). Selisih S−P terasa lebih panjang daripada peristiwa dangkal.",
    },
    means: {
      en: "Pressure changes at depth: fresh magma moving up, or the rock around the deeper conduit adjusting. A rise in VT-A, especially with VT-B and deformation, is an early sign of an intrusion.",
      id: "Perubahan tekanan di kedalaman: magma baru bergerak naik, atau batuan di sekitar konduit dalam menyesuaikan diri. Kenaikan VT-A, terlebih bersama VT-B dan deformasi, adalah tanda awal intrusi.",
    },
    pick: {
      en: "Pick P on the vertical component at the first motion; pick S on the horizontals. Both phases on several stations let the locator constrain depth.",
      id: "Pilih P pada komponen vertikal di gerakan pertama; pilih S pada komponen horizontal. Kedua fase di beberapa stasiun membantu lokator menentukan kedalaman.",
    },
    signature: { onset: "impulsive", seconds: 20, band: [5, 15], s: 2.2 },
  },
  {
    code: "VTB",
    name: { en: "Shallow volcano-tectonic", id: "Vulkanik dangkal" },
    aka: "VT-B",
    what: {
      en: "Volcano-tectonic failure close below the summit, at shallow depth in the upper conduit and dome region.",
      id: "Patahan vulkano-tektonik dekat di bawah puncak, di kedalaman dangkal pada bagian atas konduit dan kubah.",
    },
    looks: {
      en: "Sharp onset and high frequencies like VT-A, but P and S are close together or hard to separate, and the trace is often shorter.",
      id: "Awal tajam dan frekuensi tinggi seperti VT-A, tetapi P dan S berdekatan atau sulit dipisahkan, dan jejaknya sering lebih pendek.",
    },
    means: {
      en: "Stress in the shallow system: magma or gas pushing towards the surface. Often increases before and during dome growth.",
      id: "Tegangan di sistem dangkal: magma atau gas mendorong ke permukaan. Sering meningkat sebelum dan selama pertumbuhan kubah.",
    },
    pick: {
      en: "Pick P carefully at the first motion; mark S only where it is distinct. Without S the depth is poorly constrained.",
      id: "Pilih P dengan teliti di gerakan pertama; tandai S hanya bila jelas. Tanpa S, kedalaman kurang terkendala.",
    },
    signature: { onset: "impulsive", seconds: 14, band: [5, 15], s: 0.6 },
  },
  {
    code: "MP",
    name: { en: "Multiphase", id: "Fase banyak" },
    what: {
      en: "Events from the shallow dome and conduit, characteristic of dome growth: several overlapping phases rather than one clean earthquake.",
      id: "Peristiwa dari kubah dan konduit dangkal, khas saat kubah tumbuh: beberapa fase yang saling tumpang-tindih, bukan satu gempa yang bersih.",
    },
    looks: {
      en: "An emergent or moderately sharp start followed by several bursts of energy, intermediate frequencies, no clean S phase. Durations of the order of ten seconds or more.",
      id: "Awal emergen atau cukup tajam diikuti beberapa semburan energi, frekuensi menengah, tanpa fase S yang bersih. Durasi sekitar sepuluh detik atau lebih.",
    },
    means: {
      en: "Magma extruding and the dome deforming. Sustained high MP counts track active dome growth and the material available for rockfalls and pyroclastic density currents.",
      id: "Magma keluar dan kubah berubah bentuk. Jumlah MP yang tinggi dan bertahan menandai pertumbuhan kubah aktif dan material yang tersedia untuk guguran dan awan panas.",
    },
    pick: {
      en: "Pick the first P where it is clear; do not force an S pick. Classify by the multiple bursts, not by amplitude.",
      id: "Pilih P pertama bila jelas; jangan memaksakan pilihan S. Klasifikasikan dari semburan berganda, bukan dari amplitudo.",
    },
    signature: { onset: "emergent", seconds: 22, band: [3, 8], bursts: 3 },
  },
  {
    code: "LF",
    name: { en: "Low-frequency", id: "Frekuensi rendah" },
    what: {
      en: "Events dominated by low frequencies, generally attributed to fluid (magma, gas, water) resonating in cracks and conduits rather than rock breaking.",
      id: "Peristiwa yang didominasi frekuensi rendah, umumnya dikaitkan dengan fluida (magma, gas, air) yang beresonansi di rekahan dan konduit, bukan batuan yang patah.",
    },
    looks: {
      en: "Emergent onset, no clear S, energy mostly between about 1 and 5 Hz, often with a ringing (monochromatic) coda.",
      id: "Awal emergen, tanpa S yang jelas, energi kebanyakan antara sekitar 1 dan 5 Hz, sering dengan coda berdering (monokromatik).",
    },
    means: {
      en: "Fluid pressure in the shallow system. Swarms of LF events can precede explosions or dome collapse.",
      id: "Tekanan fluida di sistem dangkal. Kerumunan peristiwa LF dapat mendahului letusan atau runtuhnya kubah.",
    },
    pick: {
      en: "The onset is gradual: pick where the signal first rises above the noise on the clearest station, with a larger uncertainty.",
      id: "Awalnya bertahap: pilih saat sinyal pertama kali naik di atas derau pada stasiun yang paling jelas, dengan ketidakpastian lebih besar.",
    },
    signature: { onset: "emergent", seconds: 20, band: [1, 4] },
  },
  {
    code: "ROCKFALL",
    name: { en: "Rockfall", id: "Guguran" },
    aka: "guguran",
    what: {
      en: "Lava blocks and debris falling and rolling from the dome or lava front down the slope.",
      id: "Bongkahan lava dan material yang jatuh dan bergulir dari kubah atau ujung aliran lava menuruni lereng.",
    },
    looks: {
      en: "No impulsive onset: the amplitude grows slowly to a broad maximum and decays (a spindle or cigar-shaped envelope), high frequencies, durations from tens of seconds to minutes. Stations nearest the path see it largest.",
      id: "Tanpa awal impulsif: amplitudo naik perlahan ke puncak lebar lalu meluruh (selubung berbentuk kumparan atau cerutu), frekuensi tinggi, durasi puluhan detik hingga menit. Stasiun terdekat lintasan merekam paling besar.",
    },
    means: {
      en: "The dome or lava front is unstable. Counts and durations of rockfalls, with visual observation of their runout, track dome growth and collapse.",
      id: "Kubah atau ujung lava tidak stabil. Jumlah dan durasi guguran, bersama pengamatan visual jarak luncurnya, menandai pertumbuhan dan keruntuhan kubah.",
    },
    pick: {
      en: "Mark the event window from the first rise to the end of the coda; duration matters more than a phase pick. Note the observed direction and distance if seen.",
      id: "Tandai jendela peristiwa dari kenaikan pertama hingga akhir coda; durasi lebih penting daripada pilihan fase. Catat arah dan jarak luncur bila teramati.",
    },
    signature: { onset: "emergent", seconds: 60, band: [5, 20], spindle: true },
  },
  {
    code: "AWANPANAS",
    name: { en: "Pyroclastic density current", id: "Awan panas guguran" },
    aka: "awan panas",
    what: {
      en: "A hot, fast flow of gas and volcanic fragments from a collapsing dome or lava front (a block-and-ash flow).",
      id: "Aliran panas dan cepat berupa gas dan fragmen vulkanik dari kubah atau ujung lava yang runtuh (aliran blok-dan-abu).",
    },
    looks: {
      en: "Like a large rockfall but longer and stronger: a slow rise, a long broad maximum lasting minutes, and a long decay, seen on every station.",
      id: "Seperti guguran besar tetapi lebih lama dan lebih kuat: kenaikan perlahan, puncak lebar yang berlangsung menit, dan peluruhan panjang, terekam di semua stasiun.",
    },
    means: {
      en: "A hazardous event. Its seismic duration and amplitude, with the observed runout distance and direction, feed the hazard assessment and warnings.",
      id: "Peristiwa berbahaya. Durasi dan amplitudo seismiknya, bersama jarak dan arah luncur yang teramati, menjadi masukan penilaian bahaya dan peringatan.",
    },
    pick: {
      en: "Mark the whole duration. Confirm with visual observation or cameras where possible; record the runout in the note.",
      id: "Tandai seluruh durasi. Pastikan dengan pengamatan visual atau kamera bila memungkinkan; catat jarak luncur di catatan.",
    },
    signature: { onset: "emergent", seconds: 120, band: [2, 15], spindle: true },
  },
  {
    code: "GASBURST",
    name: { en: "Gas burst", id: "Hembusan" },
    aka: "hembusan",
    what: {
      en: "A short emission of gas (and sometimes ash) from the vent.",
      id: "Pelepasan gas (kadang disertai abu) yang singkat dari kawah.",
    },
    looks: {
      en: "Emergent, low to intermediate frequencies, a short to moderate duration, often stronger on the stations nearest the vent.",
      id: "Emergen, frekuensi rendah hingga menengah, durasi singkat hingga sedang, sering lebih kuat di stasiun terdekat kawah.",
    },
    means: {
      en: "The shallow system is open and degassing. Changes in their rate, together with gas measurements, show how the pressure is being released.",
      id: "Sistem dangkal terbuka dan melepaskan gas. Perubahan lajunya, bersama pengukuran gas, menunjukkan cara tekanan dilepaskan.",
    },
    pick: {
      en: "Mark the window; a P pick is usually not meaningful. Note any plume seen.",
      id: "Tandai jendelanya; pilihan P biasanya tidak bermakna. Catat kolom asap bila terlihat.",
    },
    signature: { onset: "emergent", seconds: 25, band: [1, 6] },
  },
  {
    code: "TREMOR",
    name: { en: "Volcanic tremor", id: "Tremor" },
    what: {
      en: "A continuous seismic signal lasting minutes to days, from sustained movement of fluids or a rapid sequence of small events.",
      id: "Sinyal seismik menerus selama menit hingga hari, dari pergerakan fluida yang berkelanjutan atau rangkaian cepat peristiwa kecil.",
    },
    looks: {
      en: "No clear start or end within a window, low frequencies, either harmonic (steady spectral lines) or spasmodic (irregular). Shows as a thickened band on the helicorder.",
      id: "Tanpa awal atau akhir yang jelas dalam satu jendela, frekuensi rendah, harmonik (garis spektral tetap) atau spasmodik (tidak teratur). Tampak sebagai pita menebal di helikorder.",
    },
    means: {
      en: "Sustained fluid movement. Rising tremor amplitude (watch RSAM) often accompanies or precedes eruptive activity.",
      id: "Pergerakan fluida yang berkelanjutan. Amplitudo tremor yang naik (pantau RSAM) sering menyertai atau mendahului aktivitas erupsi.",
    },
    pick: {
      en: "Mark the episode's start and end on the helicorder; use the spectrogram to see whether it is harmonic.",
      id: "Tandai awal dan akhir episode di helikorder; gunakan spektrogram untuk melihat apakah harmonik.",
    },
    signature: { onset: "emergent", seconds: 40, band: [1, 3], continuous: true },
  },
  {
    code: "EXPLOSION",
    name: { en: "Explosion", id: "Letusan" },
    what: {
      en: "A sudden release of pressure at the vent that ejects gas, ash and rock.",
      id: "Pelepasan tekanan mendadak di kawah yang melontarkan gas, abu, dan batuan.",
    },
    looks: {
      en: "A sharp seismic onset, often a low-frequency component, and a later air-coupled arrival (the sound wave travelling through the air at about 340 m/s reaching the ground near the station).",
      id: "Awal seismik tajam, sering dengan komponen frekuensi rendah, dan kedatangan terkopel udara yang lebih lambat (gelombang suara yang merambat di udara sekitar 340 m/s mencapai tanah dekat stasiun).",
    },
    means: {
      en: "An eruption is under way. Confirm with infrasound, cameras and visual observation, and follow the observatory's warning procedure.",
      id: "Erupsi sedang berlangsung. Pastikan dengan infrasonik, kamera, dan pengamatan visual, lalu ikuti prosedur peringatan observatorium.",
    },
    pick: {
      en: "Pick the seismic onset; mark the whole window including the air wave. Note the column height if observed.",
      id: "Pilih awal seismik; tandai seluruh jendela termasuk gelombang udara. Catat tinggi kolom bila teramati.",
    },
    signature: { onset: "impulsive", seconds: 30, band: [1, 10], airwave: 8 },
  },
  {
    code: "TECT",
    name: { en: "Local tectonic", id: "Tektonik lokal" },
    what: {
      en: "An earthquake on a regional fault near the volcano, not caused by the volcano itself.",
      id: "Gempa pada sesar regional dekat gunung api, bukan disebabkan gunung itu sendiri.",
    },
    looks: {
      en: "Clear P and S like a VT, but usually a longer S−P time and stations showing it at more similar sizes than a summit source would. Confirm with the regional network's catalogue.",
      id: "P dan S jelas seperti VT, tetapi biasanya selisih S−P lebih panjang dan ukurannya lebih seragam di semua stasiun dibanding sumber di puncak. Pastikan dengan katalog jaringan regional.",
    },
    means: {
      en: "Not volcanic activity in itself, but strong regional shaking can disturb a volcano, so it is recorded.",
      id: "Bukan aktivitas vulkanik, tetapi guncangan regional yang kuat dapat mengganggu gunung api, sehingga dicatat.",
    },
    pick: {
      en: "Pick P and S; classify as tectonic rather than VT when the location or the regional catalogue puts it off the volcano.",
      id: "Pilih P dan S; klasifikasikan sebagai tektonik, bukan VT, bila lokasi atau katalog regional menempatkannya di luar gunung.",
    },
    signature: { onset: "impulsive", seconds: 40, band: [2, 10], s: 6 },
  },
  {
    code: "TELE",
    name: { en: "Teleseism", id: "Tektonik jauh" },
    what: {
      en: "A large, distant earthquake whose waves reach the network after travelling through the Earth.",
      id: "Gempa besar yang jauh, gelombangnya mencapai jaringan setelah merambat melalui bumi.",
    },
    looks: {
      en: "Low frequencies, a long duration of minutes, and nearly the same arrival time and shape on every station.",
      id: "Frekuensi rendah, durasi panjang hingga menit, dan waktu tiba serta bentuk hampir sama di semua stasiun.",
    },
    means: {
      en: "Not volcanic. Recorded so it is not mistaken for tremor or a volcanic swarm.",
      id: "Bukan vulkanik. Dicatat agar tidak dikira tremor atau kerumunan vulkanik.",
    },
    pick: {
      en: "Mark the window; check a global catalogue for the source.",
      id: "Tandai jendelanya; periksa katalog global untuk sumbernya.",
    },
    signature: { onset: "emergent", seconds: 90, band: [0.5, 2] },
  },
  {
    code: "LAHAR",
    name: { en: "Lahar", id: "Lahar" },
    what: {
      en: "A volcanic mudflow or debris flow down a river valley, often after heavy rain on fresh deposits.",
      id: "Aliran lumpur atau bahan rombakan vulkanik menuruni lembah sungai, sering setelah hujan lebat di atas endapan baru.",
    },
    looks: {
      en: "A long, high-frequency, slowly varying signal lasting many minutes to hours, strongest on stations near the affected river.",
      id: "Sinyal frekuensi tinggi yang panjang dan berubah perlahan, berlangsung puluhan menit hingga jam, paling kuat di stasiun dekat sungai yang terdampak.",
    },
    means: {
      en: "A hazard downstream. Pass it on according to the lahar warning procedure.",
      id: "Bahaya di hilir. Teruskan sesuai prosedur peringatan lahar.",
    },
    pick: {
      en: "Mark the start and end; note the river and any rain observation.",
      id: "Tandai awal dan akhir; catat sungai dan pengamatan hujan.",
    },
    signature: { onset: "emergent", seconds: 120, band: [5, 20], spindle: true },
  },
  {
    code: "SOUND",
    name: { en: "Sound", id: "Suara" },
    what: {
      en: "A sound heard at the observation post (rumbling, a boom), recorded as an observation and, where possible, tied to the seismic signal.",
      id: "Suara yang terdengar di pos pengamatan (gemuruh, dentuman), dicatat sebagai pengamatan dan bila mungkin dikaitkan dengan sinyal seismik.",
    },
    looks: {
      en: "Depends on the source; an air-coupled signal may show on stations near the vent.",
      id: "Bergantung pada sumbernya; sinyal terkopel udara dapat tampak di stasiun dekat kawah.",
    },
    means: {
      en: "Reports from the observation posts complement the instruments.",
      id: "Laporan dari pos pengamatan melengkapi instrumen.",
    },
    pick: {
      en: "Mark the time it was heard; describe it in the note.",
      id: "Tandai waktu terdengar; jelaskan di catatan.",
    },
    signature: { onset: "impulsive", seconds: 16, band: [1, 8], airwave: 3 },
  },
  {
    code: "UNKNOWN",
    name: { en: "Unknown", id: "Tidak diketahui" },
    what: {
      en: "A real signal an analyst cannot assign to a type with confidence.",
      id: "Sinyal nyata yang tidak dapat dipastikan jenisnya oleh analis.",
    },
    looks: {
      en: "Anything that does not fit the other types.",
      id: "Apa saja yang tidak cocok dengan jenis lain.",
    },
    means: {
      en: "Better than a wrong type: it can be reviewed later, and a growing number of unknowns is worth a look.",
      id: "Lebih baik daripada jenis yang salah: dapat ditinjau kemudian, dan jumlah yang terus bertambah patut diperiksa.",
    },
    pick: {
      en: "Mark the window and the picks you are sure of, and say in the note what you saw.",
      id: "Tandai jendela dan pilihan yang Anda yakini, dan tulis di catatan apa yang Anda lihat.",
    },
    signature: { onset: "emergent", seconds: 20, band: [2, 8] },
  },
  {
    code: "AUTO",
    name: { en: "Automatic, unclassified", id: "Otomatis, belum diklasifikasi" },
    what: {
      en: "A detection made by the platform's detector (STA/LTA with AIC onset refinement) or the machine-learning picker, not yet classified by an analyst.",
      id: "Deteksi oleh detektor platform (STA/LTA dengan penyempurnaan awal AIC) atau pemilih pembelajaran mesin, belum diklasifikasi analis.",
    },
    looks: {
      en: "Anything: the detector only knows that energy rose on several stations at once. Its picks are P onsets, and its window may be shorter or longer than the event.",
      id: "Apa saja: detektor hanya tahu energi naik di beberapa stasiun bersamaan. Pilihannya adalah awal P, dan jendelanya bisa lebih pendek atau lebih panjang dari peristiwa.",
    },
    means: {
      en: "Work waiting for an analyst. Counted as awaiting review on the Events page until it is classified or rejected.",
      id: "Pekerjaan yang menunggu analis. Dihitung sebagai menunggu tinjauan di halaman Peristiwa sampai diklasifikasi atau ditolak.",
    },
    pick: {
      en: "Open it in the Picker, check the window and the picks, choose the type, and save; reject false detections (noise, a tectonic event outside the volcano if your procedure says so).",
      id: "Buka di Pemilih, periksa jendela dan pilihan, pilih jenisnya, lalu simpan; tolak deteksi palsu (derau, gempa tektonik di luar gunung bila prosedur menyatakan demikian).",
    },
    signature: { onset: "impulsive", seconds: 18, band: [2, 12] },
  },
];

/** The colours the catalogue starts with (migration 0001), for when the events service cannot be asked. */
export const DEFAULT_COLORS: Record<string, string> = {
  VTA: "#d6336c",
  VTB: "#f76707",
  MP: "#3b5bdb",
  LF: "#e8a400",
  ROCKFALL: "#2f9e44",
  AWANPANAS: "#c92a2a",
  GASBURST: "#0ca678",
  TREMOR: "#1c7ed6",
  EXPLOSION: "#9c36b5",
  TECT: "#5c7cfa",
  TELE: "#748ffc",
  LAHAR: "#795548",
  SOUND: "#868e96",
  UNKNOWN: "#adb5bd",
  AUTO: "#495057",
};

export function referenceFor(code: string): EventReference | undefined {
  return EVENT_REFERENCE.find((r) => r.code === code);
}
