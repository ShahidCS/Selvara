/* Server-only. SSO phase S1 (docs/architecture/SSO_SCIM_PLAN.md section 4.1; migration 0040; lib/ssoDomains.ts): looking up a company's
   ownership record, and scheduler job 22, which checks each verified domain again every 7 days. */
import { Resolver } from "node:dns/promises";
import type { JobCount } from "@/lib/schedulerRun";
import { Turns } from "./runTime";
import { challengeHost, recheckDue, txtProves, UNVERIFY_AFTER, type CompanyDomain } from "@/lib/ssoDomains";
import { randomId } from "./crypto";
import { logFailure } from "./errors";
import { everyoneOutside, isPaused } from "./sso/enforce";
import type { AuditRow, Deps } from "./types";

/** "missing": the name has no TXT records (or does not exist); "error": the lookup itself failed (time-out, server failure), which proves
 *  nothing either way. */
export type TxtResult = string[][] | "missing" | "error";
const NOT_THERE = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);

const resolveTxt = (host: string) => new Resolver({ timeout: 3000, tries: 2 }).resolveTxt(host);

/** The TXT records at the domain's challenge name. */
export async function lookupChallenge(d: Deps, domain: string): Promise<TxtResult> {
  try {
    const r = await (d.txt ?? resolveTxt)(challengeHost(domain));
    return r.length ? r : "missing";
  } catch (e) {
    const code = (e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code) : "");
    return NOT_THERE.has(code) ? "missing" : "error";
  }
}
/** Whether the lookup proves the company owns the domain (true), disproves it (false) or could not tell (null). */
export const proves = (r: TxtResult, x: Pick<CompanyDomain, "challenge">) => (r === "error" ? null : r !== "missing" && txtProves(r, x.challenge));

/** A domain's id. */
export const newDomainId = () => "DOM-" + randomId(8);

const sysEntry = (tenantId: string, at: number, action: string, target: string): AuditRow =>
  ({ at, actor: "System", actorId: null, tenantId, action, target, cat: "Access", space: "ws", ip: "system" });

/** Job 22 (daily; each domain at most once every 7 days): a verified domain whose record is still there is checked again; one whose record is
 *  gone counts a failure (audited); the third failure in a row unverifies it and tells the company's active admins. A lookup that fails is
 *  tried again the next day. A company whose check stopped with an error is counted as failed (BP-011). */
export async function domainRecheck(d: Deps, turns = new Turns()): Promise<JobCount> {
  let n = 0, failed = 0; const now = d.now();
  companies: for (const tenantId of turns.of(await d.plat.schedulerTenants())) {
    try {
      for (const [i, x] of (await d.dir.domains(tenantId, "")).filter((y) => recheckDue(y, now)).entries()) {
        if (i && turns.time() <= 0) break companies; // a lookup can take seconds; the next run goes on with this company
        const ok = proves(await lookupChallenge(d, x.domain), x); if (ok === null) continue;
        const failures = ok ? 0 : x.failures + 1; const lost = failures >= UNVERIFY_AFTER;
        const entry = ok ? null : sysEntry(tenantId, now, lost ? "team.domain.unverified" : "team.domain.check_failed",
          lost ? `${x.domain}: the ownership record was missing ${failures} weeks in a row; single sign-on no longer accepts it` : `${x.domain}: the ownership record was missing (${failures} of ${UNVERIFY_AFTER})`);
        const done = await d.dir.checkDomain(tenantId, "", x.id, { status: x.status, failures: x.failures },
          { status: lost ? "Unverified" : "Verified", failures: lost ? 0 : failures, verifiedAt: lost ? null : x.verifiedAt, lastCheckAt: now }, now, entry);
        if (done !== "ok") continue;
        n++;
        const out = lost ? await everyoneOutside(d, tenantId) : 0; const paused = out > 0 && (await isPaused(d, tenantId));
        if (lost) for (const id of await d.dir.admins(tenantId, "")) await d.store.insertNotice({ id: randomId(9), userId: id, at: now,
          tenantId, text: `The domain ${x.domain} is no longer verified: its ownership record (TXT ${challengeHost(x.domain)}) was missing for ${UNVERIFY_AFTER} weekly checks. Publish it again and verify the domain in Settings › Single sign-on.${out ? ` Single sign-on is required for everyone${paused ? " (paused now)" : ""}, and ${out} active member${out === 1 ? "" : "s"} outside your verified domains ${paused ? "could not sign in once it applies again" : "cannot sign in until then"}.` : ""}` });
      }
    } catch (e) { failed++; logFailure("cron/tick (domain-recheck)", e); }
  }
  return { done: n, failed };
}
