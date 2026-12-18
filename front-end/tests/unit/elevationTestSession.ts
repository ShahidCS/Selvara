import { elevationSession } from "@/server/platform";
import type { SessionRow } from "@/server/types";

/** Phase 4a: a test that starts an elevation directly binds it to the person's latest live session, as POST admin/elevation does for the
 *  session that asks. With no session yet, a value no session has. */
export async function latestSession(store: { sessionsOf(u: string): Promise<SessionRow[]> }, userId: string): Promise<string> {
  const s = (await store.sessionsOf(userId)).filter((x) => !x.revokedAt).sort((a, b) => b.createdAt - a.createdAt)[0];
  return s ? elevationSession(s.idHash) : "0".repeat(64);
}
