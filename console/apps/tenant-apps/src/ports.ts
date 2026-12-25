/** One spec of a manifest's inputs or outputs as text, e.g. "location RS, channel UXZ". */
export function specText(spec: Record<string, unknown>): string {
  return Object.entries(spec)
    .map(([k, v]) => (v === true ? k : `${k} ${Array.isArray(v) ? v.join(", ") : String(v)}`))
    .join(", ");
}
