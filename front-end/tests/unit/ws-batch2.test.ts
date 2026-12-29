import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Mailer, MailMessage } from "@/server/mail";
import { VCOOKIE } from "@/server/visitor";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { onePagePdf } from "./pdfFixture";
import { giveFile } from "./evidenceFixtures";

/* Security batch 2 of docs/rbac-gap-report.md (GAP-030 approved and closed risks; GAP-037 offboarding hand-over and the direct risk owner
   change; GAP-021 snapshots shared by choice; GAP-025 frozen populations are a lock; GAP-061 Trust Center grants per person) through
   `handle`, as /api runs them, against the in-memory stand-ins. Each test shows the gap closed and the legitimate path still working.
   Synthetic people, companies and addresses only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>(); const sent: MailMessage[] = [];
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); sent.length = 0; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock, mail: MAIL };
});
const PW = "Lantern-orbit-Quince-71";
type Cookies = Record<string, string>;
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookies: Cookies | string = {}, raw?: Uint8Array): Promise<Res> {
  const c = typeof cookies === "string" ? { [COOKIE]: cookies } : cookies;
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: c, raw, headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error?: string }).error ?? "";
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const ana = await member("ana@acme.example", "analyst", "Ana Silva");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  return { jordan, casey, owen, ana, priya };
}
type Risk = { id: string; review: string; status: string; owner: string; ownerId: string; approvedBy?: string; history: { a: string }[]; actions: { owner: string; ownerId?: string }[] };
const risks = async (cookie: string) => body<{ risks: Risk[]; snapshots: { id: string; shared: boolean; sharedWith: string[] }[]; liveAudits: { id: string }[] }>(await call("GET", "ws/data/risk", {}, cookie));
const riskOf = async (cookie: string, id: string) => (await risks(cookie)).risks.find((r) => r.id === id)!;
/** A risk owned by `ownerId`, mapped to a control, submitted by the analyst and approved by Jordan. */
async function approvedRisk(t: Awaited<ReturnType<typeof team>>, ownerId: string, title = "Vendor outage") {
  const ctl = body<{ id: string }>(await call("POST", "ws/controls", { title: "Supplier exit plan tested", domain: "Governance", ownerId: t.owen.id }, t.jordan.cookie)).id;
  const id = body<{ id: string }>(await call("POST", "ws/risks", { title, ownerId, l: 4, i: 4, rl: 2, ri: 2 }, t.ana.cookie)).id;
  expect((await call("POST", `ws/risks/${id}/controls`, { controlId: ctl }, t.ana.cookie)).status).toBe(200);
  expect((await call("POST", `ws/risks/${id}/submit`, {}, t.ana.cookie)).status).toBe(200);
  expect((await call("POST", `ws/risks/${id}/approve`, {}, t.jordan.cookie)).status).toBe(200);
  return { id, ctl };
}

/** BP-038: what a visitor states about themselves with a request (synthetic). */
const WHO = { name: "Bea Buyer", company: "Customer Test Ltd", relationship: "customer" };
describe("an approved risk goes back to Draft on a material change; a closed risk is final (GAP-030)", () => {
  it("scores, mapped controls, actions added or cancelled reset the review and clear the approver; ticking an action done does not", async () => {
    const t = await team();
    const { id, ctl } = await approvedRisk(t, t.owen.id);
    expect(await riskOf(t.jordan.cookie, id)).toMatchObject({ review: "Approved", approvedBy: "Jordan Avery" });
    const s = await call("POST", `ws/risks/${id}/scores`, { scores: { rl: 3 } }, t.ana.cookie);
    expect(body<{ reviewReset: boolean }>(s).reviewReset).toBe(true);
    const r1 = await riskOf(t.jordan.cookie, id);
    expect(r1.review).toBe("Draft"); expect(r1.approvedBy).toBeUndefined();
    expect(r1.history.at(-1)!.a).toBe("Review returned to Draft: scores changed after approval by Jordan Avery");
    expect(log("risk.review.reset").map((x) => x.target)).toEqual([`${id}: scores changed after approval by Jordan Avery; review back to Draft`]);
    // approved again, then each material change resets it again
    const reapprove = async () => { await call("POST", `ws/risks/${id}/submit`, {}, t.ana.cookie); expect((await call("POST", `ws/risks/${id}/approve`, {}, t.jordan.cookie)).status).toBe(200); };
    await reapprove(); expect(body<{ reviewReset: boolean }>(await call("POST", `ws/risks/${id}/controls/${ctl}/delete`, {}, t.ana.cookie)).reviewReset).toBe(true);
    await call("POST", `ws/risks/${id}/controls`, { controlId: ctl }, t.ana.cookie);
    await reapprove(); expect(body<{ reviewReset: boolean }>(await call("POST", `ws/risks/${id}/actions`, { text: "Second supplier contract", ownerId: t.owen.id }, t.ana.cookie)).reviewReset).toBe(true);
    await reapprove(); expect((await call("POST", `ws/risks/${id}/actions/0/toggle`, {}, t.ana.cookie)).status).toBe(200);
    expect((await riskOf(t.jordan.cookie, id)).review).toBe("Approved"); // progress on the approved plan
    expect(body<{ reviewReset: boolean }>(await call("POST", `ws/risks/${id}/actions/0/toggle`, {}, t.ana.cookie)).reviewReset).toBeUndefined();
    expect(body<{ reviewReset: boolean }>(await call("POST", `ws/risks/${id}/actions/0/cancel`, { reason: "Supplier signed elsewhere" }, t.ana.cookie)).reviewReset).toBe(true);
    expect(log("risk.review.reset")).toHaveLength(4);
  });
  it("every change to a closed risk is refused; an import leaves it unchanged; a draft risk is edited as before", async () => {
    const t = await team();
    const id = body<{ id: string }>(await call("POST", "ws/risks", { title: "Office flood", ownerId: t.owen.id }, t.ana.cookie)).id;
    expect((await call("POST", `ws/risks/${id}/scores`, { scores: { l: 2 } }, t.ana.cookie)).status).toBe(200); // a draft: edited as before
    expect((await call("POST", `ws/risks/${id}/close`, { reason: "Office moved" }, t.jordan.cookie)).status).toBe(200);
    const ctl = body<{ id: string }>(await call("POST", "ws/controls", { title: "Water sensors", domain: "Governance", ownerId: t.owen.id }, t.jordan.cookie)).id;
    for (const [path, b] of [["scores", { scores: { l: 5 } }], ["score", { field: "l", value: 5 }], ["controls", { controlId: ctl }], ["actions", { text: "Pump" }], ["submit", {}], ["reopen", {}], ["owner", { ownerId: t.casey.id, reason: "New office manager" }]] as const) {
      const r = await call("POST", `ws/risks/${id}/${path}`, b, t.jordan.cookie);
      expect([path, r.status, err(r)]).toEqual([path, 403, "This risk is closed, so it can no longer be changed."]);
    }
    expect(err(await call("POST", `ws/risks/${id}/close`, {}, t.jordan.cookie))).toBe("This risk is already closed.");
    const staged = body<{ approvalId: string }>(await call("POST", "ws/risks/import", { fileName: "register.csv", scale: "1-5", rows: [{ id, title: "Office flood (imported)", cat: "Operational", l: 5, i: 5, rl: 5, ri: 5 }] }, t.ana.cookie));
    const res = await call("POST", `ws/risk-imports/${staged.approvalId}/approve`, { reason: "Checked against the register" }, t.jordan.cookie);
    expect(body<{ nUpd: number; nClosed: number }>(res)).toMatchObject({ nUpd: 0, nClosed: 1 });
    expect(await riskOf(t.jordan.cookie, id)).toMatchObject({ status: "Closed", owner: "Owen Hart" });
    expect(log("risk.register.imported").at(-1)!.target).toBe("0 new, 0 updated (register.csv); 1 closed risk left unchanged; score scale: 1 to 5, 0 scores converted");
  });
});

describe("offboarding hands over risk work; a risk's owner is changed directly (GAP-037)", () => {
  it("moves the leaver's risks, open actions, open issues and AI systems to the successor in the same unit of work, audited", async () => {
    const t = await team();
    const { id } = await approvedRisk(t, t.ana.id);
    await call("POST", `ws/risks/${id}/actions`, { text: "Exit plan rehearsal", ownerId: t.ana.id }, t.jordan.cookie);
    await call("POST", `ws/risks/${id}/submit`, {}, t.ana.cookie); await call("POST", `ws/risks/${id}/approve`, {}, t.casey.cookie); // approved again
    const old = body<{ id: string }>(await call("POST", "ws/risks", { title: "Retired system", ownerId: t.ana.id }, t.ana.cookie)).id;
    await call("POST", `ws/risks/${old}/close`, { reason: "System retired" }, t.jordan.cookie);
    const iss = body<{ id: string }>(await call("POST", "ws/issues", { title: "Exit plan out of date", sev: "Medium", ownerId: t.ana.id }, t.jordan.cookie)).id;
    const ai = body<{ id: string }>(await call("POST", "ws/ai/systems", { name: "Ticket triage model", ownerId: t.ana.id }, t.jordan.cookie)).id;
    expect((await call("POST", `ws/people/${t.ana.id}/offboard`, { transferToId: t.owen.id }, t.casey.cookie)).status).toBe(200);
    const r = await riskOf(t.jordan.cookie, id);
    expect(r).toMatchObject({ owner: "Owen Hart", ownerId: t.owen.id, review: "Draft" }); // the owner was approved with it: back to Draft
    expect(r.actions[0]).toMatchObject({ owner: "Owen Hart", ownerId: t.owen.id });
    expect(await riskOf(t.jordan.cookie, old)).toMatchObject({ owner: "Ana Silva", status: "Closed" }); // a closed risk is final
    expect(body<{ issues: { id: string; owner: string; ownerId: string }[] }>(await call("GET", "ws/data/issues", {}, t.jordan.cookie)).issues.find((x) => x.id === iss)).toMatchObject({ owner: "Owen Hart", ownerId: t.owen.id });
    expect(body<{ systems: { id: string; owner: string; formerOwnerIds?: string[] }[] }>(await call("GET", "ws/data/ai", {}, t.jordan.cookie)).systems.find((x) => x.id === ai)).toMatchObject({ owner: "Owen Hart" });
    expect(log("person.offboarded")[0].target).toMatch(/^Ana Silva, items → Owen Hart; .*; 1 risk\(s\), 1 risk treatment action\(s\), 1 issue\(s\) and 1 AI system\(s\) transferred \(1 approved risk\(s\) back to Draft for the new owner\)$/);
    expect(log("risk.review.reset").at(-1)!.target).toBe(`${id}: owner changed after approval by Casey Morgan; review back to Draft`);
  });
  it("POST ws/risks/:id/owner: admins and owners, with a reason, an active member, never oneself; audited; an approved risk goes back to Draft", async () => {
    const t = await team();
    const { id } = await approvedRisk(t, t.owen.id);
    const to = (who: string, cookie: string, reason = "Moved to the vendor management team") => call("POST", `ws/risks/${id}/owner`, { ownerId: who, reason }, cookie);
    expect((await to(t.casey.id, t.ana.cookie)).status).toBe(403); // an analyst edits risks but does not reassign them
    expect(err(await to(t.casey.id, t.jordan.cookie, "short"))).toBe("Give a reason of at least 10 characters.");
    expect(err(await to(t.jordan.id, t.jordan.cookie))).toMatch(/^Segregation of duties: you cannot make yourself the owner of a risk/);
    expect(err(await to(t.owen.id, t.jordan.cookie))).toBe("That person already owns this risk.");
    expect((await call("POST", `ws/people/${t.priya.id}/offboard`, { transferToId: t.owen.id }, t.jordan.cookie)).status).toBe(200);
    expect(err(await to(t.priya.id, t.jordan.cookie))).toBe("Choose an active member of your company."); // a removed person
    const ok = await to(t.casey.id, t.jordan.cookie);
    expect(body(ok)).toEqual({ ok: true, owner: "Casey Morgan", reviewReset: true });
    expect(await riskOf(t.jordan.cookie, id)).toMatchObject({ owner: "Casey Morgan", ownerId: t.casey.id, review: "Draft" });
    expect(log("risk.owner.changed").map((x) => `${x.actor}: ${x.target}`)).toEqual([`Jordan Avery: ${id}: Owen Hart → Casey Morgan by Jordan Avery: Moved to the vendor management team`]);
    // the person who reassigned it becomes its last editor (segregation of duties: they do not then approve, accept or close it)
    expect((await riskOf(t.jordan.cookie, id)) as unknown as { lastEditedBy: string }).toMatchObject({ lastEditedBy: "Jordan Avery" });
  });
});

describe("a risk register snapshot is shared only with the engagements management chooses (GAP-021)", () => {
  it("nothing is shared by an access window; management shares and unshares it explicitly; the Risk screen knows who has live access", async () => {
    const t = await team();
    const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
    const a1 = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, t.jordan.cookie)).id;
    const a2 = body<{ id: string }>(await call("POST", "ws/audits", { name: "SOC 2 Type II", fw: "SOC 2" }, t.jordan.cookie)).id;
    for (const a of [a1, a2]) expect((await call("POST", `ws/audits/${a}/auditor-access`, { auditorId: mo.id, until: day(5) }, t.jordan.cookie)).status).toBe(200);
    await call("POST", "ws/risks", { title: "Ransomware", ownerId: t.owen.id }, t.ana.cookie);
    expect((await risks(t.jordan.cookie)).liveAudits.map((x) => x.id).sort()).toEqual([a1, a2].sort());
    expect((await call("POST", "ws/risks/snapshots", { scope: "all" }, t.jordan.cookie)).status).toBe(200);
    const sid = (await risks(t.jordan.cookie)).snapshots[0].id;
    expect((await risks(t.jordan.cookie)).snapshots[0]).toMatchObject({ shared: false, sharedWith: [] });
    type Aud = { audits: { id: string; snapshots: { id: string }[] }[] };
    const seen = async () => body<Aud>(await call("GET", "ws/data/audits", {}, mo.cookie)).audits.map((a) => `${a.id}:${a.snapshots.map((s) => s.id).join(",")}`).sort();
    expect(await seen()).toEqual([`${a1}:`, `${a2}:`].sort());
    expect((await call("GET", `ws/audits/${a1}/snapshots/${sid}`, {}, mo.cookie)).status).toBe(404);
    expect((await call("POST", `ws/audits/${a1}/snapshots`, { snapshotId: sid }, mo.cookie)).status).toBe(403); // the auditor cannot share
    expect((await call("POST", `ws/audits/${a1}/snapshots`, { snapshotId: "RS-999" }, t.jordan.cookie)).status).toBe(400);
    expect((await call("POST", `ws/audits/${a1}/snapshots`, { snapshotId: sid }, t.jordan.cookie)).status).toBe(200);
    expect(await seen()).toEqual([`${a1}:${sid}`, `${a2}:`].sort()); // only the engagement it was shared with
    expect((await call("GET", `ws/audits/${a1}/snapshots/${sid}`, {}, mo.cookie)).status).toBe(200);
    expect((await call("GET", `ws/audits/${a2}/snapshots/${sid}`, {}, mo.cookie)).status).toBe(404);
    expect((await risks(t.jordan.cookie)).snapshots[0]).toMatchObject({ shared: true, sharedWith: [`${a1} ISO 27001 surveillance`] });
    expect((await call("POST", `ws/audits/${a1}/snapshots`, { snapshotId: sid, on: false }, t.jordan.cookie)).status).toBe(200);
    expect((await call("GET", `ws/audits/${a1}/snapshots/${sid}`, {}, mo.cookie)).status).toBe(404);
    expect(log("audit.snapshot.shared").map((x) => x.target)).toEqual([`${a1} ISO 27001 surveillance: risk register snapshot ${sid} by Jordan Avery`]);
    expect(log("audit.snapshot.unshared")).toHaveLength(1);
  });
});

describe("frozen populations are a lock until the engagement is complete (GAP-025)", () => {
  it("refuses changes to the controls, evidence and policies the engagement shares, naming it, and records each refusal; completing releases it", async () => {
    const t = await team();
    const ctl = body<{ id: string }>(await call("POST", "ws/controls", { title: "Access reviews quarterly", domain: "Governance", ownerId: t.owen.id }, t.jordan.cookie)).id;
    const other = body<{ id: string }>(await call("POST", "ws/controls", { title: "Backups tested", domain: "Governance", ownerId: t.owen.id }, t.jordan.cookie)).id;
    const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Q3 access review", type: "PDF", note: "" }, t.jordan.cookie)).id;
    const pol = body<{ id: string }>(await call("POST", "ws/policies", { name: "Access Control Policy", body: "Access is reviewed quarterly.", cycle: 12 }, t.jordan.cookie)).id;
    giveFile(d.ws, ev); expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted" }, t.casey.cookie)).status).toBe(200); // BP-013: only accepted evidence is shared
    const a = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, t.jordan.cookie)).id;
    for (const [kind, id] of [["controls", ctl], ["evidence", ev], ["policies", pol]]) expect((await call("POST", `ws/audits/${a}/shared`, { kind, id }, t.jordan.cookie)).status).toBe(200);
    // before freezing, changes go through
    expect((await call("POST", `ws/controls/${ctl}/status`, { status: "Fail", reason: "Q2 review was missed" }, t.owen.cookie)).status).toBe(200);
    expect((await call("POST", `ws/audits/${a}/populations/freeze`, {}, t.jordan.cookie)).status).toBe(200);
    expect(log("audit.populations.frozen")[0].target).toBe(`${a} ISO 27001 surveillance; locked until complete: 1 control(s), 1 evidence item(s), 1 policy`);
    const locked = (kind: string, id: string) => `${kind} ${id} is locked: populations are frozen for the engagement ${a} ISO 27001 surveillance, which shares it with the auditor. It can change again once that engagement is complete.`;
    const tries: [string, string, Record<string, unknown>, string, string][] = [
      ["POST", `ws/controls/${ctl}/status`, { status: "Needs evidence", reason: "Q3 review is under way" }, t.owen.cookie, locked("Control", ctl)],
      ["POST", `ws/controls/${ctl}/attestation`, { note: "Reviewed in Q3" }, t.owen.cookie, locked("Control", ctl)],
      ["POST", `ws/controls/${ctl}/owner`, { ownerId: t.casey.id }, t.jordan.cookie, locked("Control", ctl)],
      ["PATCH", `ws/evidence/${ev}`, { name: "Q3 access review (edited)", type: "PDF", note: "" }, t.jordan.cookie, locked("Evidence", ev)],
      ["POST", `ws/evidence/${ev}/versions`, { note: "Re-exported" }, t.jordan.cookie, locked("Evidence", ev)],
      ["POST", `ws/evidence/${ev}/review`, { decision: "Accepted" }, t.casey.cookie, locked("Evidence", ev)],
      ["POST", `ws/evidence/${ev}/delete-requests`, { reason: "Exported the wrong quarter by mistake", category: "error" }, t.jordan.cookie, locked("Evidence", ev)],
      ["PATCH", `ws/policies/${pol}`, { name: "Access Control Policy", body: "Access is reviewed monthly.", note: "Tighter cycle" }, t.jordan.cookie, locked("Policy", pol)],
    ];
    for (const [m, path, b, cookie, msg] of tries) { const r = await call(m, path, b, cookie); expect([path, r.status, err(r)]).toEqual([path, 409, msg]); }
    expect(log("audit.populations.change_refused")).toHaveLength(tries.length);
    expect(log("audit.populations.change_refused")[0]).toMatchObject({ actor: "Owen Hart", target: `control ${ctl}: control status by Owen Hart refused; populations frozen for ${a} ISO 27001 surveillance` });
    // what changes nothing, and records not shared with the engagement, still work
    // WS4: asking for evidence creates an evidence request; it changes nothing on the frozen control
    expect((await call("POST", `ws/controls/${ctl}/evidence-request`, { assigneeId: t.owen.id, due: new Date(clock + 7 * 86_400_000).toISOString().slice(0, 10), instructions: "Upload the Q3 access review record." }, t.jordan.cookie)).status).toBeLessThan(300);
    expect((await call("POST", `ws/controls/${other}/status`, { status: "Fail", reason: "Restore test overdue" }, t.owen.cookie)).status).toBe(200);
    // completing the engagement releases the lock (there is no unfreeze)
    for (let i = 0; i < 3; i++) expect((await call("POST", `ws/audits/${a}/advance`, {}, t.jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/controls/${ctl}/status`, { status: "Needs evidence", reason: "Q3 review is under way" }, t.owen.cookie)).status).toBe(200);
    expect((await call("PATCH", `ws/evidence/${ev}`, { name: "Q3 access review (edited)", type: "PDF", note: "" }, t.jordan.cookie)).status).toBe(200);
  });
});

describe("freezing closes what the engagement shares (BP-002)", () => {
  async function frozen() {
    const t = await team();
    const mk = async (path: string, b: Record<string, unknown>) => body<{ id: string }>(await call("POST", path, b, t.jordan.cookie)).id;
    const shared = { controls: await mk("ws/controls", { title: "Access reviews quarterly", domain: "Governance", ownerId: t.owen.id }), evidence: await mk("ws/evidence", { name: "Q3 access review", type: "PDF", note: "" }), policies: await mk("ws/policies", { name: "Access Control Policy", body: "Access is reviewed quarterly.", cycle: 12 }) };
    const other = { controls: await mk("ws/controls", { title: "Backups tested", domain: "Governance", ownerId: t.owen.id }), evidence: await mk("ws/evidence", { name: "Q4 access review", type: "PDF", note: "" }), policies: await mk("ws/policies", { name: "Backup Policy", body: "Backups are tested.", cycle: 12 }) };
    for (let i = 0; i < 2; i++) { await call("POST", "ws/risks", { title: `Ransomware ${i}`, ownerId: t.owen.id }, t.ana.cookie); expect((await call("POST", "ws/risks/snapshots", { scope: "all" }, t.jordan.cookie)).status).toBe(200); }
    const a = await mk("ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" });
    const share = (kind: string, id: string, on = true) => call("POST", `ws/audits/${a}/shared`, { kind, id, on }, t.jordan.cookie);
    const snap = (snapshotId: string, on = true) => call("POST", `ws/audits/${a}/snapshots`, { snapshotId, on }, t.jordan.cookie);
    giveFile(d.ws, shared.evidence); expect((await call("POST", `ws/evidence/${shared.evidence}/review`, { decision: "Accepted" }, t.casey.cookie)).status).toBe(200); // BP-013
    for (const [k, id] of Object.entries(shared)) expect((await share(k, id)).status).toBe(200);
    const [s2, s1] = (await risks(t.jordan.cookie)).snapshots.map((x) => x.id); expect((await snap(s1)).status).toBe(200);
    expect((await call("POST", `ws/audits/${a}/populations/freeze`, {}, t.jordan.cookie)).status).toBe(200);
    const rec = () => [...ws.rows.values()].find((r) => r.kind === "audit" && r.id === a)!.data as Record<string, unknown>;
    return { t, a, shared, other, s1, s2, share, snap, rec };
  }
  const LABEL = { controls: "Control", evidence: "Evidence", policies: "Policy" } as Record<string, string>;
  it("stores the list, refuses withdrawing and adding every kind and snapshots, records each refusal, and changes nothing", async () => {
    const { a, shared, other, s1, s2, share, snap, rec, t } = await frozen();
    const list = { controls: [shared.controls], evidence: [shared.evidence], policies: [shared.policies] };
    expect(rec().frozenItems).toEqual({ ...list, snapshots: [s1] });
    expect(log("audit.populations.frozen")[0].target).toMatch(/1 policy, 1 risk register snapshot\(s\)$/);
    const tail = `the engagement ${a} ISO 27001 surveillance: its populations are frozen, so what it shares stays as it is until it is complete.`;
    for (const k of ["controls", "evidence", "policies"] as const) {
      const off = await share(k, shared[k], false); expect([off.status, err(off)]).toEqual([409, `${LABEL[k]} ${shared[k]} cannot be withdrawn from ${tail}`]);
      const on = await share(k, other[k]); expect([on.status, err(on)]).toEqual([409, `${LABEL[k]} ${other[k]} cannot be shared with ${tail}${k === "evidence" ? " Only evidence an auditor asked for through an evidence request can still be added." : ""}`]);
    }
    const off = await snap(s1, false); expect([off.status, err(off)]).toEqual([409, `Risk register snapshot ${s1} cannot be withdrawn from ${tail}`]);
    const on = await snap(s2); expect([on.status, err(on)]).toEqual([409, `Risk register snapshot ${s2} cannot be shared with ${tail}`]);
    expect(rec()).toMatchObject({ shared: list, sharedSnapshots: [s1] });
    expect(log("audit.shared.removed")).toHaveLength(0); expect(log("audit.populations.change_refused")).toHaveLength(8);
    expect(log("audit.populations.change_refused")[0].target).toBe(`control ${shared.controls}: withdrawal from sharing by Jordan Avery refused; populations frozen for ${a} ISO 27001 surveillance`);
    // sharing again what is shared already changes nothing and is no refusal
    expect((await share("controls", shared.controls)).status).toBe(200);
    // the bypass itself: the control is still locked after the attempt
    expect((await call("POST", `ws/controls/${shared.controls}/status`, { status: "Fail", reason: "Q2 review was missed" }, t.owen.cookie)).status).toBe(409);
  });
  it("locks by the stored list or the current one: an engagement frozen before the list was stored keeps its lock and refuses withdrawal", async () => {
    const { shared, share, rec, t } = await frozen();
    const status = () => call("POST", `ws/controls/${shared.controls}/status`, { status: "Fail", reason: "Q2 review was missed" }, t.owen.cookie);
    const r = rec(); const kept = r.frozenItems; delete r.frozenItems; // an older record
    expect((await status()).status).toBe(409); expect((await share("controls", shared.controls, false)).status).toBe(409);
    r.frozenItems = kept; r.shared = {}; // gone from the current list: the stored one still holds it
    expect((await status()).status).toBe(409);
  });
});

describe("Trust Center documents are granted per person, not per customer account (GAP-061)", () => {
  const PDF = onePagePdf();
  type Page = { documents?: { id: string; name: string }[]; ndaCount?: number; visitor: { account: { access: string[] } | null } | null };
  async function setup() {
    const t = await team();
    const data = async () => body<{ resources: { id: string; name: string }[]; requests: { id: string; who: string }[]; approvals: { id: string; kind: string; status: string }[]; accounts: { people: { email: string; access: string[] }[]; access: string[] }[] }>(await call("GET", "ws/data/trust", {}, t.jordan.cookie));
    for (const name of ["SOC 2 report", "Pen test summary"]) await call("POST", "ws/trust/resources", { name, access: "On request, NDA" }, t.jordan.cookie);
    const [soc, pen] = (await data()).resources;
    for (const x of [soc, pen]) expect((await call("POST", `ws/trust/resources/${x.id}/file`, { name: `${x.id}.pdf` }, t.jordan.cookie, PDF)).status).toBe(200);
    await call("POST", "ws/trust/public-page", { enabled: true }, t.jordan.cookie);
    const ap = (await data()).approvals.find((x) => x.kind === "trust.public-page" && x.status === "Pending")!;
    expect((await call("POST", `ws/four-eyes/${ap.id}/approve`, { reason: "Checked and agreed with the team" }, t.casey.cookie)).status).toBe(200);
    const visit = async (email: string) => {
      await call("POST", "trust-public/acme-eu/code", { email });
      const v = await call("POST", "trust-public/acme-eu/verify", { email, code: /is (\d{6})/.exec(sent[sent.length - 1].text)![1] });
      return { [VCOOKIE]: v.cookies![0].match(new RegExp(`${VCOOKIE}=([^;]*)`))![1] } as Cookies;
    };
    const grant = async (c: Cookies, ids: string[]) => {
      expect((await call("POST", "trust-public/acme-eu/requests", { reason: "Vendor due diligence", ...WHO }, c)).status).toBe(200);
      const rq = (await data()).requests[0]; expect((await call("POST", `ws/trust/requests/${rq.id}/approve`, { resourceIds: ids }, t.casey.cookie)).status).toBe(200);
    };
    const page = async (c: Cookies) => body<Page>(await call("GET", "trust-public/acme-eu", {}, c));
    return { ...t, data, visit, grant, page, soc, pen };
  }
  it("approving grants the chosen documents to the requester only; a colleague on the same account neither opens nor sees them named", async () => {
    const { data, visit, grant, page, soc, pen } = await setup();
    const ana = await visit("ana@customer.example"); const ben = await visit("ben@customer.example");
    await grant(ana, [soc.id]); await grant(ben, [pen.id]);
    expect((await data()).accounts).toHaveLength(1); // one account for the company, as before
    for (const c of [ana, ben]) expect((await call("POST", "trust-public/acme-eu/nda", { version: 0 }, c)).status).toBe(200);
    const open = async (c: Cookies, id: string) => (await call("GET", `trust-public/acme-eu/files/${id}/download`, {}, c)).status;
    expect([await open(ana, soc.id), await open(ana, pen.id), await open(ben, pen.id), await open(ben, soc.id)]).toEqual([200, 404, 200, 404]);
    const pa = await page(ana); expect(pa.documents!.map((x) => x.name)).toEqual(["SOC 2 report"]); expect(pa.ndaCount).toBe(1); expect(pa.visitor!.account!.access).toEqual(["SOC 2 report"]);
    const pb = await page(ben); expect(pb.documents!.map((x) => x.name)).toEqual(["Pen test summary"]); expect(pb.visitor!.account!.access).toEqual(["Pen test summary"]);
    expect((await call("POST", "trust-public/acme-eu/requests", { resourceId: pen.id, reason: "Vendor due diligence" }, ana)).status).toBe(404); // not hers: as if it did not exist
    const acc = (await data()).accounts[0];
    expect(acc.people.map((p) => `${p.email}: ${p.access.join(", ")}`)).toEqual(["ana@customer.example: SOC 2 report", "ben@customer.example: Pen test summary"]);
    expect(acc.access.sort()).toEqual(["Pen test summary", "SOC 2 report"]); // the union, for display
    expect(log("trust.access.approved").map((x) => x.target)).toEqual([expect.stringMatching(/SOC 2 report, granted to the requester only, until \d{4}-\d\d-\d\d$/), expect.stringMatching(/Pen test summary, granted to the requester only, until \d{4}-\d\d-\d\d$/)]);
  });
  it("a member viewer in the workspace sees and opens only what was granted to them", async () => {
    const { data, casey, soc, pen, grant, visit } = await setup();
    const val = await member("val@customer.example", "viewer", "Val Viewer");
    await grant(await visit("buyer@customer.example"), [soc.id, pen.id]); // a colleague holds both
    expect((await call("POST", "ws/trust/access-requests", { reason: "Annual supplier review" }, val.cookie)).status).toBe(200);
    const rq = (await data()).requests.find((x) => x.who === "val@customer.example")!;
    expect((await call("POST", `ws/trust/requests/${rq.id}/approve`, { resourceIds: [pen.id] }, casey.cookie)).status).toBe(200);
    expect((await call("POST", "ws/trust/nda", { version: 0 }, val.cookie)).status).toBe(200);
    const pub = body<{ public: { account: { access: string[] }; documents: { name: string }[] } }>(await call("GET", "ws/data/trust", {}, val.cookie)).public;
    expect(pub.account.access).toEqual(["Pen test summary"]); expect(pub.documents.map((x) => x.name)).toEqual(["Pen test summary"]);
    expect((await call("GET", `files/trust/${soc.id}/${soc.id}/download`, {}, val.cookie)).status).toBe(404);
    expect((await call("GET", `files/trust/${pen.id}/${pen.id}/download`, {}, val.cookie)).status).toBe(200);
  });
  it("viewers already on an account keep what it held; someone added later gets only their own grant", async () => {
    const { data, visit, grant, page, soc, pen } = await setup();
    const ana = await visit("ana@customer.example");
    await grant(ana, [soc.id]);
    // a record from before per-person grants: the account holds both documents for its viewer, with no per-person list
    await ws.tx({ id: "", name: "t", role: "admin", tenantId: ACME, ip: "x" }, clock, async (tx) => {
      const r = (await tx.list<{ people: { access?: string[] }[]; access: string[] }>("trust-account"))[0];
      for (const p of r.data.people) delete p.access; r.data.access = [soc.id, pen.id]; await tx.update("trust-account", r.id, r.data, r.version);
    });
    const ben = await visit("ben@customer.example");
    await grant(ben, [pen.id]); // the account is brought up to date first: Ana keeps both, Ben gets only his
    expect((await data()).accounts[0].people.map((p) => `${p.email}: ${p.access.join(", ")}`)).toEqual(["ana@customer.example: SOC 2 report, Pen test summary", "ben@customer.example: Pen test summary"]);
    expect(log("trust.account.access.per_person")).toHaveLength(1);
    await call("POST", "trust-public/acme-eu/nda", { version: 0 }, ben);
    expect((await call("GET", `trust-public/acme-eu/files/${soc.id}/download`, {}, ben)).status).toBe(404);
    expect((await page(ben)).documents!.map((x) => x.name)).toEqual(["Pen test summary"]);
  });
});
