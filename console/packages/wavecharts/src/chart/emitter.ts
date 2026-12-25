/** Typed emitter for the charts' outputs (window, picks, view, cursor). */
export class Emitter<E extends Record<string, unknown>> {
  private handlers: { [K in keyof E]?: Set<(v: E[K]) => void> } = {};

  on<K extends keyof E>(name: K, fn: (v: E[K]) => void): () => void {
    (this.handlers[name] ??= new Set()).add(fn);
    return () => this.handlers[name]?.delete(fn);
  }

  emit<K extends keyof E>(name: K, value: E[K]): void {
    this.handlers[name]?.forEach((fn) => fn(value));
  }

  clear(): void {
    this.handlers = {};
  }
}
