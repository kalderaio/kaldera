/** The vocabulary's recent changes: who did what, when. */
import { formatRelative, useT } from "@openkaldera/app-sdk";
import { Card, CardHeader } from "@openkaldera/ui";
import { useTypeChanges } from "../api/eventTypes";
import { settingsMessages } from "../messages";

export function TypeHistory() {
  const t = useT(settingsMessages);
  const q = useTypeChanges();
  const list = q.data ?? [];
  return (
    <Card>
      <CardHeader title={t("historyTitle")} />
      {list.length === 0 ? (
        <p className="px-4 py-3 text-sm text-fg-muted">{t("historyEmpty")}</p>
      ) : (
        <ol className="divide-y divide-line">
          {list.map((c) => (
            <li key={c.seq} className="px-4 py-2 text-sm">
              <span className="font-medium text-fg">{c.actor}</span>{" "}
              <span className="text-fg-muted">{t(`action_${c.action}` as "action_create")}</span>{" "}
              {c.code && <span className="font-mono text-xs font-semibold text-fg">{c.code}</span>}
              <span className="block text-xs text-fg-muted">{formatRelative(c.at)}</span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
