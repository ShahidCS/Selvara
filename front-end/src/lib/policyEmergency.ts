/* What happens to an emergency policy change that is not approved in time (SOD_MATRIX section 3, Policies): its retrospective approval was
   rejected, or not given by the deadline (5 business days). One admin's emergency publication does not stay the live policy without a second
   person: the latest earlier version that was properly approved is live again; with none, the change goes back to draft for the normal review
   (unless a newer draft already exists, in which case it is withdrawn). Shared by the server (server/ws/policies.ts) and the demonstration
   build. Pure: it changes the versions it is given and says what it did; the caller saves, logs and tells the owner. */

const WORKING = ["Draft", "In review", "Approved"];
/** Fields of a published version that a version returned to draft no longer has. */
const PUBLISHED_FIELDS = ["emergency", "exceptionId", "effective", "publishedBy", "publishedById", "publishedAt", "approver", "approverId", "approverRole"];

export interface EmergencyVersion { ver: string; status: string; emergency?: boolean; supersededAt?: string; withdrawn?: "rejected" | "lapsed" }
export type Unwound<V> = { changed: false } | { changed: true; restored: V | null; toDraft: boolean };

/**
 * Takes an emergency version out of force. It is always marked withdrawn, so it can never be made live again; when it is still the live
 * version, the latest earlier version that was properly approved (not withdrawn, and not an emergency change whose own retrospective approval
 * is anything but Approved) is published again. Versions are listed oldest first.
 */
export function unwindEmergency<V extends EmergencyVersion>(versions: V[], ex: { ver: string }, exceptions: { ver: string; status: string }[], today: string, outcome: "rejected" | "lapsed"): Unwound<V> {
  const at = versions.findIndex((v) => v.ver === ex.ver && v.emergency);
  const v = versions[at];
  if (!v) return { changed: false };
  if (v.status !== "Published") { if (v.status === "Superseded") v.withdrawn = outcome; return { changed: false }; } // replaced since; never live again
  const approved = (y: V) => !y.withdrawn && (!y.emergency || exceptions.some((e) => e.ver === y.ver && e.status === "Approved"));
  const prev = [...versions.slice(0, at)].reverse().find((y) => y.status === "Superseded" && approved(y)) ?? null;
  if (!prev && !versions.some((y) => WORKING.includes(y.status))) {
    v.status = "Draft";
    for (const k of PUBLISHED_FIELDS) delete (v as Record<string, unknown>)[k];
    return { changed: true, restored: null, toDraft: true };
  }
  v.status = "Superseded"; v.supersededAt = today; v.withdrawn = outcome;
  if (prev) { prev.status = "Published"; delete prev.supersededAt; }
  return { changed: true, restored: prev, toDraft: false };
}

/** The sentence the change log, the audit entry and the owner's notice use. */
export function unwoundText(ex: { ver: string }, u: Unwound<{ ver: string }>, outcome: "rejected" | "lapsed"): string {
  const why = outcome === "rejected" ? "its retrospective approval was rejected" : "it was not approved within the deadline";
  if (!u.changed) return `Emergency change v${ex.ver}: ${why}; a later version had already replaced it, so nothing else changed`;
  if (u.restored) return `Emergency change v${ex.ver} withdrawn because ${why}; v${u.restored.ver} is the live version again`;
  return u.toDraft ? `Emergency change v${ex.ver} returned to draft because ${why}; the policy has no live version until a reviewed version is published`
    : `Emergency change v${ex.ver} withdrawn because ${why}; the policy has no live version until the draft in progress is published`;
}
