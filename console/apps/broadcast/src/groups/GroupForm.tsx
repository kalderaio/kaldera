import { useEffect, useMemo, useState } from "react";
import { clsx } from "clsx";
import { useNavigate } from "react-router";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, Dialog, ErrorState, Field, Input, Textarea } from "@openkaldera/ui";
import { useContacts, useGroups, useOrganisations, useSaveGroup } from "../api/hooks";
import { CHANNEL_KINDS, GROUP_COLOURS, LANGUAGES, ORG_TYPES, type Group, type GroupInput, type SegmentRules } from "../api/schemas";
import { emptyRules, matchesRules, rulesEmpty } from "../model/audience";
import { GROUP_HEX } from "../shared/ui";
import { fmt, useBT } from "../text";

/** Toggle buttons for picking several values of one rule. */
function Chips<T extends string>({ label, values, options, onChange }: { label: string; values: T[]; options: { value: T; label: string }[]; onChange: (v: T[]) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs font-medium text-fg">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const on = values.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? values.filter((v) => v !== o.value) : [...values, o.value])}
              className={clsx("rounded-full border px-2.5 py-1 text-xs", on ? "border-accent bg-accent-soft font-medium text-accent" : "border-line text-fg hover:bg-surface-2")}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

export function RulesEditor({ rules, onChange, self }: { rules: SegmentRules; onChange: (r: SegmentRules) => void; self?: string }) {
  const t = useBT();
  const contacts = useContacts();
  const orgs = useOrganisations();
  const groups = useGroups();
  const regions = [...new Set((contacts.data ?? []).map((c) => c.region).filter(Boolean))].sort();
  const set = <K extends keyof SegmentRules>(k: K, v: SegmentRules[K]) => onChange({ ...rules, [k]: v });
  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-fg-muted">{t("rulesHint")}</p>
      <Chips label={t("ruleRegions")} values={rules.regions} options={regions.map((r) => ({ value: r, label: r }))} onChange={(v) => set("regions", v)} />
      <Chips label={t("ruleOrgTypes")} values={rules.org_types} options={ORG_TYPES.map((x) => ({ value: x, label: t(`org_${x}`) }))} onChange={(v) => set("org_types", v)} />
      <Chips label={t("ruleOrganisations")} values={rules.organisations} options={(orgs.data ?? []).map((o) => ({ value: o.id, label: o.display_name }))} onChange={(v) => set("organisations", v)} />
      <Chips label={t("ruleGroups")} values={rules.groups} options={(groups.data ?? []).filter((g) => g.kind === "static" && g.id !== self).map((g) => ({ value: g.id, label: g.display_name }))} onChange={(v) => set("groups", v)} />
      <Chips label={t("ruleLanguages")} values={rules.languages} options={LANGUAGES.map((l) => ({ value: l, label: t(`lang_${l}`) }))} onChange={(v) => set("languages", v)} />
      <Chips label={t("ruleChannels")} values={rules.has_channel} options={CHANNEL_KINDS.map((c) => ({ value: c, label: t(`ch_${c}`) }))} onChange={(v) => set("has_channel", v)} />
    </div>
  );
}

const blank = (g: Group | null, kind: "static" | "dynamic"): GroupInput => ({
  display_name: g?.display_name ?? "",
  description: g?.description ?? "",
  colour: g?.colour ?? "blue",
  kind: g?.kind ?? kind,
  rules: g?.rules ?? (kind === "dynamic" ? emptyRules() : null),
});

export function GroupForm({ open, group, kind = "static", onClose }: { open: boolean; group: Group | null; kind?: "static" | "dynamic"; onClose: () => void }) {
  const t = useBT();
  const notify = useNotify();
  const navigate = useNavigate();
  const save = useSaveGroup();
  const contacts = useContacts();
  const orgs = useOrganisations();
  const [d, setD] = useState(() => blank(group, kind));
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (open) {
      setD(blank(group, kind));
      setTried(false);
      save.reset();
    }
  }, [open, group?.id, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const count = useMemo(() => {
    if (d.kind !== "dynamic") return null;
    const map = new Map((orgs.data ?? []).map((o) => [o.id, o]));
    return (contacts.data ?? []).filter((c) => matchesRules(c, d.rules, map)).length;
  }, [d, contacts.data, orgs.data]);
  const nameError = tried && !d.display_name.trim() ? t("errName") : null;
  const rulesError = tried && d.kind === "dynamic" && rulesEmpty(d.rules) ? t("errRules") : null;
  const submit = () => {
    setTried(true);
    if (!d.display_name.trim() || (d.kind === "dynamic" && rulesEmpty(d.rules))) return;
    save.mutate(
      { id: group?.id, input: d },
      {
        onSuccess: (g) => {
          notify({ type: "success", header: t("groupSaved", { name: g.display_name }) });
          onClose();
          if (!group) navigate(`/broadcast/groups/${g.id}`);
        },
      },
    );
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={group ? t(d.kind === "dynamic" ? "editSegment" : "editGroup") : t(d.kind === "dynamic" ? "newSegment" : "newGroup")}
      description={d.kind === "dynamic" ? t("segmentExplain") : t("groupExplain")}
      footer={
        <>
          {count !== null && (
            <span role="status" className="me-auto text-sm text-fg">
              {t("segmentLiveCount", { count, formatted: fmt.num(count) })}
            </span>
          )}
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            {group ? t("saveChanges") : t("create")}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label={t("fGroupName")} error={nameError}>
          <Input value={d.display_name} onChange={(e) => setD({ ...d, display_name: e.target.value })} />
        </Field>
        <Field label={t("fDescription")} hint={t("optional")}>
          <Textarea rows={2} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} />
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-fg">{t("fColour")}</legend>
          <div className="flex flex-wrap gap-2">
            {GROUP_COLOURS.map((c) => (
              <label key={c} className="relative cursor-pointer" title={t(`colour_${c}`)}>
                <input type="radio" name="colour" className="peer sr-only" checked={d.colour === c} onChange={() => setD({ ...d, colour: c })} aria-label={t(`colour_${c}`)} />
                <span className="block size-7 rounded-full ring-offset-2 ring-offset-surface peer-checked:ring-2 peer-checked:ring-fg peer-focus-visible:ring-2 peer-focus-visible:ring-accent" style={{ background: GROUP_HEX[c] }} />
              </label>
            ))}
          </div>
        </fieldset>
        {d.kind === "dynamic" && d.rules && (
          <div className="rounded-lg border border-line p-3">
            <RulesEditor rules={d.rules} onChange={(r) => setD({ ...d, rules: r })} self={group?.id} />
            {rulesError && (
              <p role="alert" className="mt-2 text-xs font-medium text-bad">
                {rulesError}
              </p>
            )}
          </div>
        )}
        {save.error && <ErrorState error={save.error} />}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
