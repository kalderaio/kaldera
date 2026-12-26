import { useMemo } from "react";
import type { SourceTargets } from "../api/data";
import { sourceOf } from "../api/sources";
import { allSeries, fromTemplate, type Spec } from "../model/spec";
import { useCT } from "../text";

export type Start = { spec: Spec; missing: { name: string; why: string }[] };

/** A template's composition at this volcano, once the places its series are measured at are known. */
export function useStart(spec: Spec | null, targets: Map<string, SourceTargets>, can: (p: string) => boolean): Start | null {
  const t = useCT();
  return useMemo(() => {
    if (!spec) return null;
    if (allSeries(spec).some((s) => targets.get(s.source)?.pending)) return null;
    const made = fromTemplate(spec, (source) => targets.get(source)?.targets ?? []);
    const why = (id: string) => {
      const source = sourceOf(id);
      return !source || !can(source.permission) ? t("laneForbidden") : targets.get(id)?.error ? t("sourceFailed") : t("notHere");
    };
    return { spec: made.spec, missing: made.missing.map((id) => ({ name: t(sourceOf(id)?.label ?? "unknownSource"), why: why(id) })) };
  }, [spec, targets, can, t]);
}
