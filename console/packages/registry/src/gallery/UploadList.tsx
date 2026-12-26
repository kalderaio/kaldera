import { AlertCircle, CheckCircle2, Clock, LoaderCircle } from "lucide-react";
import { formatBytes, useT } from "@openkaldera/i18n";
import { Button } from "@openkaldera/ui";
import { registryMessages } from "../messages";
import type { Upload } from "./useUploads";

const ICON = { waiting: Clock, uploading: LoaderCircle, done: CheckCircle2, failed: AlertCircle } as const;
const TONE = { waiting: "text-fg-muted", uploading: "text-accent", done: "text-ok", failed: "text-bad" } as const;
const LABEL = { waiting: "uploadWaiting", uploading: "uploadUploading", done: "uploadDone", failed: "uploadFailed" } as const;

/** The uploads of this visit: each file's state, and why a file was refused. */
export function UploadList({ uploads, typeError, onClear }: { uploads: Upload[]; typeError: string; onClear: () => void }) {
  const t = useT(registryMessages);
  const finished = uploads.some((u) => u.state === "done" || u.state === "failed");
  const reason = (u: Upload) => {
    if (!u.error) return null;
    if (u.error === "type") return typeError;
    if (u.error.startsWith("size:")) return t("uploadSizeError", { limit: Number(u.error.slice(5)) });
    return u.error;
  };
  return (
    <section aria-label={t("uploadsTitle")} className="border-b border-line bg-surface-2/40 px-5 py-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className="text-xs font-semibold text-fg-muted">{t("uploadsTitle")}</h3>
        {finished && (
          <Button variant="ghost" size="sm" onClick={onClear}>
            {t("uploadsClear")}
          </Button>
        )}
      </div>
      <ul className="flex flex-col gap-1.5" aria-live="polite">
        {uploads.map((u) => {
          const Icon = ICON[u.state];
          const why = reason(u);
          return (
            <li key={u.key} className="flex items-start gap-2 text-sm">
              <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${TONE[u.state]} ${u.state === "uploading" ? "animate-spin" : ""}`} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-fg" title={u.name}>
                  {u.name} <span className="text-xs text-fg-muted tabular-nums">· {formatBytes(u.size)}</span>
                </span>
                {why && <span className="block text-xs text-bad">{why}</span>}
              </span>
              <span className={`shrink-0 text-xs ${TONE[u.state]}`}>{t(LABEL[u.state])}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
