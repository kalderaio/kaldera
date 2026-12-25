/// <reference lib="webworker" />
/**
 * The chart data worker. Each message is { id, msg }; the reply is { id, ok, value } or { id, ok: false,
 * error, status }, with typed arrays and bitmaps transferred rather than copied.
 */
import { transferables, WaveEngine, type EngineOp } from "./engine";

const engine = new WaveEngine();
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (e: MessageEvent<{ id: number; msg: EngineOp }>) => {
  const { id, msg } = e.data;
  try {
    const value = await engine.handle(msg);
    scope.postMessage({ id, ok: true, value }, transferables(value));
  } catch (err) {
    const status = typeof err === "object" && err && "status" in err ? Number((err as { status: number }).status) : 0;
    scope.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err), status });
  }
};
