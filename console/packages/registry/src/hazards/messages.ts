import { defineMessages } from "@openkaldera/i18n";

export const hazardMessages = defineMessages("hazards", {
  en: {
    zones: "Hazard zones",
    failed: "The hazard zones could not be loaded.",
    issuedBy: "{title}. {source}, issued {date}.",
    short: "Where flows could reach, not where they are now. Issued {date}.",
    planning: "A planning map: it shows where flows could reach, not where they are now.",
  },
  id: {
    zones: "Kawasan rawan bencana",
    failed: "Kawasan rawan bencana tidak dapat dimuat.",
    issuedBy: "{title}. {source}, terbit {date}.",
    short: "Ke mana aliran dapat mencapai, bukan posisinya sekarang. Terbit {date}.",
    planning: "Peta perencanaan: menunjukkan ke mana aliran dapat mencapai, bukan posisinya sekarang.",
  },
});
