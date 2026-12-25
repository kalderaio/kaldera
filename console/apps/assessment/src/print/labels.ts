/**
 * The printed report's labels. The document is bilingual whatever the reader's interface language,
 * so these are fixed pairs, Indonesian first as published, not entries of the interface's message catalogue.
 */
export const PRINT = {
  title: ["Laporan Aktivitas Gunung", "Volcanic Activity Report"],
  kindDaily: ["Harian", "Daily"],
  kindWeekly: ["Mingguan", "Weekly"],
  kindSpecial: ["Khusus", "Special"],
  period: ["Periode", "Period"],
  level: ["Tingkat aktivitas", "Alert level"],
  levelChanged: ["Diubah dari", "Changed from"],
  levelKept: ["Tetap", "Unchanged"],
  levelNone: ["Belum ditetapkan", "Not set"],
  summary: ["Ringkasan", "Summary"],
  interpretation: ["Analisis", "Interpretation"],
  recommendations: ["Rekomendasi", "Recommendations"],
  seismicity: ["Kegempaan", "Seismicity"],
  type: ["Jenis", "Type"],
  count: ["Jumlah", "Count"],
  previous: ["Periode sebelumnya", "Previous period"],
  total: ["Total", "Total"],
  energy: ["Energi seismik", "Seismic energy"],
  largest: ["Gempa terbesar", "Largest event"],
  located: ["Hiposenter", "Hypocentres"],
  depth: ["Kedalaman (min – median – maks)", "Depth (min – median – max)"],
  alerts: ["Peringatan aktivitas", "Activity alerts"],
  none: ["Tidak ada", "None"],
  author: ["Penyusun", "Prepared by"],
  reviewer: ["Pemeriksa", "Reviewed by"],
  published: ["Diterbitkan", "Published"],
  draft: ["DRAF — belum diterbitkan", "DRAFT — not published"],
  inReview: ["DALAM PEMERIKSAAN — belum diterbitkan", "IN REVIEW — not published"],
  withdrawn: ["DITARIK", "WITHDRAWN"],
  evidence: ["Data dihitung", "Evidence computed"],
  unreviewed: ["deteksi otomatis belum diperiksa", "automatic detections not yet reviewed"],
  times: ["Waktu dalam", "Times in"],
} as const;

export type PrintKey = keyof typeof PRINT;

/** "Indonesian / English". */
export function both(k: PrintKey): string {
  return `${PRINT[k][0]} / ${PRINT[k][1]}`;
}
