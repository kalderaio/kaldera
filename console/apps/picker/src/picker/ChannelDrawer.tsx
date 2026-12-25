/** Choosing and ordering the seismogram's channels; the Done button stays in view at the bottom. */
import { useMemo, useState } from "react";
import clsx from "clsx";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { shortLabel, type Channel } from "@openkaldera/sdk";
import { Button, Checkbox, Drawer, IconButton, inputClass } from "@openkaldera/ui";
import { pickerMessages } from "../messages";
import { MAX_TRACKS } from "../shared/util";

export function ChannelDrawer({ open, onClose, channels, selected, onChange }: { open: boolean; onClose: () => void; channels: Channel[]; selected: string[]; onChange: (sids: string[]) => void }) {
  const t = useT(pickerMessages);
  const [query, setQuery] = useState("");
  const bySid = useMemo(() => new Map(channels.map((c) => [c.sid, c])), [channels]);
  const set = new Set(selected);
  const full = selected.length >= MAX_TRACKS;
  const stations = useMemo(() => {
    const m = new Map<string, Channel[]>();
    for (const c of channels) {
      if (query && !`${c.station} ${c.channel} ${c.code}`.toLowerCase().includes(query.toLowerCase())) continue;
      m.set(c.stationKey, [...(m.get(c.stationKey) ?? []), c]);
    }
    return [...m];
  }, [channels, query]);
  const toggle = (sid: string, on: boolean) => {
    if (on && full) return;
    onChange(on ? [...selected, sid] : selected.filter((s) => s !== sid));
  };
  const move = (i: number, d: -1 | 1) => {
    const next = [...selected];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    onChange(next);
  };
  const name = (sid: string) => {
    const c = bySid.get(sid);
    return c ? shortLabel(c) : sid;
  };

  return (
    <Drawer open={open} title={t("channelsTitle")} onClose={onClose}>
      <div className="flex min-h-full flex-col">
        <div className="flex-1 space-y-5 p-5">
          <p className="text-sm text-fg-muted">{t("channelsHint", { max: MAX_TRACKS })}</p>

          <section aria-labelledby="ch-shown">
            <h3 id="ch-shown" className="type-eyebrow mb-1.5">{t("channelsShown", { count: selected.length, max: MAX_TRACKS })}</h3>
            {selected.length === 0 ? (
              <p className="rounded-lg border border-dashed border-line px-3 py-2 text-sm text-fg-muted">{t("channelsNone")}</p>
            ) : (
              <ol className="divide-y divide-line overflow-hidden rounded-lg border border-line">
                {selected.map((sid, i) => (
                  <li key={sid} className="flex items-center gap-2 py-1 pe-1 ps-3 text-sm">
                    <span className="w-5 shrink-0 text-end text-xs tabular-nums text-fg-subtle">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-fg">{name(sid)}</span>
                    <IconButton label={t("trackUp", { channel: name(sid) })} icon={ArrowUp} disabled={i === 0} onClick={() => move(i, -1)} />
                    <IconButton label={t("trackDown", { channel: name(sid) })} icon={ArrowDown} disabled={i === selected.length - 1} onClick={() => move(i, 1)} />
                    <IconButton label={t("trackRemove", { channel: name(sid) })} icon={X} onClick={() => toggle(sid, false)} />
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section aria-labelledby="ch-available">
            <h3 id="ch-available" className="type-eyebrow mb-1.5">{t("channelsAvailable")}</h3>
            <input className={clsx(inputClass, "mb-3")} aria-label={t("channels")} placeholder={t("channelsPlaceholder")} value={query} onChange={(e) => setQuery(e.target.value)} />
            {full && <p className="mb-3 text-xs text-warn">{t("channelsFull", { max: MAX_TRACKS })}</p>}
            <ul className="divide-y divide-line">
              {stations.map(([key, list]) => (
                <li key={key} className="flex items-start gap-3 py-2">
                  <span className="w-24 shrink-0 pt-0.5 font-mono text-xs font-semibold text-fg">{key}</span>
                  <div className="flex flex-1 flex-wrap gap-x-4 gap-y-1">
                    {list.map((c) => (
                      <Checkbox key={c.sid} checked={set.has(c.sid)} onChange={(on) => toggle(c.sid, on)}>
                        {c.location ? `${c.location}.` : ""}{c.channel}
                      </Checkbox>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <div className="sticky bottom-0 border-t border-line bg-surface px-5 py-3">
          <Button variant="primary" onClick={onClose}>{t("done")}</Button>
        </div>
      </div>
    </Drawer>
  );
}
