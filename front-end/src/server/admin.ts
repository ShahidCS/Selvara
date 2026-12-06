/* Server-only. The Admin Console API (slice 3a). Platform staff only: super admins and support read; only a platform super admin with a live
   elevation (reason, ticket, 60 minutes at most) changes anything, and every company change is a request another super admin approves
   (docs/security/SOD_MATRIX.md sections 2 and 3). The database checks the elevation again for the company functions (migration 0006).
   Registered into core.ts's route table through `adminRoutes`, which receives core's helpers (no import cycle). */
import { scalarText } from "@/server/text";
import { sendMail } from "./mail";
import { approvalBlock, companyBlock, elevationBlock, reasonBlock } from "@/lib/rules";
import { isEmail } from "@/lib/security";
import type { Ctx, Req, Res } from "./core";
import type { Log, Outcome } from "./directory";
import type { AuditRow, Deps, Profile } from "./types";
import { REINVITE_KIND, type PlatformAuditRow, type PlatformKind, type ReinviteOpenInvite } from "./platform";
import { applyGroup8, group8Check } from "./admin8";
import { openClosure, pstoreOf as closurePstore } from "./closure";
import { logSecurityEvent } from "./errors";
import { verifyAssertion } from "@/lib/webauthn";
import { EXPECTED_HEAD_FORMAT, anchorText, chainText, parseExpectedHead } from "@/lib/auditHead";
import { ISO_DAY, REFUSAL_TEXT, checkpointLineText } from "@/lib/auditCheckpoint";
import { checkpointSetup, listCheckpoints, readCheckpoint, verifyHere } from "./checkpoint";
import { recordRanOut, sweepPlatform } from "./expiry";
import { randomBytes } from "node:crypto";
import { LIST_PAGE, PLATFORM_ROPA, ROPA_NOTE, buildPackage, dayRange, listQuery, packageId } from "./adminlog";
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
    return (await d.plat.elevation(c.p.id, d.now())) ? fn(d, r, c) : err(403, ELEVATE_FIRST);
  });
  const log = (d: Deps, r: Req, c: Ctx): Log => (action, target) => h.entry(d, r, c.p, c.a, action, target);
  const needSecond = async (d: Deps, c: Ctx) => (await d.plat.superAdmins(c.p.id)).filter((x) => x !== c.p.id).length < 1
    ? "No other platform super admin can approve this. Add a second one first (docs/guides/SUPABASE.md section 5)." : null;

  /* ---------- elevation ---------- */
  const elevationGet = staff(async (d, _r, c) => ok({ elevation: await d.plat.elevation(c.p.id, d.now()), canElevate: c.a.role === "super" }));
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
    const at = d.now();
    const row = await d.plat.startElevation(c.p.id, e, at, h.entry(d, r, c.p, c.a, "platform.elevation.started",
      `${e.minutes} minutes; ticket ${e.ticket}; reason: ${e.reason}; passkey confirmed with user verification (${key.label || "passkey"}, ${new Date(at).toISOString().slice(0, 19)}Z)`));
    return row ? ok({ elevation: row }) : err(409, "This account is already elevated, or has a support session open. End it first.");
  });
  const elevationEnd = staff(async (d, r, c) => {
    const done = await d.plat.endElevation(c.p.id, d.now(), h.entry(d, r, c.p, c.a, "platform.elevation.ended", "ended early"));
    return done ? ok() : err(409, "This account is not elevated.");
  });

  /* ---------- companies ---------- */
  const companyList = staff(async (d, _r, c) => ok(await d.plat.companies(c.p.id, d.now())));
  /** Asks to create a company with its first admin (by invitation). Another super admin approves; the company exists only then. */
  const companyCreate = elevated(async (d, r, c) => {
    const ref = s(r.body.ref, 40).trim().toLowerCase(); const name = s(r.body.name, 120).trim(); const adminEmail = s(r.body.adminEmail, 254).trim().toLowerCase(); const now = d.now();
    const bad = companyBlock({ ref, name }); if (bad) return err(400, bad);
    if (!isEmail(adminEmail)) return err(400, "Enter the first admin's work email.");
    if ((await d.plat.companies(c.p.id, d.now())).some((x) => x.ref === ref) || (await d.plat.pendingApproval(c.p.id, "platform-company-create", ref, now))) return err(409, "That company code is taken or already requested.");
    const p = await d.store.profileByEmail(adminEmail); if (p && (await d.dir.platformRole(p.id))) return err(409, "Platform staff cannot be a company admin.");
    const none = await needSecond(d, c); if (none) return err(409, none);
    const title = `Create company ${ref} (${name}) with first admin ${adminEmail}`;
    const id = await d.plat.requestApproval(c.p.id, { kind: "platform-company-create", title, subject: ref, payload: { ref, name, adminEmail }, ttlMs: 24 * HOUR },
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
      if (await d.plat.pendingApproval(c.p.id, REINVITE_KIND, co.id, now)) return err(409, "A request to invite a first admin to this company is already pending.");
      const none = await needSecond(d, c); if (none) return err(409, none);
      const title = `Invite a new first admin to ${co.ref} (${co.name}): ${adminEmail}`;
      const id = await d.plat.requestApproval(c.p.id, { kind: REINVITE_KIND, title, subject: co.id, payload: { companyId: co.id, ref: co.ref, name: co.name, adminEmail, reason }, ttlMs: 24 * HOUR },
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
    const id = await d.plat.requestApproval(c.p.id, { kind, title, subject: co.id, payload: { companyId: co.id, ref: co.ref, reason }, ttlMs: 24 * HOUR },
      now, h.entry(d, r, c.p, c.a, `approval.${kind}.requested`, `${title}; reason: ${reason}`));
    return { status: 202, body: { pending: true, id } };
  });

  /* ---------- platform requests (four-eyes) ---------- */
  const approvalList = staff(async (d, _r, c) => {
    await sweepPlatform(d, c.p.id, true); // GAP-081: every request that ran out is marked before the list is read
    const now = d.now(); const live = c.a.role === "super" && !!(await d.plat.elevation(c.p.id, now));
    return ok((await d.plat.approvals(c.p.id)).map((x) => {
      const status = x.status === "Pending" && x.expiresAt <= now ? "Expired" : x.status;
      const rule = status === "Pending" ? approvalBlock({ key: c.p.id, base: c.a.role }, { status, expiresAt: x.expiresAt, approverRoles: x.approverRoles, requestedBy: x.requestedBy, forbid: x.forbid, votes: x.votes.map((v) => v.by) }, now) : null;
      return { id: x.id, kind: x.kind, title: x.title, requestedBy: x.requestedByName, status, createdAt: x.createdAt, expiresAt: x.expiresAt, reason: x.decidedReason ?? null,
        votes: x.votes.map((v) => ({ by: v.byName, at: v.at, reason: v.reason })), mine: x.requestedBy === c.p.id, named: x.payload.namedName ?? null, payload: summary(x.payload),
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
    // what the change checks in the directory and the platform is read before the decision's transaction (connGuard.ts)
    const checked = decision === "approve" && row ? await group8Check(d, row, c.p.id) : { id: "", block: null };
    let after: (() => Promise<void>) | undefined; // set again if the decision is retried; run only once it has committed
    const out = await d.plat.decideApproval(actor, id, decision === "approve", why, d.now(), log(d, r, c), async (q, a, by) => { after = await applyGroup8(d, q, a, by, { id: c.p.id, name: c.p.person, ip: r.ip }, checked); });
    if (out.ok && after) await after().catch(() => undefined); // never fails the committed decision (sendMail logs its own failures)
    return outcome(out);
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
  /** GAP-082: the platform log for a range of whole UTC days, every entry (paged through, not only the newest the screen shows), recorded as
   *  adminlog.exported with the range and the row count before the rows go back. A read: no elevation, any platform staff who may see the log. */
  const auditExport = staff(async (d, r, c) => {
    const from = s(r.body.from, 10); const to = s(r.body.to, 10);
    const range = dayRange(from, to); if (typeof range === "string") return err(400, range);
    const rows = await rangeRows(d, c, range.start, range.end); if (!rows) return err(413, TOO_MANY);
    const chainHead = await d.plat.auditHead(c.p.id, d.now()); // GAP-069: the head goes out with the file, to check the log against later
    await d.store.audit(h.entry(d, r, c.p, c.a, "adminlog.exported", `${rows.length} entries, ${from} to ${to} (UTC), CSV; chain head ${chainHead.n} ${chainHead.hash.slice(0, 16)}`));
    return ok({ entries: rows, chainHead });
  });
  /** GAP-083: the platform's RoPA register (adminlog.ts PLATFORM_ROPA), read-only. A read: any platform staff, not audited. */
  const ropaGet = staff(async () => ok({ activities: PLATFORM_ROPA, note: ROPA_NOTE }));
  /** GAP-083: the register as a file (the browser writes JSON or CSV from it), recorded as ropa.exported with the format first. */
  const ropaExport = staff(async (d, r, c) => {
    const format = s(r.body.format, 4); if (format !== "json" && format !== "csv") return err(400, "Choose JSON or CSV.");
    await d.store.audit(h.entry(d, r, c.p, c.a, "ropa.exported", `${PLATFORM_ROPA.length} activities, ${format.toUpperCase()}`));
    return ok({ activities: PLATFORM_ROPA });
  });
  /** GAP-083: an evidence package of a range of whole UTC days (every entry, as the export) with the RoPA register, SHA-256 digests of both,
   *  the chain's verification and its head. Recorded first as evidence.package.generated with the reference, the range, the count and both
   *  digests in full, so the hash-chained log itself says what each package held. A read: any platform staff, no elevation. */
  const packageCreate = staff(async (d, r, c) => {
    const from = s(r.body.from, 10); const to = s(r.body.to, 10);
    const range = dayRange(from, to); if (typeof range === "string") return err(400, range);
    const rows = await rangeRows(d, c, range.start, range.end); if (!rows) return err(413, TOO_MANY);
    const firstBad = await d.plat.verifyAudit(c.p.id); const chainHead = await d.plat.auditHead(c.p.id, d.now());
    const at = d.now(); const id = packageId(at, randomBytes(3).toString("hex"));
    const p = buildPackage({ id, at, by: c.p.person, from, to, rows, chainHead, firstBad });
    await d.store.audit(h.entry(d, r, c.p, c.a, "evidence.package.generated", packageEntryText({ id, entries: p.entries, from, to, ropaActivities: p.ropaActivities, entriesSha256: p.entriesSha256, ropaSha256: p.ropaSha256,
      chain: `${firstBad === null ? "verified" : `broken at entry ${firstBad}`}, head ${chainHead.n} ${chainHead.hash.slice(0, 16)}` })));
    return ok({ id, fileName: `${id}.json`, content: p.content, entries: p.entries, entriesSha256: p.entriesSha256, chainHead });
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
    "GET admin/companies": companyList, "POST admin/companies": companyCreate, "POST admin/companies/:ref/:action": companyAction,
    "GET admin/approvals": approvalList, "POST admin/approvals/:id/:decision": approvalDecide, "GET admin/audit": auditList, "POST admin/audit/export": auditExport, "POST admin/audit/verify": auditVerify,
    "GET admin/audit/ropa": ropaGet, "POST admin/audit/ropa/export": ropaExport, "POST admin/audit/packages": packageCreate,
  };
}
