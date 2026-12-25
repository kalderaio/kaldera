/** Downloads QuakeML 1.2 with the session's token; reports a failure next to the button. */
import { useState } from "react";
import { Download } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { Button } from "@openkaldera/ui";
import { downloadQuakeml } from "../api";
import { pickerMessages } from "../messages";

export function QuakemlButton({ url, filename, variant = "secondary" }: { url: string; filename: string; variant?: "secondary" | "ghost" }) {
  const t = useT(pickerMessages);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        size="sm"
        variant={variant}
        loading={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await downloadQuakeml(url, filename);
          } catch (e) {
            setError(t("exportFailed", { message: e instanceof Error ? e.message : String(e) }));
          } finally {
            setBusy(false);
          }
        }}
      >
        {!busy && <Download aria-hidden className="size-4" />}
        {t("exportQuakeml")}
      </Button>
      {error && <span role="alert" className="text-xs text-bad">{error}</span>}
    </span>
  );
}
