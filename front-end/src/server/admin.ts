/* Server-only. The Admin Console API (slice 3a). Platform staff only: super admins and support read; only a platform super admin with a live
   elevation (reason, ticket, 60 minutes at most) changes anything, and every company change is a request another super admin approves
   (docs/security/SOD_MATRIX.md sections 2 and 3). The database checks the elevation again for the company functions (migration 0006).
   Registered into core.ts's route table through `adminRoutes`, which receives core's helpers (no import cycle). */
import { decideReset, RESET_OWN } from "./assistedReset";
import { credentialVerdicts } from "@/lib/credentialStorage";
import { approvalSeatRefusal } from "./seats";
import { scalarText } from "@/server/text";
import { sendMail } from "./mail";
import { approvalBlock, companyBlock, elevationBlock, OWNER_KEEPS_ADMIN, reasonBlock } from "@/lib/rules";
import { requestReason } from "@/lib/requestReason";
import { isEmail } from "@/lib/security";
import { GOVERNANCE, governanceDiff, isTier, locksBlock, tierDefault, tierLimit, platformGovernanceOf, type GovernanceDiff } from "@/lib/governance";
import type { Ctx, Req, Res } from "./core";
import type { ApprovalRow, Log, Outcome } from "./directory";
import type { AuditRow, Deps, Profile } from "./types";
import { RESET_REVIEW_KINDS, resetReview } from "@/lib/resetReview";
import { ASSIST_REFUSED, elevationSession, GOVERNANCE_KIND, REINVITE_KIND, type PlatformAuditRow, type PlatformKind, type ReinviteOpenInvite } from "./platform";
import { applyGroup8, group8Check, TICKET } from "./admin8";
import { CLOSE_KIND, listClosures, openClosure, pstoreOf as closurePstore } from "./closure";
import { ERASE_KIND, erasureReasonBlock } from "./erasure";
import { heldLabels } from "@/lib/retention";
import { decisionReasonBlock } from "@/lib/soleAdmin";
import { logSecurityEvent } from "./errors";
import { breakGlassAfterSave } from "./sso/breakGlass";
import { afterLoss, leadsInForce } from "./ws/afterLoss";
import { tellAssistedRole } from "./memberNotices";
import { endUncoveredSessions, enforceBlock, outsideRefusal } from "./sso/enforce";
import { settleRequirement } from "./sso/planPause";
import { flagGovernanceChange } from "./ws/audits";
import { verifyAssertion } from "@/lib/webauthn";
import { EXPECTED_HEAD_FORMAT, anchorText, chainText, parseExpectedHead } from "@/lib/auditHead";
import { ISO_DAY, REFUSAL_TEXT, checkpointLineText } from "@/lib/auditCheckpoint";
import { checkpointSetup, listCheckpoints, readCheckpoint, verifyHere } from "./checkpoint";
import { endLostElevation, recordRanOut, sweepPlatform } from "./expiry";
import { quiet, requestDecision, tellGovernance, tellNowYours, tellOutcome } from "./platformNotices";
import { teamDecided } from "./teamOutcome";
import { adminsChanged } from "./adminsLeft";
import { randomBytes } from "node:crypto";
import { EXPORT_GRANT, EXPORT_KIND, LIST_PAGE, PLATFORM_ROPA, ROPA_NOTE, buildPackage, dayRange, exportAsk, exportSubject, exportTitle, listQuery, packageId, type ExportAsk, type ExportGrant } from "./adminlog";
import { packageEntryText } from "@/lib/evidencePackage";

type H = (d: Deps, r: Req) => Promise<Res>;
export interface AdminHelpers {
  signed: (h: (d: Deps, r: Req, c: Ctx) => Promise<Res>) => H;
  entry: (d: Deps, r: Req, p: Profile, a: Ctx["a"], action: string, target: string) => AuditRow;
  randomId: (bytes?: number) => string;
  sha256Hex: (s: string) => Promise<string>;
}
const ok = (body?: unknown): Res => ({ status: body === undefined ? 204 : 200, body });
const err = (status: number, error: string): Res => ({ status, body: { error } });
const s = (v: unknown, max = 300) => scalarText(v).slice(0, max);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOUR = 3600_000;
/** GAP-082: entries read per page, and the most one export returns. */
const AUDIT_PAGE = 500; const AUDIT_EXPORT_MAX = 50_000;
export const ELEVATE_FIRST = "Elevate to make changes.";
/** GAP-084: the passkey step-up before an elevation. The challenge is the server's, for one session and this purpose only, used once, and
 *  short-lived (the browser's own prompt waits up to 2 minutes). */
export const ELEVATION_KEY = { NS: "elevation-key", PURPOSE: "platform.elevation", TTL_MS: 2 * 60_000 } as const;
export const STEP_UP_NEEDED = "Confirm with your passkey to elevate.";
export const STEP_UP_FAILED = "Your passkey could not be verified. Try again.";
/** GAP-078 (owner decision 2026-12-06): the open invitations that stop a request for a new first admin, and what to do instead. An open
 *  invitation of another role, for another address, never does. */
export const REINVITE_OPEN: Record<ReinviteOpenInvite, string> = {
  "admin-invite": "This company has an open admin invitation (it runs out 72 hours after it was created). Use Email first admin to send it, or ask again once it has run out.",
  "address-invite": "This address has an open invitation to this company, for another role (it runs out 72 hours after it was created). Ask for another address, or ask again once it has run out.",
};
/** What a request is about, for the screens: plain values only, never more than the title already says. */
const summary = (p: Record<string, unknown>) => Object.fromEntries(Object.entries(p).filter(([k, v]) => ["invoiceId", "code", "ticket", "reason", "person", "company", "amount"].includes(k) && (typeof v === "string" || typeof v === "number")));
const outcome = (o: Outcome): Res => ("error" in o ? err(o.code, o.error) : ok({ status: o.status }));

export function adminRoutes(h: AdminHelpers): Record<string, H> {
  /** Platform staff. Batch 3a: first, what ran out is recorded: the person's own elevation (GAP-086) and the platform requests (GAP-081). */
  const staff = (fn: (d: Deps, r: Req, c: Ctx) => Promise<Res>) => h.signed(async (d, r, c) => {
    if (!c.a.platform) return err(403, "Not permitted.");
    await recordRanOut(d, c.p, c.a.role); await sweepPlatform(d, c.p.id);
    return fn(d, r, c);
  });
  /** Changes: a platform super admin with a live elevation. Support never changes anything. */
  const elevated = (fn: (d: Deps, r: Req, c: Ctx) => Promise<Res>) => staff(async (d, r, c) => {
    if (c.a.role !== "super") return err(403, "Not permitted.");
    return (await d.plat.elevation(c.p.id, d.now(), elevationSession(c.s.idHash))) ? fn(d, r, c) : err(403, ELEVATE_FIRST);
  });
  const log = (d: Deps, r: Req, c: Ctx): Log => (action, target) => h.entry(d, r, c.p, c.a, action, target);
  const needSecond = async (d: Deps, c: Ctx) => (await d.plat.superAdmins(c.p.id)).filter((x) => x !== c.p.id).length < 1
    ? "No other platform super admin can approve this. Add a second one first (docs/guides/SUPABASE.md section 5)." : null;

  /* ---------- elevation ---------- */
  /** Phase 4a: the elevation of this session; `elsewhere` when one is live in another session of the same person (it allows nothing here). */
  const elevationGet = staff(async (d, _r, c) => {
    const mine = await d.plat.elevation(c.p.id, d.now(), elevationSession(c.s.idHash));
    if (!mine) await endLostElevation(d, c.p.id);
    const elsewhere = !mine && !!(await d.plat.elevation(c.p.id, d.now(), null));
    return ok({ elevation: mine, canElevate: c.a.role === "super", elsewhere });
  });
  /** GAP-084: a challenge for the passkey step-up, bound to this session and to starting an elevation; it replaces any earlier one. */
  const elevationChallenge = staff(async (d, _r, c) => {
    if (c.a.role !== "super") return err(403, "Only platform super admins can elevate.");
    const keys = await d.store.passkeysOf(c.p.id); if (!keys.length) return err(409, "Add a passkey to your account first (Your account).");
    const challenge = h.randomId(32);
    await d.store.kvSet(ELEVATION_KEY.NS, c.s.idHash, { challenge, userId: c.p.id, purpose: ELEVATION_KEY.PURPOSE }, ELEVATION_KEY.TTL_MS);
    return ok({ challenge, rpId: d.site.rpId, allow: keys.map((k) => k.id), expiresAt: d.now() + ELEVATION_KEY.TTL_MS });
  });
  /** Starts an elevation: reason, ticket, duration, and a fresh assertion with user verification from the person's own passkey, signed over
   *  the challenge this session was given for this purpose (GAP-084). The challenge is taken (removed) before it is checked: one try. */
  const elevationStart = staff(async (d, r, c) => {
    if (c.a.role !== "super") return err(403, "Only platform super admins can elevate.");
    const e = { reason: s(r.body.reason).trim(), ticket: s(r.body.ticket, 20).trim(), minutes: Number(r.body.minutes) };
    const why = elevationBlock(e); if (why) return err(400, why);
    const as = r.body.assertion as { id?: unknown; authenticatorData?: unknown; clientDataJSON?: unknown; signature?: unknown } | undefined;
    const given = !!as && typeof as === "object" && [as.id, as.authenticatorData, as.clientDataJSON, as.signature].every((v) => typeof v === "string" && v.length > 0 && v.length <= 4096);
    const ch = await d.store.kvTake<{ challenge: string; userId: string; purpose: string }>(ELEVATION_KEY.NS, c.s.idHash);
    if (!given) return err(403, STEP_UP_NEEDED);
    const refused = async (detail: string) => {
      logSecurityEvent({ event: "platform.elevation.step_up_failed", route: "POST admin/elevation", status: 403, ip: r.ip, userId: c.p.id }, d.now());
      await d.store.audit(h.entry(d, r, c.p, c.a, "platform.elevation.refused", `passkey step-up not accepted (${detail}); ticket ${e.ticket}`));
      return err(403, STEP_UP_FAILED);
    };
    if (!ch || ch.userId !== c.p.id || ch.purpose !== ELEVATION_KEY.PURPOSE) return refused("no live challenge for this session");
    const a = as as { id: string; authenticatorData: string; clientDataJSON: string; signature: string };
    const key = (await d.store.passkeysOf(c.p.id)).find((k) => k.id === a.id); if (!key) return refused("not a passkey of this account");
    const count = await verifyAssertion(a, { ...key }, { challenge: ch.challenge, origin: d.site.origin, rpId: d.site.rpId }); // user presence and verification, signature, counter
    if (count === null) return refused("the assertion did not verify");
    await d.store.updatePasskey(key.id, { signCount: count });
    await endLostElevation(d, c.p.id); const at = d.now();
    const row = await d.plat.startElevation(c.p.id, e, at, h.entry(d, r, c.p, c.a, "platform.elevation.started",
      `${e.minutes} minutes; ticket ${e.ticket}; reason: ${e.reason}; passkey confirmed with user verification (${key.label || "passkey"}, ${new Date(at).toISOString().slice(0, 19)}Z); this session only`), elevationSession(c.s.idHash));
    if (!row) return err(409, (await d.plat.elevation(c.p.id, at, null)) ? "You are elevated in another session. End that elevation on Elevated Access, then elevate here." : "This account is already elevated, or has a support session open. End it first.");
    await alertElevation(d, r, c, e, row.expiresAt);
    return ok({ elevation: row });
  });
  /** Phase 4a (gap P2): every other active platform super admin is told by email when someone elevates (who, ticket, reason, until), and
   *  a security event is logged. A failed email never stops the elevation; it is logged. */
  async function alertElevation(d: Deps, r: Req, c: Ctx, e: { reason: string; ticket: string }, until: number) {
    logSecurityEvent({ event: "platform.elevation.started", route: "POST admin/elevation", status: 200, ip: r.ip, userId: c.p.id }, d.now());
    for (const id of (await d.plat.superAdmins(c.p.id)).filter((x) => x !== c.p.id)) {
      const to = (await d.store.profileById(id))?.email; if (!to) continue;
      await sendMail(d, to, { t: "elevation-started", person: c.p.person, ticket: e.ticket, reason: e.reason, until: `${new Date(until).toISOString().slice(0, 16).replace("T", " ")} UTC`, link: `${d.site.origin}/admin/adminlog` },
        { tenantId: null, actor: c.p.person, ip: r.ip }).catch(() => undefined); // sendMail logs its own failures
    }
  }
  const elevationEnd = staff(async (d, r, c) => {
    const done = await d.plat.endElevation(c.p.id, d.now(), h.entry(d, r, c.p, c.a, "platform.elevation.ended", "ended early"));
    return done ? ok() : err(409, "This account is not elevated.");
  });

  /* ---------- companies ---------- */
  const companyList = staff(async (d, r, c) => {
    const held = await d.plat.companyHolds(c.p.id); // BP-010: shown before a closure is asked for
    // a company in its closure's export window: it is reactivated or closed only by cancelling that closure
    const closing = new Set((await closurePstore(d).tx({ id: c.p.id, name: c.p.person, ip: r.ip }, d.now(), (t) => listClosures(t), { read: true })).filter((x) => x.status === "Window").map((x) => x.tenantId));
    return ok((await d.plat.companies(c.p.id, d.now())).map((x) => ({ ...x, holds: heldLabels(held.get(x.id) ?? []), closing: closing.has(x.id) })));
  });
  /** Asks to create a company with its first admin (by invitation). Another super admin approves; the company exists only then. */
  const companyCreate = elevated(async (d, r, c) => {
    const ref = s(r.body.ref, 40).trim().toLowerCase(); const name = s(r.body.name, 120).trim(); const adminEmail = s(r.body.adminEmail, 254).trim().toLowerCase(); const now = d.now();
    const bad = companyBlock({ ref, name }); if (bad) return err(400, bad);
    if (!isEmail(adminEmail)) return err(400, "Enter the first admin's work email.");
    if ((await d.plat.companies(c.p.id, d.now())).some((x) => x.ref === ref) || (await d.plat.pendingApproval(c.p.id, "platform-company-create", ref, now))) return err(409, "That company code is taken or already requested.");
    const p = await d.store.profileByEmail(adminEmail); if (p && (await d.dir.platformRole(p.id))) return err(409, "Platform staff cannot be a company admin.");
    const none = await needSecond(d, c); if (none) return err(409, none);
    const title = `Create company ${ref} (${name}) with first admin ${adminEmail}`;
    const id = await requestDecision(d, c.p, { kind: "platform-company-create", title, subject: ref, payload: { ref, name, adminEmail }, ttlMs: 24 * HOUR },
      now, h.entry(d, r, c.p, c.a, "approval.platform-company-create.requested", title));
    return { status: 202, body: { pending: true, id } };
  });
  /** suspend | reactivate (a request another super admin approves, with a reason) | admin-link (emails the first admin's invitation link) |
   *  admin-invite (GAP-078: a request another super admin approves, with a reason, to invite a new first admin to an active company with no
   *  active admin, no open admin invitation and no open invitation for that address (owner decision 2026-12-06: an open invitation of another
   *  role, for another address, does not stop it); the database checks it all again when it is approved, migrations 0031 and 0032). */
  const companyAction = elevated(async (d, r, c) => {
    const ref = s(r.path[2], 40).toLowerCase(); const action = r.path[3]; const now = d.now();
    if (!["suspend", "reactivate", "admin-link", "admin-invite"].includes(action)) return err(404, "Not found.");
    const co = (await d.plat.companies(c.p.id, d.now())).find((x) => x.ref === ref); if (!co) return err(404, "Company not found.");
    if (action === "admin-invite") {
      const adminEmail = s(r.body.adminEmail, 254).trim().toLowerCase(); const reason = s(r.body.reason).trim();
      if (!isEmail(adminEmail)) return err(400, "Enter the new first admin's work email.");
      const short = reasonBlock(reason); if (short) return err(400, short);
      if (co.status !== "Active") return err(409, `The company is ${co.status.toLowerCase()}. A new first admin is invited only to an active company.`);
      if (co.admins > 0) return err(409, "This company has an active admin. Its admins invite people from Team & Rules.");
      const open = await d.plat.reinviteOpenInvite(c.p.id, co.id, adminEmail, now); if (open) return err(409, REINVITE_OPEN[open]); // only these two (0032)
      const p = await d.store.profileByEmail(adminEmail); if (p && (await d.dir.platformRole(p.id))) return err(409, "Platform staff cannot be a company admin.");
      const out = await outsideRefusal(d, co.id, adminEmail); if (out) return err(409, out);
      if (await d.plat.pendingApproval(c.p.id, REINVITE_KIND, co.id, now)) return err(409, "A request to invite a first admin to this company is already pending.");
      const none = await needSecond(d, c); if (none) return err(409, none);
      const title = `Invite a new first admin to ${co.ref} (${co.name}): ${adminEmail}`;
      const id = await requestDecision(d, c.p, { kind: REINVITE_KIND, title, subject: co.id, payload: { companyId: co.id, ref: co.ref, name: co.name, adminEmail, reason }, ttlMs: 24 * HOUR },
        now, h.entry(d, r, c.p, c.a, `approval.${REINVITE_KIND}.requested`, `${title}; reason: ${reason}`));
      return { status: 202, body: { pending: true, id } };
    }
    if (action === "admin-link") {
      const token = h.randomId(32);
      const v = await d.plat.adminInviteLink(c.p.id, co.id, await h.sha256Hex(token), now, h.entry(d, r, c.p, c.a, "platform.company.admin_link_created", co.ref));
      if (!v) return err(409, "This company has no pending first-admin invitation from the platform.");
      const link = `${d.site.origin}/login#invite=${token}`;
      const m = await sendMail(d, v.email, { t: "first-admin", company: co.name, link, expires: new Date(v.expiresAt).toISOString().slice(0, 16).replace("T", " ") + " UTC" }, { tenantId: null, actor: c.p.person, ip: r.ip });
      // The link goes only by email (owner decision 2026-11-24; DA-09): never to the platform super admin's browser.
      return ok(m.sent ? { emailed: true, email: v.email, expiresAt: v.expiresAt } : { emailed: false, mail: m.reason, email: v.email, expiresAt: v.expiresAt });
    }
    const kind: PlatformKind = action === "suspend" ? "platform-company-suspend" : "platform-company-reactivate";
    if (action === "suspend" ? co.status !== "Active" : co.status !== "Suspended") return err(409, `The company is ${co.status.toLowerCase()}.`);
    // GAP-077: a closing company gets its access back only through the closure's cancellation (four eyes), never a reactivation
    if (await closurePstore(d).tx({ id: c.p.id, name: c.p.person, ip: r.ip }, now, (t) => openClosure(t, co.id), { read: true })) return err(409, "This company is closing. Cancel the closure instead (Closures).");
    const reason = s(r.body.reason).trim(); const short = reasonBlock(reason); if (short) return err(400, short);
    if (await d.plat.pendingApproval(c.p.id, kind, co.id, now)) return err(409, "A request for this company is already pending.");
    const none = await needSecond(d, c); if (none) return err(409, none);
    const title = `${action === "suspend" ? "Suspend" : "Reactivate"} company ${co.ref} (${co.name})`;
    const id = await requestDecision(d, c.p, { kind, title, subject: co.id, payload: { companyId: co.id, ref: co.ref, reason }, ttlMs: 24 * HOUR },
      now, h.entry(d, r, c.p, c.a, `approval.${kind}.requested`, `${title}; reason: ${reason}`));
    return { status: 202, body: { pending: true, id } };
  });

  /* ---------- governance per company (migration 0035; SOD_MATRIX section 24) ---------- */
  /** The company's plan tier and locked settings, with each setting's default and limit under that tier. Platform staff; never the company's
   *  own values (they are company data). */
  const governanceGet = staff(async (d, r, c) => {
    const co = (await d.plat.companies(c.p.id, d.now())).find((x) => x.ref === s(r.path[2], 40).toLowerCase()); if (!co) return err(404, "Company not found.");
    const g = await d.plat.companyGovernance(c.p.id, co.id);
    return ok({ ref: co.ref, company: co.name, tier: g.tier, locks: g.locks,
      pending: await d.plat.pendingApproval(c.p.id, GOVERNANCE_KIND, co.id, d.now()),
      settings: GOVERNANCE.map((def) => ({ key: def.key, area: def.area, label: def.label, default: tierDefault(def, g.tier), limit: tierLimit(def, g.tier), locked: g.locks[def.key] ?? null })) });
  });
  /** Asks to set the company's tier and locks; a second elevated super admin approves, and only then does it apply (both logs). */
  const governanceRequest = elevated(async (d, r, c) => {
    const now = d.now(); const co = (await d.plat.companies(c.p.id, now)).find((x) => x.ref === s(r.path[2], 40).toLowerCase()); if (!co) return err(404, "Company not found.");
    if (co.status === "Closed") return err(409, "The company is closed.");
    const tier = r.body.tier; if (!isTier(tier)) return err(400, "Choose the Standard or Regulated tier.");
    const locks = r.body.locks ?? {}; const bad = locksBlock(locks); if (bad) return err(400, bad);
    const reason = s(r.body.reason).trim(); const short = reasonBlock(reason); if (short) return err(400, short);
    const ticket = s(r.body.ticket, 12).trim().toUpperCase(); if (!TICKET.test(ticket)) return err(400, "Enter a ticket reference such as OPS-1234.");
    const cur = await d.plat.companyGovernance(c.p.id, co.id);
    const same = cur.tier === tier && JSON.stringify(Object.entries(cur.locks).sort()) === JSON.stringify(Object.entries(locks as Record<string, string>).map(([k, v]) => [k, v.trim()]).sort());
    if (same) return err(409, "That is already the company's tier and locks.");
    if (await d.plat.pendingApproval(c.p.id, GOVERNANCE_KIND, co.id, now)) return err(409, "A governance request for this company is already pending.");
    const none = await needSecond(d, c); if (none) return err(409, none);
    const clean = Object.fromEntries(Object.entries(locks as Record<string, string>).map(([k, v]) => [k, v.trim()]));
    const title = `Set governance of ${co.ref} (${co.name}): ${tier} tier, ${Object.keys(clean).length} locked`;
    const id = await requestDecision(d, c.p, { kind: GOVERNANCE_KIND, title, subject: co.id, payload: { companyId: co.id, ref: co.ref, tier, locks: clean, reason, ticket }, ttlMs: 24 * HOUR },
      now, h.entry(d, r, c.p, c.a, `approval.${GOVERNANCE_KIND}.requested`, `${title}; ticket ${ticket}; reason: ${reason}`));
    return { status: 202, body: { pending: true, id } };
  });

  /* ---------- platform requests (four-eyes) ---------- */
  const approvalList = staff(async (d, _r, c) => {
    await sweepPlatform(d, c.p.id, true); // GAP-081: every request that ran out is marked before the list is read
    const now = d.now(); const live = c.a.role === "super" && !!(await d.plat.elevation(c.p.id, now, elevationSession(c.s.idHash)));
    const rows = await d.plat.approvals(c.p.id);
    const held = rows.some((x) => x.kind === CLOSE_KIND && x.status === "Pending") ? await d.plat.companyHolds(c.p.id) : null; // BP-010: shown to the approver
    // a request about a company's tier and locks: what it changes, setting by setting, against what is in force now
    const gov = new Map<string, GovernanceDiff>();
    for (const x of rows) if (x.kind === GOVERNANCE_KIND && x.status === "Pending" && x.expiresAt > now) gov.set(x.id, governanceDiff(await d.plat.companyGovernance(c.p.id, String(x.payload.companyId)), platformGovernanceOf(x.payload)));
    return ok(rows.map((x) => {
      const status = x.status === "Pending" && x.expiresAt <= now ? "Expired" : x.status;
      const rule = status === "Pending" ? approvalBlock({ key: c.p.id, base: c.a.role }, { status, expiresAt: x.expiresAt, approverRoles: x.approverRoles, requestedBy: x.requestedBy, forbid: x.forbid, votes: x.votes.map((v) => v.by) }, now) : null;
      return { id: x.id, kind: x.kind, title: x.title, requestedBy: x.requestedByName, status, createdAt: x.createdAt, expiresAt: x.expiresAt, reason: x.decidedReason ?? null, ...(x.rejectedBy ? { rejectedBy: x.rejectedBy } : {}), asked: requestReason(x.payload),
        votes: x.votes.map((v) => ({ by: v.byName, at: v.at, reason: v.reason })), mine: x.requestedBy === c.p.id, ...(x.kind === CLOSE_KIND && status === "Pending" ? { holds: heldLabels(held?.get(String(x.payload.companyId)) ?? []) } : {}), named: x.payload.namedName ?? null, payload: summary(x.payload),
        ...(gov.has(x.id) ? { governance: gov.get(x.id) } : {}), ...(RESET_REVIEW_KINDS.includes(x.kind) ? { review: resetReview(x.payload) } : {}), // what the approver reads first; platform staff only
        block: rule ?? (status === "Pending" && x.payload.named && x.payload.named !== c.p.id ? `Only the named approver (${String(x.payload.namedName)}) can decide this request.` : null) ?? (status === "Pending" && !live ? ELEVATE_FIRST : null) };
    }));
  });
  const approvalDecide = elevated(async (d, r, c) => {
    const id = s(r.path[2], 100); const decision = r.path[3];
    if (!["approve", "reject", "withdraw"].includes(decision)) return err(404, "Not found.");
    if (!UUID_RE.test(id)) return err(404, "Request not found.");
    const actor = { id: c.p.id, role: c.a.role };
    if (decision === "withdraw") return outcome(await d.plat.withdrawApproval(actor, id, d.now(), log(d, r, c)));
    const why = s(r.body.reason).trim(); const short = reasonBlock(why); if (short) return err(400, short);
    const row = await d.plat.approval(c.p.id, id); // paging phase 1c: by its id, never searched in the newest 200
    if (row?.payload.named && row.payload.named !== c.p.id) return err(403, `Only the named approver (${String(row.payload.namedName)}) can decide this request.`);
    const kept = row ? decisionReasonBlock(row.payload, why) ?? (row.kind === ERASE_KIND ? await erasureReasonBlock(d, String(row.payload.userId), why) : null) : null; if (kept) return err(400, kept); // the contact who confirmed a reset is in no log and no notice
    // what the change checks in the directory and the platform is read before the decision's transaction (connGuard.ts)
    const checked = decision === "approve" && row ? await group8Check(d, row, c.p.id) : { id: "", block: null };
    // what a tier or lock change replaces, read before it applies: the company's admins are told the old and the new
    const gov = decision === "approve" && row?.kind === GOVERNANCE_KIND && typeof row.payload.companyId === "string" ? { tenantId: row.payload.companyId, from: await d.plat.companyGovernance(c.p.id, row.payload.companyId) } : null;
    let after: (() => Promise<string | void>) | undefined; let warning: string | void; // set again if the decision is retried; run only once it has committed
    const out = await d.plat.decideApproval(actor, id, decision === "approve", why, d.now(), log(d, r, c), async (q, a, by) => { after = await applyGroup8(d, q, a, by, { id: c.p.id, name: c.p.person, ip: r.ip }, checked); });
    if (row && out.ok) await tellOutcome(d, row, decision === "approve" ? "approved" : "rejected", { by: c.p.person, reason: why });
    else if (row?.status === "Pending" && row.expiresAt <= d.now()) await tellOutcome(d, row, "expired"); // it ran out before this decision
    if (out.ok && after) warning = await after().catch(() => undefined); // never fails the committed decision (sendMail logs its own failures)
    // gap G4: a tier or lock change during an engagement's covered period is flagged to its auditors
    if (out.ok && gov && row) {
      await flagGovernanceChange(d, gov.tenantId, `Selvara changed the plan tier or locks: ${row.title}`).catch(() => undefined);
      await quiet("governance", async () => { const co = (await d.plat.companies(c.p.id, d.now())).find((x) => x.id === gov.tenantId); if (co) await tellGovernance(d, { id: row.id, ...gov, company: co.name, active: co.status === "Active", to: platformGovernanceOf(row.payload) }, r.ip); });
    }
    return out.ok && warning ? ok({ status: out.status, warning: `${warning}.` }) : outcome(out);
  });

  /* ---------- credential storage (gap G5; ADR-006 VC-31 and VC-32; migration 0045) ---------- */
  /** How Supabase Auth stores passwords and authenticator secrets on this project, counted by shape, with the verdicts. Super admins; read only. */
  const credentialStorage = staff(async (d, _r, c) => {
    if (c.a.role !== "super") return err(403, "Not permitted.");
    const rows = await d.plat.credentialStorage(c.p.id);
    return ok({ at: d.now(), rows, verdicts: credentialVerdicts(rows) });
  });

  /* ---------- platform-assisted approval (decision 4, migration 0034; SOD_MATRIX section 23) ---------- */
  /** The companies' people decisions waiting for platform staff: a company with one admin cannot decide its own invitation or grant, nor the MFA
   *  reset or password recovery of a member when nobody else there could approve it (0052). Super admins; the request only (company, kind, title,
   *  requester, the email, role and names concerned; for a reset what its approver reads), never workspace data. */
  const assistList = staff(async (d, _r, c) => {
    if (c.a.role !== "super") return err(403, "Not permitted.");
    const live = !!(await d.plat.elevation(c.p.id, d.now(), elevationSession(c.s.idHash)));
    return ok((await d.plat.assistRequests(c.p.id, d.now())).map(({ requestedBy: _id, tenantId: _t, reset, ...x }) => (void _id, void _t, { ...x, ...(reset ? { review: resetReview(reset.payload) } : {}), block: reset?.own ? RESET_OWN : live ? null : ELEVATE_FIRST })));
  });
  /** An elevated super admin decides one, with a reason; the company's log records it as platform-assisted, the platform log too, and the
   *  requester is told. Refused when the company now has an admin of its own who could decide it. */
  const assistDecide = elevated(async (d, r, c) => {
    const id = s(r.path[2], 100); const decision = r.path[3];
    if (decision !== "approve" && decision !== "reject") return err(404, "Not found.");
    if (!UUID_RE.test(id)) return err(404, "Request not found.");
    const why = s(r.body.reason).trim(); const short = reasonBlock(why); if (short) return err(400, short);
    const row = (await d.plat.assistRequests(c.p.id, d.now())).find((x) => x.id === id);
    if (!row) return err(404, ASSIST_REFUSED["not-found"].error);
    const approve = decision === "approve"; const said = () => h.entry(d, r, c.p, c.a, approve ? "platform.assist.approved" : "platform.assist.rejected", `${row.ref}: ${row.title} (${id}); reason: ${why}`);
    if (row.reset) { const out = await decideReset(d, { id: c.p.id, ip: r.ip }, row, approve, why, said()); return "error" in out ? err(out.code, out.error) : ok(out); } // an ordinary member's reset (0052)
    // Migration 0043: requiring single sign-on is checked as when a company admin approves it (an active connection an admin signed in
    // through, a break-glass admin, the plan); switching it off needs none of that.
    if (approve && row.kind === "team-setting" && row.detail.key === "sso.enforce" && row.detail.to !== "off") { const b = await enforceBlock(d, row.tenantId, r.ip, row.detail.to, false); if (b) return err(409, b); }
    if (approve && row.kind === "team-invite") { const out = await outsideRefusal(d, row.tenantId, String(row.detail.email ?? "")); if (out) return err(409, out); }
    if (approve) { const full = await approvalSeatRefusal(d, row.tenantId, "", row.kind, row.detail); if (full) return err(409, full); } // the plan's seats, again
    const had = approve && row.kind === "team-role" ? await leadsInForce(d, row.tenantId) : [];
    const out = await d.plat.assistDecide(c.p.id, id, approve, why, d.now(), said());
    if (out === "conflict" && row.kind === "team-role" && !(await d.plat.assistRequests(c.p.id, d.now())).some((x) => x.id === id)) // 0050: closed with the refusal
      return err(409, `${OWNER_KEEPS_ADMIN} This request was closed.`);
    if (out === "has-approver") await tellNowYours(d, row);
    if (out !== "ok") return err(ASSIST_REFUSED[out].code, ASSIST_REFUSED[out].error);
    if (approve && row.kind === "team-setting" && row.detail.key === "sso.enforce") { // as when a company admin approves it (core.ts approvalDecide)
      if (row.detail.to === "off") await settleRequirement(d, row.tenantId, r.ip); else { await breakGlassAfterSave(d, { tenantId: row.tenantId, id: "", ip: r.ip }); await endUncoveredSessions(d, row.tenantId, r.ip); }
    }
    if (approve && row.kind === "team-role") {
      await tellAssistedRole(d, row.tenantId, row.id, row.requestedBy);
      await afterLoss(d, { id: "", name: "System", role: "system", tenantId: row.tenantId, ip: r.ip }, { name: String(row.detail.name ?? "A company admin") }, row.detail.from === "admin" ? "is no longer a company admin" : "has another role now", had);
    }
    if (approve && row.kind === "team-setting") await flagGovernanceChange(d, row.tenantId, `${row.title} (decided by Selvara platform staff)`).catch(() => undefined); // gap G4
    if (approve && row.kind === "team-owner") await adminsChanged(d, { tenantId: row.tenantId, id: "", ip: r.ip }, row.requestedBy);
    await teamDecided(d, { tenantId: row.tenantId, company: row.company, a: row, approved: approve, by: "Selvara platform staff", reason: why, ip: r.ip });
    return ok({ status: approve ? "Approved" : "Rejected" });
  });

  /* ---------- platform audit log ---------- */
  /** GAP-083: one page of the platform's own entries, newest first (LIST_PAGE a page; `next` continues it), optionally for a range of whole UTC
   *  days and one exact action (adminlog.ts listQuery). The first page also verifies the whole chain. A read: any platform staff, not audited. */
  const auditList = staff(async (d, r, c) => {
    const q = listQuery(r.query); if (typeof q === "string") return err(400, q);
    const page = await d.plat.auditPage(c.p.id, { ...q, limit: LIST_PAGE + 1 });
    const entries = page.slice(0, LIST_PAGE); const next = page.length > LIST_PAGE ? entries[entries.length - 1].seq : null;
    if (q.before !== null) return ok({ entries, next });
    const bad = await d.plat.verifyAudit(c.p.id);
    return ok({ entries, next, verified: bad === null, firstBad: bad });
  });
  /** Every platform entry of [start, end), newest first, paged through (GAP-082); null past AUDIT_EXPORT_MAX. */
  const rangeRows = async (d: Deps, c: Ctx, start: number, end: number): Promise<PlatformAuditRow[] | null> => {
    const rows: PlatformAuditRow[] = []; let before: number | null = null;
    for (;;) {
      const page = await d.plat.auditPage(c.p.id, { from: start, to: end, before, limit: AUDIT_PAGE });
      rows.push(...page);
      if (rows.length > AUDIT_EXPORT_MAX) return null;
      if (page.length < AUDIT_PAGE) return rows;
      before = page[page.length - 1].seq;
    }
  };
  const TOO_MANY = `More than ${AUDIT_EXPORT_MAX.toLocaleString("en-GB")} entries in this range. Choose a shorter range.`;
  /** GAP-083: the platform's RoPA register (adminlog.ts PLATFORM_ROPA), read-only. A read: any platform staff, not audited. */
  const ropaGet = staff(async () => ok({ activities: PLATFORM_ROPA, note: ROPA_NOTE }));

  /* ---------- platform exports: owner decision 2026-12-05, a second elevated super admin approves each ---------- */
  /** The file of an approved export (reads only) and the entry that records it, as each export route answered and recorded it before the
   *  decision: GAP-082 the log for a range of whole UTC days (every entry, paged through; adminlog.exported with the range, the count and the
   *  chain head, GAP-069); GAP-083 the RoPA register (ropa.exported with the format) and an evidence package (every entry of the days with the
   *  register, SHA-256 digests of both, the chain's verification and head; evidence.package.generated with the reference, the range, the count
   *  and both digests in full, so the hash-chained log itself says what each package held). */
  const produce = async (d: Deps, c: Ctx, p: ExportAsk): Promise<{ body: Record<string, unknown>; action: string; target: string } | Res> => {
    if (p.what === "ropa") return { body: { what: "ropa", format: p.format, activities: PLATFORM_ROPA }, action: "ropa.exported", target: `${PLATFORM_ROPA.length} activities, ${p.format.toUpperCase()}` };
    const range = dayRange(p.from, p.to); if (typeof range === "string") return err(409, range);
    const rows = await rangeRows(d, c, range.start, range.end); if (!rows) return err(413, TOO_MANY);
    if (p.what === "log") {
      const chainHead = await d.plat.auditHead(c.p.id, d.now()); // GAP-069: the head goes out with the file, to check the log against later
      return { body: { what: "log", from: p.from, to: p.to, entries: rows, chainHead }, action: "adminlog.exported", target: `${rows.length} entries, ${p.from} to ${p.to} (UTC), CSV; chain head ${chainHead.n} ${chainHead.hash.slice(0, 16)}` };
    }
    const firstBad = await d.plat.verifyAudit(c.p.id); const chainHead = await d.plat.auditHead(c.p.id, d.now());
    const at = d.now(); const id = packageId(at, randomBytes(3).toString("hex"));
    const pk = buildPackage({ id, at, by: c.p.person, from: p.from, to: p.to, rows, chainHead, firstBad });
    return { body: { what: "package", id, fileName: `${id}.json`, content: pk.content, entries: pk.entries, entriesSha256: pk.entriesSha256, chainHead }, action: "evidence.package.generated",
      target: packageEntryText({ id, entries: pk.entries, from: p.from, to: p.to, ropaActivities: pk.ropaActivities, entriesSha256: pk.entriesSha256, ropaSha256: pk.ropaSha256,
        chain: `${firstBad === null ? "verified" : `broken at entry ${firstBad}`}, head ${chainHead.n} ${chainHead.hash.slice(0, 16)}` }) };
  };
  /** The approval of an export: the latest vote by someone other than the requester (the engine never counts the requester's), or null. */
  const approvalOf = (a: ApprovalRow) => a.votes.filter((v) => v.by !== a.requestedBy).sort((x, y) => y.at - x.at)[0] ?? null;
  /** Asks for an export: what (the log or a package for a range of whole UTC days, or the register as JSON or CSV) and why (10+ characters).
   *  Any platform staff who may read the log asks (no elevation: asking changes nothing); a different elevated super admin approves it under
   *  Requests (24 hours to decide, never the requester); nothing leaves before that. One open request per person and export. */
  const exportRequest = staff(async (d, r, c) => {
    const ask = exportAsk(r.body); if (typeof ask === "string") return err(400, ask);
    const none = await needSecond(d, c); if (none) return err(409, none);
    const subject = exportSubject(c.p.id, ask); const now = d.now();
    if (await d.plat.pendingApproval(c.p.id, EXPORT_KIND, subject, now)) return err(409, "You already asked for this export. It is waiting for approval.");
    const title = exportTitle(ask);
    const id = await requestDecision(d, c.p, { kind: EXPORT_KIND, title, subject, payload: { ...ask }, ttlMs: 24 * HOUR },
      now, h.entry(d, r, c.p, c.a, `approval.${EXPORT_KIND}.requested`, `${title}; reason: ${ask.reason}`));
    return { status: 202, body: { pending: true, id } };
  });
  /** The export requests, newest first (of the platform's newest 200 requests), with what the requester may still do: download it once within
   *  24 hours of the approval. A read: any platform staff, not audited. */
  const exportList = staff(async (d, _r, c) => {
    await sweepPlatform(d, c.p.id, true); // GAP-081: a request that ran out is recorded before the list is read
    const now = d.now(); const out = [];
    for (const x of (await d.plat.approvals(c.p.id)).filter((a) => a.kind === EXPORT_KIND)) {
      const p = x.payload as unknown as ExportAsk; const status = x.status === "Pending" && x.expiresAt <= now ? "Expired" : x.status;
      const vote = status === "Approved" ? approvalOf(x) : null; const mine = x.requestedBy === c.p.id; const until = vote ? vote.at + EXPORT_GRANT.MS : null;
      let download: "Ready" | "Downloaded" | "Window ended" | null = null;
      if (vote && mine) download = (await d.store.kvGet(EXPORT_GRANT.USED_NS, x.id)) ? "Downloaded" : until! > now && (await d.store.kvGet(EXPORT_GRANT.NS, x.id)) ? "Ready" : "Window ended";
      out.push({ id: x.id, title: x.title, what: p.what, from: p.from, to: p.to, format: p.format, reason: p.reason, status, requestedBy: x.requestedByName, mine, createdAt: x.createdAt, expiresAt: x.expiresAt,
        approvedBy: vote?.byName ?? null, approvedAt: vote?.at ?? null, downloadUntil: until, download });
    }
    return ok(out);
  });
  const NOT_YOURS = "Only the person who asked for this export can download it.";
  const USED = "This export was already downloaded. Ask again for another copy.";
  /** Downloads an approved export: only the requester, once, within 24 hours of the approval. The request is read again by its id (approved,
   *  by a different super admin); the file is made (reads only, so a refusal such as too many entries leaves the grant), then the grant is
   *  taken (single use: of two downloads at once only one gets the file), and the file's own entry and platform.export.downloaded are
   *  written before it goes back. */
  const exportDownload = staff(async (d, r, c) => {
    const id = s(r.path[3], 100); if (!UUID_RE.test(id)) return err(404, "Export request not found.");
    const a = await d.plat.approval(c.p.id, id); if (!a || a.kind !== EXPORT_KIND) return err(404, "Export request not found.");
    if (a.requestedBy !== c.p.id) return err(403, NOT_YOURS);
    const vote = a.status === "Approved" ? approvalOf(a) : null;
    if (!vote) return err(409, a.status === "Pending" ? "This export is waiting for a second platform super admin to approve it." : `This export request was ${a.status === "Approved" ? "not approved by a second platform super admin" : a.status.toLowerCase()}. Ask again.`);
    if (d.now() >= vote.at + EXPORT_GRANT.MS) return err(410, "The download window ended 24 hours after the approval. Ask for the export again.");
    const grant = await d.store.kvGet<ExportGrant>(EXPORT_GRANT.NS, id); if (!grant || grant.requestedBy !== c.p.id) return err(409, USED);
    const file = await produce(d, c, a.payload as unknown as ExportAsk); if ("status" in file) return file;
    const taken = await d.store.kvTake<ExportGrant>(EXPORT_GRANT.NS, id); if (!taken || taken.requestedBy !== c.p.id) return err(409, USED);
    await d.store.kvSet(EXPORT_GRANT.USED_NS, id, { at: d.now() }, 2 * EXPORT_GRANT.MS);
    await d.store.audit(h.entry(d, r, c.p, c.a, file.action, file.target));
    await d.store.audit(h.entry(d, r, c.p, c.a, "platform.export.downloaded", `${a.title} (${a.id}); requested by ${a.requestedByName}; approved by ${vote.byName}`));
    return ok(file.body);
  });
  /** Withdraws your own pending export request (Requests' Withdraw needs an elevated session; asking for an export does not). Recorded as
   *  approval.platform-audit-export.withdrawn. */
  const exportWithdraw = staff(async (d, r, c) => {
    const id = s(r.path[3], 100); if (!UUID_RE.test(id)) return err(404, "Export request not found.");
    const a = await d.plat.approval(c.p.id, id); if (!a || a.kind !== EXPORT_KIND) return err(404, "Export request not found.");
    return outcome(await d.plat.withdrawApproval({ id: c.p.id, role: c.a.role }, id, d.now(), log(d, r, c)));
  });
  /** GAP-069: verifies the platform chain (every entry, then the newest against the head) and, when given, whether the head recorded in an
   *  earlier export is still in it. Any platform staff who may see the log; recorded as adminlog.chain.verified. */
  const auditVerify = staff(async (d, r, c) => {
    const expect = parseExpectedHead(r.body.expectedHead); if (expect === "invalid") return err(400, EXPECTED_HEAD_FORMAT);
    const check = await d.plat.checkAudit(c.p.id, expect);
    await d.store.audit(h.entry(d, r, c.p, c.a, "adminlog.chain.verified", chainText(check) + (check.anchor ? `; ${anchorText(check.anchor)}` : "")));
    return ok({ intact: check.firstBad === null && (!check.anchor || check.anchor.contained), ...check });
  });

  /* ---------- LOG-05: signed audit checkpoints (checkpoint.ts, migration 0023) ---------- */
  /** The stored checkpoints (the bucket's platform-only prefix), newest first, and the set-up (key ids, never a key). Any platform staff. */
  const checkpointList = staff(async (d) => ok({ checkpoints: await listCheckpoints(d), setup: checkpointSetup(d) }));
  /** One stored checkpoint's JSON, read by the server (never a signed link to the platform prefix); recorded as adminlog.checkpoint.downloaded. */
  const checkpointGet = staff(async (d, r, c) => {
    const day = s(r.path[3], 10); if (!ISO_DAY.test(day)) return err(404, "Checkpoint not found.");
    const text = await readCheckpoint(d, day); if (text === null) return err(404, "Checkpoint not found.");
    await d.store.audit(h.entry(d, r, c.p, c.a, "adminlog.checkpoint.downloaded", `audit checkpoint ${day}`));
    return ok({ fileName: `audit-checkpoint-${day}.json`, content: text });
  });
  /** Verify a checkpoint: the signature against AUDIT_CHECKPOINT_PUBLIC_KEYS first (refused: nothing else is read), then every head in the
   *  database (platform_audit_checkpoint_check). Any platform staff; recorded as adminlog.checkpoint.verified either way. */
  const checkpointVerify = staff(async (d, r, c) => {
    const v = verifyHere(d, r.body.checkpoint);
    if (!("doc" in v)) {
      await d.store.audit(h.entry(d, r, c.p, c.a, "adminlog.checkpoint.verified", `refused (${v.reason}${v.kid ? `, key ${v.kid}` : ""})`));
      return ok({ valid: false, reason: v.reason, message: REFUSAL_TEXT[v.reason], ...(v.kid ? { kid: v.kid } : {}) });
    }
    const lines = (await d.plat.checkCheckpoint(c.p.id, v.doc.heads)).map((l) => ({ ...l, ...checkpointLineText(l) }));
    const bad = lines.filter((l) => !l.contained); const count = (k: string) => bad.filter((l) => l.reason === k).length;
    const detail = ["beyond-head", "missing", "hash-differs", "broken-before", "no-chain"].filter((k) => count(k)).map((k) => `${count(k)} ${k}`).join(", ");
    await d.store.audit(h.entry(d, r, c.p, c.a, "adminlog.checkpoint.verified", `${v.doc.createdAt.slice(0, 10)}, key ${v.doc.kid}: signature valid; ${lines.length - bad.length} of ${lines.length} scope(s) intact${detail ? `; ${detail}: ${bad.slice(0, 20).map((l) => l.companyRef).join(", ")}${bad.length > 20 ? ", ..." : ""}` : ""}`));
    return ok({ valid: true, intact: bad.length === 0, createdAt: v.doc.createdAt, environment: v.doc.environment, kid: v.doc.kid, lines });
  });

  return {
    "GET admin/audit/checkpoints": checkpointList, "GET admin/audit/checkpoints/:date": checkpointGet, "POST admin/audit/checkpoints/verify": checkpointVerify,
    "GET admin/elevation": elevationGet, "POST admin/elevation/challenge": elevationChallenge, "POST admin/elevation": elevationStart, "POST admin/elevation/end": elevationEnd,
    "GET admin/companies": companyList, "POST admin/companies": companyCreate, "GET admin/companies/:ref/governance": governanceGet, "POST admin/companies/:ref/governance": governanceRequest, "POST admin/companies/:ref/:action": companyAction,
        "GET admin/security/credential-storage": credentialStorage, "GET admin/assisted-requests": assistList, "POST admin/assisted-requests/:id/:decision": assistDecide, "GET admin/approvals": approvalList, "POST admin/approvals/:id/:decision": approvalDecide, "GET admin/audit": auditList, "POST admin/audit/verify": auditVerify,
    "GET admin/audit/ropa": ropaGet, "GET admin/audit/export-requests": exportList, "POST admin/audit/export-requests": exportRequest, "POST admin/audit/export-requests/:id/download": exportDownload,
    "POST admin/audit/export-requests/:id/withdraw": exportWithdraw,
  };
}
