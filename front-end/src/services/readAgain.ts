import { loadWorkspace } from "./ws";

/** For a change the server refused: the records are read again, then the refusal is shown. */
export const readAgain = async (e: unknown): Promise<never> => { const st = (e as { status?: number })?.status ?? 0; if (st >= 400 && st < 500) await loadWorkspace().catch(() => undefined); throw e; };
