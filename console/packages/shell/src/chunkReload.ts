// A release replaces the hashed chunks of the previous one, so a tab opened before it fails to load the next
// route it visits. Reloading fetches the new index.html and its chunks, at the same URL.

const KEY = "console:chunk-reload";
/** A second failure this soon after a reload is not a stale tab: show the error instead of reloading again. */
export const RELOAD_GUARD_MS = 30_000;

const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading (CSS )?chunk .* failed/i;

export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "ChunkLoadError" || CHUNK_ERROR.test(error.message);
}

interface ReloadEnv {
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  now: () => number;
  reload: () => void;
}

function browserEnv(): ReloadEnv {
  let storage: ReloadEnv["storage"] = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  return { storage, now: Date.now, reload: () => window.location.reload() };
}

/** Reloads the page unless it was reloaded for this reason within RELOAD_GUARD_MS. Returns whether it reloaded. */
export function reloadOnce(env: ReloadEnv = browserEnv()): boolean {
  const { storage, now, reload } = env;
  if (!storage) return false;
  try {
    const last = Number(storage.getItem(KEY));
    if (Number.isFinite(last) && last > 0 && now() - last < RELOAD_GUARD_MS) return false;
    storage.setItem(KEY, String(now()));
  } catch {
    return false;
  }
  reload();
  return true;
}

/** Vite fires vite:preloadError when a dynamic import or its preloaded dependencies fail to load. */
export function installChunkReload(target: Window = window, reload: () => boolean = reloadOnce): void {
  target.addEventListener("vite:preloadError", (event) => {
    if (reload()) event.preventDefault();
  });
}
