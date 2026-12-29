/* Server-only. Low findings batch 3a: what runs out is recorded when it runs out, not only when someone later tries to act on it
   (SOD_MATRIX sections 1 and 2; CONTROLS LOG-12).
   - GAP-086: a platform elevation that ran out is closed and recorded (platform.elevation.expired) on its holder's next Admin Console
     request and when they sign out. Row level security lets a person close only their own elevation (0003); the Admin Console asks again
     when the elevation's time is up, so an open tab records it then. An elevation whose holder never comes back is closed and recorded by the
     daily job (cron/purge, recordAllRanOut), through the database function only that job may call (0030; owner's answer of 2026-12-05).
     It stops working at its end time either way.
   - A support session whose time ran out is closed and recorded the same way, by the database (0051): on its holder's next request, at
     sign-out, or by the daily job.
   - GAP-081: pending platform requests past their 24 hours are marked Expired with approval.<kind>.expired: by any platform staff request
     (at most once a minute on each server instance, at most 50 per sweep) and by the daily job (cron/purge).
   - GAP-065: a company's Team requests and invitations past their expiry are marked Expired, with approval.team-*.expired and
     member.invitation.expired, when Team & Rules reads them (the workspace modules' sweeps do the same for their requests).
   The entries are written by "System" (no person did it), as the workspace's sweeps write theirs. */
import { POLICY } from "@/lib/credentials";
import { elevationSession, type ElevationRow, type Platform } from "./platform";
import type { Log } from "./directory";
import type { AuditRow, Deps } from "./types";
import { isoUtc } from "./ws/store";
import { logFailure } from "./errors";
import { tellOutcome } from "./platformNotices";
import { TEAM_KINDS } from "./directory";
import { sweepApprovals } from "./ws/common";

/** GAP-081: the most platform requests one sweep marks; the rest wait for the next one. */
export const SWEEP_MAX = 50;
/** An entry for something that ran out: no one did it. */
export const systemEntry = (at: number, action: string, target: string, cat: string, tenantId: string | null = null): AuditRow =>
  ({ at, actor: "System", actorId: null, tenantId, action, target: target.slice(0, 1000), cat, space: tenantId ? "ws" : "admin", ip: "system" });
export const systemLog = (at: number, cat: string, tenantId: string | null = null): Log => (action, target) => systemEntry(at, action, target, cat, tenantId);

/** GAP-086: what the expired entry says (the person, when it ran out, when it started and its ticket; the reason is in the started entry). */
export const ranOutText = (person: string, e: ElevationRow) => `${person}: elevation ran out at ${isoUtc(e.expiresAt)} (started ${isoUtc(e.startedAt)}; ticket ${e.ticket})`;

/** A support session whose time ran out is closed, and its end recorded in the company's log and the platform's by the database (0051): the
 *  person's own on their next Admin Console request or at sign-out. Best effort, as below (it opens nothing once its time is up). */
async function endOwnSupport(d: Deps, userId: string): Promise<void> {
  try { await d.sup.closeRanOut(userId, d.now()); } catch (e) { logFailure("expiry (support session)", e); }
}
/** The daily job: everybody's, one in a transaction, at most 500; the rest wait for the next run or their holder. */
export async function endAllSupport(d: Deps): Promise<number> {
  let n = 0;
  try { while (n < 500 && (await d.sup.closeRanOut(null, d.now()))) n += 1; } catch (e) { logFailure("expiry (support sessions, daily job)", e); }
  return n;
}
/** GAP-086: closes and records the person's own elevations that ran out. Platform super admins only (support never elevates). Best effort:
 *  a failure is logged and the request goes on (an elevation past its end time is refused either way). */
export async function recordRanOut(d: Deps, p: { id: string; person: string }, role: string): Promise<number> {
  await endOwnSupport(d, p.id);
  if (role !== "super") return 0;
  const at = d.now();
  try { return await d.plat.closeRanOut(p.id, at, (e) => systemEntry(at, "platform.elevation.expired", ranOutText(p.person, e), "Access")); }
  catch (e) { logFailure("expiry (elevation)", e); return 0; }
}

/** SOD_MATRIX section 2: an elevation ends with the session that started it. Called when a session of the person ended other than by signing
 *  out here, and before an elevation is shown or started: closes and records the live one when no session that still works holds it. It only
 *  ever ends one. Best effort (without its session it allows nothing either way). */
export async function endLostElevation(d: Deps, userId: string): Promise<void> {
  try {
    const now = d.now(); const e = await d.plat.elevation(userId, now, null); if (!e) return;
    for (const s of await d.store.sessionsOf(userId)) {
      if (!s.revokedAt && s.expiresAt > now && now - s.lastSeen <= POLICY.idleMinutesPrivileged * 60_000 && await d.plat.elevation(userId, now, elevationSession(s.idHash))) return;
    }
    const person = (await d.store.profileById(userId))?.person ?? "A platform super admin";
    await d.plat.endElevation(userId, now, systemEntry(now, "platform.elevation.ended", `${person}: the session that started it ended (started ${isoUtc(e.startedAt)}; ticket ${e.ticket})`, "Access"));
  } catch (e) { logFailure("expiry (elevation of an ended session)", e); }
}

/** GAP-086 follow-up: the daily job closes and records the elevations of holders who never came back, 50 a round and at most 20 rounds (1,000);
 *  the rest wait for the next run or their holder. The entry is the one the holder's own request writes. Best effort, as above. */
export async function recordAllRanOut(d: Deps): Promise<number> {
  let n = 0;
  try {
    for (let i = 0; i < 20; i++) {
      const at = d.now();
      const k = await d.plat.closeAllRanOut(at, (e) => systemEntry(at, "platform.elevation.expired", ranOutText(e.person, e), "Access"), SWEEP_MAX);
      n += k; if (k < SWEEP_MAX) break;
    }
  } catch (e) { logFailure("expiry (elevations, daily job)", e); }
  return n;
}

/** GAP-081: one minute between sweeps from staff requests, per platform store (a server instance keeps one). */
export const SWEEP_EVERY_MS = 60_000;
const lastSweep = new WeakMap<Platform, number>();
/** Marks the platform requests that ran out, at most once a minute from staff requests; the list of requests and the daily job pass `force`.
 *  Best effort: a failure is logged and the request goes on (a request past its expiry cannot be decided either way). */
export async function sweepPlatform(d: Deps, actorId: string | null, force = false): Promise<number> {
  const at = d.now(); const last = lastSweep.get(d.plat);
  if (!force && last !== undefined && at - last < SWEEP_EVERY_MS && at >= last) return 0;
  lastSweep.set(d.plat, at);
  try {
    const swept = await d.plat.sweepApprovals(actorId, at, systemLog(at, "Approval"));
    for (const a of swept) await tellOutcome(d, a, "expired");
    return swept.length;
  }
  catch (e) { logFailure("expiry (platform requests)", e); return 0; }
}
/** The daily job: sweeps until none is left, at most 20 rounds (1,000 requests); the rest wait for the next run or a staff request. */
export async function sweepPlatformAll(d: Deps): Promise<number> {
  let n = 0;
  for (let i = 0; i < 20; i++) { const k = await sweepPlatform(d, null, true); n += k; if (k < SWEEP_MAX) break; }
  return n;
}

/** GAP-065: the company's Team requests and invitations that ran out, when Team & Rules reads them and by the hourly job. A
 *  request is marked, and whoever asked is told that nobody decided in time, in one unit of work (ws/common.ts sweepApprovals, as every other
 *  request of the workspace); the invitations follow. Best effort, as above (neither can be used once it has run out). */
export async function sweepTeam(d: Deps, tenantId: string, actorId: string) {
  const at = d.now();
  try {
    const { length } = await d.ws.tx({ id: "", name: "System", role: "system", tenantId, ip: "system" }, at, (t) => sweepApprovals(t, TEAM_KINDS));
    return { requests: length, invitations: await d.dir.sweepInvitations(tenantId, actorId, at, systemLog(at, "Access", tenantId)) };
  }
  catch (e) { logFailure("expiry (team)", e); return { requests: 0, invitations: 0 }; }
}
