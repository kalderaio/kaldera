import { RefreshCw } from "lucide-react";
import { Alert, Button } from "@openkaldera/ui";
import { useT } from "@openkaldera/i18n";
import { shellMessages } from "./messages";

/** A newer release is served: offer a reload, never reload by itself (the user may be in the middle of something). */
export function UpdateBanner({ release, onDismiss, reload = () => window.location.reload() }: { release: string; onDismiss: () => void; reload?: () => void }) {
  const t = useT(shellMessages);
  return (
    <Alert
      type="info"
      onDismiss={onDismiss}
      action={
        <Button size="sm" variant="secondary" onClick={reload}>
          <RefreshCw aria-hidden className="size-3.5" />
          {t("updateReload")}
        </Button>
      }
    >
      {t("updateAvailable", { release })}
    </Alert>
  );
}
