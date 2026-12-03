/* A tab opened before a deploy keeps the previous version's code. Each module is its own file (features/registry.ts), named by its content,
   so after a release that changed a module the tab asks for a file the new deployment does not have: the load fails (webpack's ChunkLoadError)
   and asking for the same file again can never succeed. Only a full page load gets the new version's files. This is what made modules show
   "This page didn't load" right after the v0.4.12 deploy (tabs open since v0.4.11), until the person reloaded. */

/** Whether a module load failed because its file is not on the server (any more): webpack's ChunkLoadError (scripts and stylesheets) or a
 *  browser's failed dynamic import. A crash while drawing, or any other error, is not. */
export function isStaleChunkError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const { name, message, code } = e as { name?: unknown; message?: unknown; code?: unknown };
  if (name === "ChunkLoadError" || code === "CSS_CHUNK_LOAD_FAILED") return true;
  return typeof message === "string" && /Loading (CSS )?chunk \S+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i.test(message);
}

/** The key (this tab's sessionStorage) that remembers when the page last reloaded itself for a new version, so it never reloads in a loop. */
export const UPDATE_RELOAD_KEY = "selvara.reloadedForUpdate";
/** At most one automatic reload in this time; a module that still fails after it waits for the person (Reload). */
export const UPDATE_RELOAD_GUARD_MS = 60_000;

/** Reloads the page once to get the new version, unless it already did so within UPDATE_RELOAD_GUARD_MS or this tab cannot remember that it
 *  did (storage off: no automatic reload, so never a loop). Returns whether it reloaded. Browser only. */
export function reloadOnceForUpdate(now: number = Date.now(), reload: () => void = () => window.location.reload()): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(UPDATE_RELOAD_KEY));
    if (Number.isFinite(last) && last > 0 && now - last < UPDATE_RELOAD_GUARD_MS) return false;
    window.sessionStorage.setItem(UPDATE_RELOAD_KEY, String(now));
  } catch { return false; }
  reload(); return true;
}
