/** The document's own words, in the language it is written in, which may not be the console's. */
import { ACTIVITY_KINDS, type Direction } from "../api/schemas";

type Words = {
  type: string; name: string; now: string; before: string; total: string;
  kind: string; toward: string; count: string; runout: string;
  river: string; rain: string;
  line: string; min: string; max: string; change: string;
  noData: string; quakesPerDay: string; quakesPerHour: string; metres: string; plume: string; rainMm: string;
  page: string; of: string; draft: string; signed: (who: string, when: string) => string; correction: (n: number, note: string) => string; superseded: string;
  logo: string; picture: string;
  kinds: Record<(typeof ACTIVITY_KINDS)[number], string>;
  dirs: Record<Direction, string>;
};

export const WORDS: Record<"en" | "id", Words> = {
  en: {
    type: "Type", name: "Name", now: "This period", before: "Period before", total: "Total",
    kind: "Kind", toward: "Toward", count: "Count", runout: "Longest run-out (m)",
    river: "River", rain: "Rain (mm)",
    line: "Line", min: "Shortest (m)", max: "Longest (m)", change: "Change (mm)",
    noData: "No data for this period", quakesPerDay: "Earthquakes per day", quakesPerHour: "Earthquakes per hour", metres: "Length (m)", plume: "Plume height (m)", rainMm: "Rain (mm)",
    page: "Page", of: "of", draft: "Draft, not signed", signed: (who, when) => `Signed by ${who}, ${when}`,
    correction: (n, note) => `Correction of version ${n}: ${note}`, superseded: "A later correction replaces this report",
    logo: "Logo", picture: "Picture",
    kinds: { avalanche: "Avalanche", rockfall: "Rockfall", pyroclastic_flow: "Pyroclastic flow" },
    dirs: { N: "North", NE: "North-east", E: "East", SE: "South-east", S: "South", SW: "South-west", W: "West", NW: "North-west" },
  },
  id: {
    type: "Jenis", name: "Nama", now: "Periode ini", before: "Periode sebelumnya", total: "Jumlah",
    kind: "Jenis", toward: "Ke arah", count: "Jumlah", runout: "Jarak luncur terjauh (m)",
    river: "Sungai", rain: "Hujan (mm)",
    line: "Garis", min: "Terpendek (m)", max: "Terpanjang (m)", change: "Perubahan (mm)",
    noData: "Tidak ada data untuk periode ini", quakesPerDay: "Gempa per hari", quakesPerHour: "Gempa per jam", metres: "Panjang (m)", plume: "Tinggi kepulan (m)", rainMm: "Hujan (mm)",
    page: "Halaman", of: "dari", draft: "Draf, belum ditandatangani", signed: (who, when) => `Ditandatangani oleh ${who}, ${when}`,
    correction: (n, note) => `Koreksi atas versi ${n}: ${note}`, superseded: "Laporan ini digantikan oleh koreksi yang lebih baru",
    logo: "Logo", picture: "Gambar",
    kinds: { avalanche: "Guguran", rockfall: "Runtuhan batu", pyroclastic_flow: "Awan panas" },
    dirs: { N: "Utara", NE: "Timur laut", E: "Timur", SE: "Tenggara", S: "Selatan", SW: "Barat daya", W: "Barat", NW: "Barat laut" },
  },
};

export const docNumber = (v: number, lang: "en" | "id", digits = 0) => new Intl.NumberFormat(lang === "id" ? "id-ID" : "en-GB", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
export const docDate = (iso: string, lang: "en" | "id", timeZone: string, short = false) =>
  new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-GB", { day: "numeric", month: short ? "short" : "long", ...(short ? {} : { year: "numeric" }), timeZone }).format(new Date(iso));
