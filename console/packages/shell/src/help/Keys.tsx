/** Keys to press together, shown as keycaps. */
export function Keys({ keys }: { keys: readonly string[] }) {
  return (
    <span className="flex shrink-0 flex-wrap items-center gap-1">
      {keys.map((k, i) => (
        <kbd key={i} className="min-w-6 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-center font-mono text-xs text-fg">
          {k}
        </kbd>
      ))}
    </span>
  );
}
