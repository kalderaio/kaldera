import { Select } from "@kalderaio/ui";
import { useOT } from "../text";
import { useVolcano } from "./volcano";

/** Which volcano the page shows, kept in the address. Hidden when there is only one. */
export function VolcanoPicker() {
  const t = useOT();
  const { list, volcano, choose } = useVolcano();
  if (list.length < 2) return null;
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-fg-muted">{t("volcanoLabel")}</span>
      <Select width="auto" value={volcano?.id ?? ""} onChange={(e) => choose(e.target.value)} options={list.map((v) => ({ value: v.id, label: v.display_name || v.id }))} />
    </label>
  );
}
