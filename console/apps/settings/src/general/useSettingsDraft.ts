/**
 * The general settings form's state: a draft of the saved document, whether it differs, and saving it with the
 * version it was edited from (a conflict keeps the draft and offers theirs).
 */
import { useEffect, useState } from "react";
import { SettingsConflict, usePlatformSettings, useSaveSettings, type PlatformSettings, type SettingsVersion } from "@openkaldera/sdk";

export type Section = keyof PlatformSettings;

export function useSettingsDraft() {
  const q = usePlatformSettings();
  const save = useSaveSettings();
  const [draft, setDraft] = useState<PlatformSettings | null>(null);
  const [base, setBase] = useState<SettingsVersion | null>(null);
  const [conflict, setConflict] = useState<SettingsVersion | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  // The first load (and a load after saving) becomes the draft's base; an unsaved draft is never overwritten.
  useEffect(() => {
    if (!q.data) return;
    if (!base || (!dirty(draft, base) && q.data.version !== base.version)) {
      setBase(q.data);
      setDraft(q.data.settings);
    }
  }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = <S extends Section>(section: S, patch: Partial<PlatformSettings[S]>) => {
    setSavedAt(null);
    setDraft((d) => (d ? { ...d, [section]: { ...d[section], ...patch } } : d));
  };

  const submit = async (version = base?.version ?? 1) => {
    if (!draft) return false;
    try {
      const v = await save.mutateAsync({ version, settings: draft });
      setBase(v);
      setDraft(v.settings);
      setConflict(null);
      setSavedAt(Date.now());
      return true;
    } catch (e) {
      if (e instanceof SettingsConflict) setConflict(e.current);
      return false;
    }
  };

  return {
    query: q,
    draft,
    base,
    dirty: dirty(draft, base),
    set,
    submit,
    saving: save.isPending,
    error: save.error && !(save.error instanceof SettingsConflict) ? save.error : null,
    savedAt,
    conflict,
    discard: () => {
      if (base) setDraft(base.settings);
    },
    loadTheirs: () => {
      if (!conflict) return;
      setBase(conflict);
      setDraft(conflict.settings);
      setConflict(null);
    },
    overwrite: () => conflict && void submit(conflict.version),
    closeConflict: () => setConflict(null),
  };
}

function dirty(draft: PlatformSettings | null, base: SettingsVersion | null): boolean {
  return !!draft && !!base && JSON.stringify(draft) !== JSON.stringify(base.settings);
}
