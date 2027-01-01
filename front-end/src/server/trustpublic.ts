/* Server-only. The anonymous public Trust Center (production programme group 8b; inventory group 4, section 4 and group 8, E12-E15), at
   /trust/<company code>. Off until a company turns it on (a second admin or owner approves, server/ws/trust.ts). What anyone sees is the same
   page members see, built from the company's own records and only the sections the company publishes (a hidden section is not sent at
   all): its name, public answers, approved sub-processors, control status by domain (off unless a second admin approved showing it),
   recent publications and documents. Public documents are listed and open for anyone; documents under NDA are only counted, and named
   only to a verified visitor they were granted to (as a viewer of their company's account), who opens them after accepting the NDA
   themselves (security fix F1-02).
   - Verifying: a work email (personal and temporary domains refused), a one-time code by email, then a visitor session for this company
     (server/visitor.ts). Without email set up, the page is read-only and says so. A wrong code tried against the live code is recorded in the
     company's log (trust.visitor.code_failed, attempt n of 5; owner decision 2026-12-05, as the vendor portal), never the code itself.
   - Requests: for "Documents under NDA" with a reason (the approver chooses which to grant), 3 an hour per address, one pending at a time, 200 pending at most; a blocked domain may ask, but its requests cannot be
     approved. Questions to the chatbot: 20 an hour per network address, answered only from public answers. Paging phase 1b: the limits
     count the requests by address, status and time (targeted reads), never in a list cut at 5,000 (trust requests are never pruned).
   - Subscriptions: verified addresses only; each update email carries a one-click unsubscribe link (the subscription is found by its token).
     A new public document is emailed to every subscriber after its publication was approved and committed (paging phase 1b: in batches,
     continued by later requests and the scheduled job; never cut at 2,000).
   - Documents are viewed and downloaded through the server (WS2, phase 1b: GET trust-public/<code>/files/<id>/<as>, server/files/serve.ts),
     never through a storage link: each view, preview or download counts against the open limits (60 an hour per network address, 1,000 an
     hour per company) and is audited when it is served (file.viewed or file.downloaded).
   - Everything a visitor does is written to the company's audit log as "Visitor <masked address>" (or "Public visitor").
   - A closing company (its closure's export window, server/closing.ts) has no public page: every route answers "not available". */
import { scalarText } from "@/server/text";
import { createHash, randomBytes } from "node:crypto";
import type { Req, Res } from "./core";
import { mailConfigured, maskEmail, sendMail } from "./mail";
import type { Deps } from "./types";
import { checkCode, endVisitor, sendCode, visitorOf, workEmailBlock, type Visitor, type WrongCode } from "./visitor";
import { onCommitted } from "./ws/common";
import { WsConflict, WsRefused, cursorOf, type Actor, type Rec, type ScanCursor, type WsTx } from "./ws/store";
import { logFailure, logSecurityEvent } from "./errors";
import { accountFor, accountsOf, acceptNda, activity, liveAccess, ndaCurrent, ndaOk, recordNda, sendNdaCopy, trustStamp, untilOf, visitorSignedOut, visitorStamp, blockedBy, botAnswer, labelOf, NDA_RECORD, pageView, settings, visitorKey, hasNdaDocs, type Chat, type Resource, type Settings, type TrustRequest, publicAnswers } from "./ws/trust";
import { canAskDocs, isNdaDoc, NDA_DOCS, noAnswerText, sectionLabel, sectionsOf, statedIdentity } from "@/lib/trustSections";
import { companyClosing } from "./closing";
import { FILE_AS, type FileAs } from "@/lib/fileAccess";
import { serveFile } from "./files/serve";
import { effectiveAll, settingOf } from "@/lib/governance";

const ok = (body?: unknown, cookies?: string[]): Res => ({ status: body === undefined ? 204 : 200, body, cookies });
const err = (status: number, error: string): Res => ({ status, body: { error } });
const s = (v: unknown, max = 300) => scalarText(v).slice(0, max).trim();
const h = (v: string) => createHash("sha256").update(v).digest("hex");
const HOUR = 3600_000;
const NOT_PUBLIC = "This Trust Center is not public.";
const NO_MAIL = "Verifying an address needs email, which this Trust Center has not set up yet.";
interface Sub { email: string; at: string; token: string }

const NOT_AVAILABLE_PAGE = "This Trust Center is not available.";
/** The company of a public page: its code must belong to an active company whose page is on, and not a closing one (GAP-077 follow-up). */
async function companyOf(d: Deps, ref: unknown): Promise<string | null> {
  const code = s(ref, 40).toLowerCase(); const id = /^[a-z0-9-]{2,40}$/.test(code) ? await d.dir.companyByCode(code) : null;
  // a closing company's page, requests, NDA and documents are not available (its suspension already hides it; this holds even if it did not)
  if (id && (await companyClosing(d, id))) throw new WsRefused(NOT_AVAILABLE_PAGE, 403);
  return id;
}
const actorFor = (tenantId: string, ip: string, v?: Visitor | null): Actor => ({ id: "", name: v ? `Visitor ${maskEmail(v.email)}` : "Public visitor", role: "viewer", tenantId, ip });
/** Runs `work` for a company whose public page is on; null when it is not. */
async function onPage<T>(d: Deps, r: Req, ref: unknown, work: (t: WsTx, tenantId: string, page: { name: string; ref: string }, v: Visitor | null) => Promise<T>): Promise<T | null> {
  const tenantId = await companyOf(d, ref); if (!tenantId) return null;
  const v = await visitorOf(d, r, "trust"); const me = v && v.tenantId === tenantId && !(await visitorSignedOut(d, tenantId, v.email, v.created)) ? v : null; // BP-034: revoking a viewer ends their sessions
  return d.ws.tx(actorFor(tenantId, r.ip, me), d.now(), async (t) => {
    // read only: a visit never creates anything for a company whose page is off
    const page = (await t.get<Settings>("trust-settings", "settings"))?.data.publicPage; if (!page?.on) return null;
    return work(t, tenantId, page, me);
  });
}
const guard = (fn: (d: Deps, r: Req) => Promise<Res>) => async (d: Deps, r: Req): Promise<Res> => {
  try { return await fn(d, r); } catch (e) { if (e instanceof WsRefused) return err(e.status, e.message); if (e instanceof WsConflict) return err(409, e.message); throw e; }
};
const bad = (m: string, status = 400): never => { throw new WsRefused(m, status); };
async function under(d: Deps, bucket: string, key: string, max: number) {
  const now = d.now(); const list = ((await d.store.kvGet<number[]>(bucket, key)) ?? []).filter((x) => now - x < HOUR);
  if (list.length >= max) return false; await d.store.kvSet(bucket, key, [...list, now], HOUR); return true;
}

const view = guard(async (d, r) => {
  const tid = await companyOf(d, r.path[1]); if (!tid) return err(404, NOT_PUBLIC);
  const tier = (await d.dir.governanceOf(tid, "")).platform.tier; // read before the unit of work (connGuard.ts)
  const out = await onPage(d, r, r.path[1], async (t, _tid, page, v) => {
    const pv = await pageView(d, t, v ? visitorKey(d, v.email) : null, tier);
    return {
      company: page.name, ref: page.ref, mail: mailConfigured(d), privacyUrl: pv.privacyUrl, ...pv.view,
      visitor: v ? {
        email: maskEmail(v.email), account: pv.mine ? { company: pv.mine.acct.company, nda: pv.nda.state === "accepted" ? "Accepted" : pv.nda.state === "pending" ? "Pending" : "Again", access: pv.granted, ...untilOf(pv) } : null, ndaTerms: { version: pv.nda.version, text: pv.nda.text },
        requests: (await t.list<TrustRequest>("trust-request")).map((x) => x.data).filter((x) => x.who === v.email).map((x) => ({ resource: pv.requestLabel(x), status: x.status, at: x.at })),
        subscribed: !!(await t.get<Sub>("trust-sub", `v-${h(v.email).slice(0, 32)}`))?.data.token,
      } : null,
    };
  });
  return out ? ok(out) : err(404, NOT_PUBLIC);
});
const code = guard(async (d, r) => {
  if (!mailConfigured(d)) return err(409, NO_MAIL);
  const email = s(r.body.email, 254).toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return err(400, "Enter a valid email address.");
  const block = workEmailBlock(email); if (block) return err(400, block);
  const tenantId = await onPage(d, r, r.path[1], async (_t, tid) => tid); if (!tenantId) return err(404, NOT_PUBLIC);
  if (!(await sendCode(d, r, { tenantId, purpose: "trust", subject: "visitor", email }, "the Trust Center"))) return err(429, "Too many codes asked for. Wait an hour, then try again.");
  return ok({ sent: true, to: maskEmail(email) });
});
const verify = guard(async (d, r) => {
  const tenantId = await onPage(d, r, r.path[1], async (_t, tid) => tid); if (!tenantId) return err(404, NOT_PUBLIC);
  const email = s(r.body.email, 254).toLowerCase();
  const res = await checkCode(d, r, { tenantId, purpose: "trust", subject: "visitor", email }, s(r.body.code, 12));
  if (res.ok === false) { if (res.wrong) await wrongCode(d, r, tenantId, email, res.wrong); return err(400, res.error); }
  await d.ws.tx(actorFor(tenantId, r.ip, { tenantId, email } as Visitor), d.now(), (t) => t.audit("trust.visitor.verified", maskEmail(email), "Policy"));
  return ok({ ok: true }, [res.cookie]);
});
/** Owner decision 2026-12-05, as the vendor portal does (GAP-056 follow-up): a wrong emailed code tried against the live code of this address
 *  is recorded in the company's log (trust.visitor.code_failed, "attempt n of 5"; the fifth says the code no longer works) and the security
 *  log (a hash instead of the address). Never the code typed, and no more about the visitor than the masked address every visitor entry
 *  carries. A code goes only to the address that asked, works for 5 tries, and at most 5 are sent an hour (visitor.ts), so one address writes
 *  at most 25 entries an hour; tries without a live code (an expired or used code, the hourly limit) write nothing. */
async function wrongCode(d: Deps, r: Req, tenantId: string, email: string, w: WrongCode) {
  logSecurityEvent({ event: "trust-public.code.failed", route: "POST trust-public/:ref/verify", ip: r.ip, subject: h(`log-subject|${email}`).slice(0, 16) }, d.now());
  await d.ws.tx(actorFor(tenantId, r.ip, { tenantId, email } as Visitor), d.now(), (t) => t.audit("trust.visitor.code_failed",
    `Public page: emailed code not accepted (attempt ${w.attempt} of 5)${w.ended ? "; that code no longer works, a new one is needed" : ""}`, "Policy"));
}
/** A verified visitor of this page, or a refusal. */
const verified = (v: Visitor | null): Visitor => v ?? bad("Confirm your email address first.", 401);
const NO_DOC = "Document not found.";
/** A verified visitor asks for "Documents under NDA" with their full name, company, relationship and a reason (BP-038; the documents'
 *  names are not shown, so none is named); naming a public
 *  document says to open it; naming one under NDA not granted to them answers as if it did not exist. */
const request = guard(async (d, r) => {
  const out = await onPage(d, r, r.path[1], async (t, _tid, _page, v0) => {
    const v = verified(v0);
    if (!sectionsOf((await settings(t)).data.sections).documents) bad(NO_DOC, 404);
    const rid = s(r.body.resourceId, 20); const rec = rid ? await t.get<Resource>("trust-resource", rid) : null;
    const mine = accountFor(await accountsOf(d, t), visitorKey(d, v.email));
    if (rid && (!rec || (isNdaDoc(rec.data.access) && !liveAccess(mine?.person, t.now).includes(rec.id)))) bad(NO_DOC, 404); // GAP-061: per person; phase 3a: until it ends
    // paging phase 1b: counted by address and hour, and by status, in every request of the company (never a list cut at 5,000)
    if ((await t.count("trust-request", { who: v.email, atMs: { gt: t.now - HOUR } })) >= 3) bad("Too many requests. Please wait an hour before trying again.", 429);
    if (rec) return { queued: false, why: rec.data.access === "Public" ? "This document is public: open it directly." : "You already have access to this document." };
    const reason = s(r.body.reason, 300); if (reason.length < 10) bad("Give a reason of at least 10 characters.", 400);
    const who = statedIdentity(r.body); if ("error" in who) return bad(who.error); // BP-038: who is asking, for the approver
    if ((await t.find<TrustRequest>("trust-request", { who: v.email, status: "Pending" })).some((x) => !x.data.resourceId)) return { queued: false, why: "You already asked for documents under NDA. You get an email when it is decided." };
    const dom = v.email.split("@")[1]; let fromDomain = 0;
    await t.scan<TrustRequest>("trust-request", { status: "Pending" }, (b) => { fromDomain += b.filter((x) => String(x.data.who ?? "").endsWith(`@${dom}`)).length; return fromDomain < 10; });
    if (fromDomain >= 10) bad("Your organisation has many requests waiting. Please wait until they are decided.", 429);
    if ((await t.count("trust-request", { status: "Pending" })) >= 200) bad("Requests cannot be taken right now. Please try again later, or ask your contact at the company.", 503);
    const id = `TR-${await t.next("trust-request", 0)}`;
    await t.insert("trust-request", id, { id, who: v.email, whoId: "", company: labelOf(v.email), resource: NDA_DOCS, resourceId: "", reason, at: new Date(t.now).toISOString().slice(0, 10), atMs: t.now, status: "Pending", stated: who } satisfies TrustRequest);
    await t.audit("trust.access.requested", `${id}: ${NDA_DOCS} (public page)${blockedBy(v.email, (await settings(t)).data.blocked.map((b) => b.domain)).length ? "; blocked domain" : ""}`, "Policy");
    return { queued: true };
  });
  return out ? ok(out) : err(404, NOT_PUBLIC);
});
/** The NDA is accepted by this visitor for themselves; it never covers a colleague at the same company. */
const nda = guard(async (d, r) => {
  const tid = await companyOf(d, r.path[1]); if (!tid) return err(404, NOT_PUBLIC);
  const g = await d.dir.governanceOf(tid, ""); const months = settingOf<number>(effectiveAll(g.platform, g.company), "trust.ndaMonths"); // phase 3c, read before the unit of work (connGuard.ts)
  const out = await onPage(d, r, r.path[1], async (t, _tid, page, v0) => {
    const v = verified(v0);
    const mine = accountFor(await accountsOf(d, t), visitorKey(d, v.email)) ?? bad("You have no access yet. Request documents first.", 409);
    const cur = ndaCurrent((await settings(t)).data, t.now);
    const res = acceptNda(mine.person, cur, r.body.version, t.now, months, maskEmail(v.email)); if (res.refused) bad(res.refused, 409);
    await t.update("trust-account", mine.rec.id, mine.acct, mine.rec.version);
    const rec = await recordNda(t, mine, cur, { email: v.email, name: mine.person.stated?.name ?? "" }); // BP-037: kept whatever happens to the access
    await t.audit("trust.nda.accepted", `${mine.acct.company} by ${maskEmail(v.email)} (public page): version ${cur.version} (sha256 ${cur.sha256.slice(0, 16)}), until ${new Date(mine.person.nda!.until!).toISOString().slice(0, 10)}`, "Policy", false, { record: { kind: NDA_RECORD, id: rec.id } });
    return { rec, text: cur.text, company: page.name, actor: t.actor.name };
  });
  if (!out) return err(404, NOT_PUBLIC);
  const copied = await sendNdaCopy(d, out.company, out.rec, out.text, { tenantId: tid, actor: out.actor, ip: r.ip });
  return ok({ ok: true, copied });
});
/** A document's file for the viewer or a download (as: view, download or preview): public documents for anyone, a document under NDA only
 *  for the verified visitor it was granted to, after they accepted the NDA. The same checks and limits as opening it before. */
const docFile = guard(async (d, r) => {
  const as = r.path[4] as FileAs; if (!FILE_AS.includes(as)) return err(404, "Not found.");
  const tid = await companyOf(d, r.path[1]); if (!tid) return err(404, NOT_PUBLIC);
  if (!(await under(d, "trust-open", h(`${tid}|${r.ip}`).slice(0, 32), 60)) || !(await under(d, "trust-open-co", h(tid).slice(0, 32), 1000))) return err(429, "Too many documents opened. Please wait an hour.");
  const tier = (await d.dir.governanceOf(tid, "")).platform.tier; // phase 3b, read before the unit of work (connGuard.ts)
  const out = await onPage(d, r, r.path[1], async (t, _tid, _page, v) => {
    if (!sectionsOf((await settings(t)).data.sections).documents) bad(NO_DOC, 404);
    const rec = (await t.get<Resource>("trust-resource", s(r.path[3], 20))) ?? bad(NO_DOC, 404); const x = rec.data;
    let stamp: ReturnType<typeof trustStamp> | undefined;
    if (x.access !== "Public") {
      const me = verified(v); const mine = accountFor(await accountsOf(d, t), visitorKey(d, me.email));
      if (!mine || !liveAccess(mine.person, t.now).includes(x.id)) bad(NO_DOC, 404); // GAP-061: granted to this visitor; phase 3a: until it ends
      if (!x.file) bad("No file has been attached to this document yet.", 404);
      if (!ndaOk(mine!.person, ndaCurrent((await settings(t)).data, t.now), t.now)) bad("Accept the NDA first.", 403); // phase 3c
      stamp = trustStamp(x, mine!.person, visitorStamp(mine!, me.email), tier); // phase 3b
    }
    if (!x.file) bad("No file has been attached to this document yet.", 404);
    return serveFile(d, r, t, { surface: "trust-public", recordId: rec.id, recordVersion: rec.version, fileId: rec.id, name: x.file!.name, path: x.file!.path, sha256: x.file!.sha256, cat: "Policy",
      onServed: (tt, how) => activity(tt, `${how === "download" ? "Downloaded" : "Viewed"} ${x.name} (public page)`), ...(stamp ? { stamp } : {}) }, as);
  });
  return out ?? err(404, NOT_PUBLIC); // the served file (or a refusal) as serveFile answered it
});
const subscribe = guard(async (d, r) => {
  const out = await onPage(d, r, r.path[1], async (t, _tid, _page, v0) => {
    const v = verified(v0); const id = `v-${h(v.email).slice(0, 32)}`;
    const sub: Sub = { email: v.email, at: new Date(t.now).toISOString().slice(0, 10), token: randomBytes(24).toString("base64url") };
    const was = await t.get<Sub>("trust-sub", id);
    if (was?.data.token) bad("You are already subscribed.", 409);
    if (was) await t.update("trust-sub", id, sub, was.version); else await t.insert("trust-sub", id, sub); // again after unsubscribing
    await t.audit("trust.subscribed", `${maskEmail(v.email)} (public page)`, "Policy");
    return { ok: true };
  });
  return out ? ok(out) : err(404, NOT_PUBLIC);
});
/** One-click unsubscribe from the link in an update email (no session needed; the token is the subscription's own). */
const unsubscribe = guard(async (d, r) => {
  const token = s(r.body.token, 64); if (token.length < 20) return err(404, "This link is not valid.");
  // works even when the page has been turned off: a subscriber can always leave
  const tenantId = await companyOf(d, r.path[1]); if (!tenantId) return err(404, "This link is not valid.");
  const out = await d.ws.tx(actorFor(tenantId, r.ip), d.now(), async (t) => {
    const sub = (await t.find<Sub>("trust-sub", { token })).find((x) => x.data.token && x.data.token === token); if (!sub) return "gone" as const; // by its token (paging phase 1b)
    await t.update("trust-sub", sub.id, { ...sub.data, email: "", token: "", ended: new Date(t.now).toISOString().slice(0, 10) }, sub.version); // kept as a tombstone, without the address
    await t.audit("trust.unsubscribed", "a subscriber (public page)", "Policy");
    return "done" as const;
  });
  return out === "gone" ? err(404, "This subscription has already ended.") : ok({ ok: true });
});
const ask = guard(async (d, r) => {
  const q = s(r.body.q, 1000); if (!q) return err(400, "Enter a question first");
  const tid = await companyOf(d, r.path[1]); if (!tid) return err(404, NOT_PUBLIC);
  // per network address and per company (the company's own log and records stay bounded)
  if (!(await under(d, "trust-ask", h(`${tid}|${r.ip}`).slice(0, 32), 20))) return err(429, "Too many questions. Please wait an hour before asking again.");
  if (!(await under(d, "trust-ask-co", h(tid).slice(0, 32), 300))) return err(429, "This Trust Center has had many questions in the last hour. Please try again later.");
  const out = await onPage(d, r, r.path[1], async (t, _tid, _page, v) => {
    const cfg = (await settings(t)).data; const ans = cfg.chatbot ? botAnswer(q, await publicAnswers(t, cfg)) : null;
    const reply = ans ?? noAnswerText({ documents: canAskDocs({ shown: sectionsOf(cfg.sections).documents, nda: await hasNdaDocs(t), known: !!v, mail: mailConfigured(d) }), known: !!v });
    const id = `TC-${await t.next("trust-chat", 0)}`;
    await t.insert("trust-chat", id, { id, at: new Date(t.now).toISOString().slice(0, 10), atMs: t.now, who: v ? v.email.split("@")[1] : "anonymous", whoId: "", q, a: reply, answered: !!ans } satisfies Chat);
    await t.audit("trust.question.asked", `${q.slice(0, 60)} (public page)`, "Policy");
    return { ans, reply };
  });
  return out ? ok(out) : err(404, NOT_PUBLIC);
});

/* Update emails (paging phase 1b): after a document's publication is approved and committed, one run (record trust-fanout, TF-<n>) starts
   for the titles made public, audited with the number of subscribers (trust.updates.queued; never an address). Its subscribers are read a
   batch at a time after the run's cursor, oldest first, and each gets one email per title, in small concurrent batches within a time budget:
   15 seconds right after the approval, 5 more each time an admin opens the Trust Center, and the scheduled job (cron/purge daily, and
   cron/reminders) continues every company with a run left. The cursor and the counts are saved after each batch, so a run that is stopped
   (the time is up, the function ends) continues where it stopped, and at most the batch in flight could be sent twice. When no subscriber is
   left the run is closed and audited (trust.updates.sent, with how many were sent and failed). Emails go only while the page is on and shows
   its Documents section, and name only documents that are public and have a file: this is checked before each batch, and turning the page or
   the section off ends the run (trust.updates.stopped): what it held is never sent later. A lock keeps two requests from sending the same run. Before this release the emails waited in a key-value outbox
   (at most 5,000, from the first 2,000 subscribers): one still waiting is sent first, the same way as before. */
interface Out { to: string; title: string; token: string }
/** What may be announced now: the page, unless it is off or hides its documents (`why`), and the names of the documents a reader can open. */
interface Announce { page: NonNullable<Settings["publicPage"]> | null; why: string; open: ReadonlySet<string> }
async function announceNow(t: WsTx): Promise<Announce> {
  const x = (await t.get<Settings>("trust-settings", "settings"))?.data; const none = { page: null, open: new Set<string>() };
  if (!x?.publicPage?.on) return { ...none, why: "the public page was turned off" };
  if (!sectionsOf(x.sections).documents) return { ...none, why: `the ${sectionLabel("documents")} section was hidden` };
  return { page: x.publicPage, why: "", open: new Set((await t.list<Resource>("trust-resource")).map((r) => r.data).filter((r) => r.access === "Public" && r.file).map((r) => r.name)) };
}
export interface Fanout { id: string; titles: string[]; at: number; by: string; subscribers: number; cursor: ScanCursor | null; sent: number; failed: number; passes: number; done: boolean; stopped?: boolean }
const OUTBOX_MS = 7 * 86_400_000;
/** Subscribers one batch reads (each gets one email per title, five at a time). */
export const FANOUT_BATCH = 25;
/** The companies with a run left (the platform's key-value store), for the scheduled job. */
const FANOUT_DUE = { ns: "trust-fanout-due", key: "all", ttl: 30 * 86_400_000 };
/** A subscriber who can be emailed: an address and its unsubscribe token (members' subscriptions have neither). */
const MAILABLE = { token: { gt: "" } } as const;
async function markDue(d: Deps, tenantId: string, due: boolean) {
  const all = (await d.store.kvGet<string[]>(FANOUT_DUE.ns, FANOUT_DUE.key)) ?? [];
  if (due === all.includes(tenantId)) return;
  await d.store.kvSet(FANOUT_DUE.ns, FANOUT_DUE.key, due ? [...all, tenantId] : all.filter((x) => x !== tenantId), FANOUT_DUE.ttl);
}
/** Hiding the documents, or turning the page off, ends the emails still waiting at once; a batch being sent ends after itself (drainOutbox). */
const HIDES = (x: { action: string; target: string }) => x.action === "trust.public_page.disabled" || (x.action === "trust.section.changed" && x.target.startsWith(`${sectionLabel("documents")} → hidden`));
onCommitted(async (d, a) => {
  if ((a.committed ?? []).some(HIDES)) return endWaiting(d, a);
  const titles = (a.committed ?? []).filter((x) => x.action === "trust.visibility.changed" && x.target.includes(" → Public")).map((x) => x.target.split(" → Public")[0]);
  if (!titles.length) return;
  const queue = () => d.ws.tx({ ...a, committed: undefined }, d.now(), async (t) => {
    if (!(await announceNow(t)).page) return null;
    const subscribers = await t.count("trust-sub", MAILABLE); if (!subscribers) return null;
    // a run still waiting leaves these documents to this one, so that nobody is told twice
    for (const w of await t.find<Fanout>("trust-fanout", { done: false })) {
      const rest = w.data.titles.filter((x) => !titles.includes(x)); if (rest.length === w.data.titles.length) continue;
      if (rest.length) await t.update("trust-fanout", w.id, { ...w.data, titles: rest }, w.version); else await stopRun(t, w, "a newer announcement takes its place");
    }
    const id = `TF-${await t.next("trust-fanout", 0)}`;
    await t.insert("trust-fanout", id, { id, titles, at: t.now, by: a.name, subscribers, cursor: null, sent: 0, failed: 0, passes: 0, done: false } satisfies Fanout);
    await t.audit("trust.updates.queued", `${id}: ${titles.join(", ").slice(0, 300)}; ${subscribers} subscriber(s), ${subscribers * titles.length} email(s)`, "Policy", true, { record: { kind: "trust-fanout", id } });
    return id;
  });
  let run: string | null = null;
  for (let i = 1; ; i++) try { run = await queue(); break; } catch (e) { if (!(e instanceof WsConflict) || i >= 5) throw e; } // a batch of the waiting run was being saved
  if (!run) return;
  await markDue(d, a.tenantId, true);
  await drainOutbox(d, a.tenantId, 15_000);
});
async function endWaiting(d: Deps, a: Actor) {
  await d.store.kvDel("trust-outbox", a.tenantId);
  await d.ws.tx({ ...actorFor(a.tenantId, "system"), name: "System" }, d.now(), async (t) => {
    const { why } = await announceNow(t); if (!why) return;
    for (const x of await t.find<Fanout>("trust-fanout", { done: false })) await stopRun(t, x, why);
  });
}
async function stopRun(t: WsTx, rec: Rec<Fanout>, why: string) {
  const x = { ...rec.data, done: true, stopped: true }; await t.update("trust-fanout", rec.id, x, rec.version);
  await t.audit("trust.updates.stopped", `${x.id}: ${why}; ${x.sent} email(s) sent before, the rest not sent`, "Policy", true, { record: { kind: "trust-fanout", id: x.id } });
}
/** The key-value outbox written before paging phase 1b (kept 7 days), sent as before. */
async function drainLegacy(d: Deps, tenantId: string, now: () => Promise<Announce>, left: () => number) {
  let box = (await d.store.kvGet<Out[]>("trust-outbox", tenantId)) ?? []; if (!box.length) return;
  while (box.length && left() > 0) {
    const { page, open } = await now(); if (!page) return d.store.kvDel("trust-outbox", tenantId); // nothing more is announced
    const batch = box.slice(0, 5).filter((m) => open.has(m.title)); box = box.slice(5);
    await Promise.all(batch.map((m) => sendMail(d, m.to, { t: "trust-update", company: page.name, title: m.title, link: `${d.site.origin}/trust/${page.ref}`, unsubscribe: `${d.site.origin}/trust/${page.ref}#unsubscribe=${m.token}` }, { tenantId, actor: "System", ip: "system" })));
    if (box.length) await d.store.kvSet("trust-outbox", tenantId, box, OUTBOX_MS); else await d.store.kvDel("trust-outbox", tenantId);
  }
}
/** Sends what waits for a company's subscribers, within `budgetMs`: the oldest run first, a batch at a time, saving where it stopped. */
export async function drainOutbox(d: Deps, tenantId: string, budgetMs: number) {
  if (await d.store.kvGet("trust-outbox-lock", tenantId)) return;
  await d.store.kvSet("trust-outbox-lock", tenantId, 1, budgetMs + 30_000);
  const start = Date.now(); const left = () => budgetMs - (Date.now() - start); const sys = actorFor(tenantId, "system");
  const tx = <T,>(work: (t: WsTx) => Promise<T>) => d.ws.tx({ ...sys, name: "System" }, d.now(), work);
  try {
    const now = () => tx(announceNow);
    await drainLegacy(d, tenantId, now, left);
    while (left() > 0) {
      const run = await tx(async (t) => { let r: Rec<Fanout> | null = null; await t.scan<Fanout>("trust-fanout", { done: false }, (b) => { r = b[0] ?? null; return false; }, { batch: 1 }); return r as Rec<Fanout> | null; });
      if (!run) { await markDue(d, tenantId, false); return; }
      const { page, why, open } = await now(); const titles = run.data.titles.filter((x) => open.has(x));
      const stop = why || (titles.length ? "" : "no reader can open the documents any more");
      const subs = page && !stop ? await tx(async (t) => { let b: Rec<Sub>[] = []; await t.scan<Sub>("trust-sub", MAILABLE, (x) => { b = x; return false; }, { batch: FANOUT_BATCH, after: run.data.cursor }); return b; }) : [];
      let sent = 0, failed = 0;
      const mails = subs.filter((x) => x.data.email && x.data.token).flatMap((x) => titles.map((title) => ({ to: x.data.email, title, token: x.data.token })));
      for (let i = 0; i < mails.length && page; i += 5) {
        const out = await Promise.all(mails.slice(i, i + 5).map((m) => sendMail(d, m.to, { t: "trust-update", company: page.name, title: m.title, link: `${d.site.origin}/trust/${page.ref}`, unsubscribe: `${d.site.origin}/trust/${page.ref}#unsubscribe=${m.token}` }, { tenantId, actor: "System", ip: "system" }).catch(() => ({ sent: false }))));
        for (const o of out) if (o.sent) sent++; else failed++;
      }
      const closed = await tx(async (t) => { // the run's progress, in its own unit of work after the emails left
        const cur = await t.get<Fanout>("trust-fanout", run.id); if (!cur || cur.data.done) return true;
        const x = cur.data; x.sent += sent; x.failed += failed; x.passes += 1; if (subs.length) x.cursor = cursorOf(subs[subs.length - 1]);
        if (stop) { await stopRun(t, cur, stop); return true; }
        if (subs.length < FANOUT_BATCH) {
          x.done = true;
          await t.update("trust-fanout", run.id, x, cur.version);
          await t.audit("trust.updates.sent", `${x.id}: ${x.sent} email(s) sent, ${x.failed} not sent, to ${x.subscribers} subscriber(s) at the start, in ${x.passes} batch(es)`, "Policy", true, { record: { kind: "trust-fanout", id: x.id } });
          return true;
        }
        await t.update("trust-fanout", run.id, x, cur.version); return false;
      });
      if (!closed && left() <= 0) await markDue(d, tenantId, true); // more is left: the scheduled job continues it
    }
  } catch (e) { if (!(e instanceof WsConflict)) logFailure("trust/updates", e); } // left for the next request or job
  finally { await d.store.kvDel("trust-outbox-lock", tenantId); }
}
/** The scheduled job's part (cron/purge and cron/reminders): every company with a run left, within `budgetMs` in all. */
export async function runTrustUpdates(d: Deps, budgetMs: number) {
  const start = Date.now(); const due = (await d.store.kvGet<string[]>(FANOUT_DUE.ns, FANOUT_DUE.key)) ?? [];
  let companies = 0;
  for (const tenantId of due) {
    const left = budgetMs - (Date.now() - start); if (left <= 0) break;
    companies++; await drainOutbox(d, tenantId, left);
  }
  return { companies, left: ((await d.store.kvGet<string[]>(FANOUT_DUE.ns, FANOUT_DUE.key)) ?? []).length };
}

export function trustPublicRoutes(): Record<string, (d: Deps, r: Req) => Promise<Res>> {
  return {
    "GET trust-public/:ref": view, "POST trust-public/:ref/code": code, "POST trust-public/:ref/verify": verify, "POST trust-public/:ref/requests": request,
    "POST trust-public/:ref/nda": nda, "GET trust-public/:ref/files/:id/:as": docFile, "POST trust-public/:ref/subscribe": subscribe,
    "POST trust-public/:ref/unsubscribe": unsubscribe, "POST trust-public/:ref/questions": ask, "POST trust-public/:ref/sign-out": (d, r) => endVisitor(d, r),
  };
}
