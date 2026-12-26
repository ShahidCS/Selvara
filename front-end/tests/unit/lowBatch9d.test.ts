import { beforeEach, describe, expect, it } from "vitest";

/* Low findings, batch 9d (owner decision 13): a company keeps its own Record of Processing Activities (GDPR Article 30) in Audit Logs ›
   RoPA register (GAP-072). Company admins keep it; a draft takes effect only when a different company admin approves it (never the
   submitter, never anyone who edited the draft); every approved version is kept; retiring is approved the same way; every change is in the
   company's audit log. Synthetic people and companies only. */
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { applyExportFilter, EXPORT_DATASETS } from "@/lib/exportDatasets";
import { ROPA } from "@/lib/platform";
import {
  ROPA_FIELDS, ROPA_MAX, ROPA_ROLE_NEEDED, ROPA_NO_SECOND, ROPA_TEMPLATE, ROPA_WAITING, ropaChanges, ropaExportRows, ropaFieldsBlock, ropaFieldsOf, ropaNoteBlock, ropaRows, sameRopaFields, type RopaFields,
} from "@/lib/ropaRegister";

const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = ""; let OTHER = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co"); OTHER = dir.addCompany("other-co", "Other Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> => {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
};
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => [r.status, body<{ error: string }>(r).error];
const log = (action: string) => store.auditLog.filter((x) => x.action === action).map((x) => x.target);
const H = 3_600_000;
async function code(email: string) {
  const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(auth.secretOf(email)!, clock);
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
async function member(email: string, role: string, person: string, company = ACME) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  return { id, cookie: await signIn(email) };
}
interface View { id: string; template: string | null; status: string; ver: number; current: RopaFields | null; owner: string | null; ownerId: string | null; approvedBy: string | null; reviewDue: string | null;
  draft: { fields: RopaFields; owner: string; editors: string[] } | null; awaiting: { approvalId: string; kind: string; requestedBy: string } | null }
const list = async (cookie: string) => body<{ activities: View[]; template: { id: string }[]; approvals: { id: string; kind: string; status: string; forbid: string[] }[] }>(await call("GET", "ws/ropa", {}, cookie));
const one = async (cookie: string, id: string) => (await list(cookie)).activities.find((a) => a.id === id)!;
const decide = (id: string, how: string, cookie: string, reason = "Checked against the processing as it runs today") => call("POST", `ws/four-eyes/${id}/${how}`, { reason }, cookie);
/** BP-021: a new activity says what the company is for it. */
const CONTROLLER = { role: "controller" };
const NOTE = "First version, adopted from the reference and checked with the DPO";
/** Jordan, Casey and Riley are company admins; Owen is an Owner; Ana an analyst; Morgan an External Auditor. */
async function people() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  return { jordan, casey };
}

describe("GAP-072: the company's own RoPA register", () => {
  it("deny by default: only company admins read or change it, and the register starts empty with the company part of the reference", async () => {
    const { jordan } = await people();
    const owen = await member("owen@acme.example", "owner", "Owen Hart"); const ana = await member("ana@acme.example", "analyst", "Ana Silva");
    const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake"); const emp = await member("eli@acme.example", "employee", "Eli Park");
    for (const who of [owen, ana, mo, emp]) {
      expect((await call("GET", "ws/ropa", {}, who.cookie)).status).toBe(403);
      expect((await call("POST", "ws/ropa", { template: "PA-05", fields: CONTROLLER }, who.cookie)).status).toBe(403);
    }
    expect((await call("GET", "ws/ropa", {})).status).toBe(401);
    const l = await list(jordan.cookie);
    expect(l.activities).toEqual([]);
    expect(l.template.map((x) => x.id)).toEqual(ROPA.filter((p) => p.scope !== "platform").map((p) => p.id));
    expect(l.template.map((x) => x.id)).not.toContain("PA-16"); expect(l.template.map((x) => x.id)).not.toContain("PA-17");
    expect(store.auditLog.filter((x) => x.action.startsWith("ropa."))).toEqual([]); // refusals write nothing
  });

  it("an activity starts as a draft (from the reference or blank); the fields and the owner are checked", async () => {
    const { jordan } = await people();
    const id = body<{ id: string }>(await call("POST", "ws/ropa", { template: "PA-05", fields: CONTROLLER }, jordan.cookie)).id;
    expect(id).toBe("RA-1");
    const a = await one(jordan.cookie, id);
    expect(a).toMatchObject({ status: "Draft", ver: 0, current: null, template: "PA-05" });
    expect(a.draft!.fields.name).toBe(ROPA_TEMPLATE.find((x) => x.id === "PA-05")!.name); expect(a.draft!.owner).toBe("Jordan Avery"); expect(a.draft!.editors).toEqual(["Jordan Avery"]);
    expect(err(await call("POST", "ws/ropa", { template: "PA-05", fields: CONTROLLER }, jordan.cookie))).toEqual([400, "PA-05 is already in your register as RA-1."]);
    expect(err(await call("POST", "ws/ropa", { template: "PA-16", fields: CONTROLLER }, jordan.cookie))).toEqual([400, "Choose an activity from the reference template."]);
    expect(err(await call("POST", "ws/ropa", { fields: { ...CONTROLLER, name: "Hi" } }, jordan.cookie))).toEqual([400, "Activity: at least 3 characters."]);
    const blank: Record<string, string> = { ...CONTROLLER, ...Object.fromEntries(ROPA_FIELDS.map((f) => [f.key, `Synthetic ${f.label.toLowerCase()}`])) };
    expect(err(await call("POST", "ws/ropa", { fields: { ...blank, name: "Line\nbreak" } }, jordan.cookie))).toEqual([400, "Activity can't contain control characters or line breaks."]);
    expect(err(await call("POST", "ws/ropa", { fields: blank, ownerId: "not-a-member" }, jordan.cookie))).toEqual([400, "Choose the activity's owner from the company's active members."]);
    const ana = await member("ana@acme.example", "analyst", "Ana Silva");
    const id2 = body<{ id: string }>(await call("POST", "ws/ropa", { fields: { ...blank, name: "Recruitment" }, ownerId: ana.id }, jordan.cookie)).id;
    expect((await one(jordan.cookie, id2)).draft).toMatchObject({ owner: "Ana Silva" });
    expect(log("ropa.activity.created")).toEqual(["RA-1 Policy management and acknowledgement (from reference PA-05); draft, owner Jordan Avery", "RA-2 Recruitment; draft, owner Ana Silva"]);
  });

  it("a draft takes effect only when a different company admin approves it, never the submitter or an editor; the version is kept", async () => {
    const { jordan, casey } = await people();
    await call("POST", "ws/ropa", { template: "PA-05", fields: CONTROLLER }, jordan.cookie);
    const a0 = await one(jordan.cookie, "RA-1");
    // Casey edits the draft too: then neither Jordan nor Casey may approve it, and with no third admin it is refused
    const f = { ...a0.draft!.fields, retention: "Six years after the policy is withdrawn" };
    expect((await call("POST", "ws/ropa/RA-1/draft", { fields: f, ownerId: jordan.id }, casey.cookie)).status).toBe(200);
    expect(err(await call("POST", "ws/ropa/RA-1/submit", { note: "short" }, jordan.cookie))[1]).toMatch(/^Say what changed and why/);
    expect(err(await call("POST", "ws/ropa/RA-1/submit", { note: NOTE }, jordan.cookie))).toEqual([400, ROPA_NO_SECOND]);
    const riley = await member("riley@acme.example", "admin", "Riley Chen");
    const sub = body<{ approvalId: string }>(await call("POST", "ws/ropa/RA-1/submit", { note: NOTE }, jordan.cookie));
    // My Work lists it for the admin who may decide it, never for the submitter or the other editor
    const tasks = async (cookie: string) => body<{ tasks: { id: string; path: string | null; decision: boolean }[] }>(await call("GET", "ws/data/actionable", {}, cookie)).tasks.filter((x) => x.id === `approval:${sub.approvalId}`);
    expect(await tasks(riley.cookie)).toEqual([expect.objectContaining({ path: "/ws/auditlog", decision: true })]);
    expect(await tasks(jordan.cookie)).toEqual([]); expect(await tasks(casey.cookie)).toEqual([]);
    const waiting = await one(jordan.cookie, "RA-1");
    expect(waiting.awaiting).toMatchObject({ approvalId: sub.approvalId, kind: "ropa.version", requestedBy: "Jordan Avery" });
    // while it waits, nothing changes the activity
    expect(err(await call("POST", "ws/ropa/RA-1/draft", { fields: f, ownerId: casey.id }, riley.cookie))).toEqual([400, ROPA_WAITING]);
    expect(err(await call("POST", "ws/ropa/RA-1/discard", {}, jordan.cookie))).toEqual([400, ROPA_WAITING]);
    expect(err(await call("POST", "ws/ropa/RA-1/submit", { note: NOTE }, casey.cookie))).toEqual([400, ROPA_WAITING]);
    // the submitter and the other editor can't approve; Riley can
    expect((await decide(sub.approvalId, "approve", jordan.cookie)).status).toBe(403);
    expect((await decide(sub.approvalId, "approve", casey.cookie)).status).toBe(403);
    expect((await one(jordan.cookie, "RA-1")).status).toBe("Draft");
    expect((await decide(sub.approvalId, "approve", riley.cookie)).status).toBe(200);
    const a1 = await one(jordan.cookie, "RA-1");
    expect(a1).toMatchObject({ status: "Approved", ver: 1, owner: "Jordan Avery", approvedBy: "Riley Chen", draft: null, awaiting: null, reviewDue: new Date(clock).toISOString().slice(0, 10).replace(/^(\d{4})/, (y) => String(+y + 1)) });
    expect(a1.current!.retention).toBe("Six years after the policy is withdrawn");
    expect(log("ropa.version.requested")).toEqual([`RA-1 v1 Policy management and acknowledgement (${sub.approvalId}; changed: Role, ${ROPA_FIELDS.map((x) => x.label).join(", ")}, Owner; note: ${NOTE})`]);
    expect(log("ropa.version.approved")).toEqual([`RA-1 v1 Policy management and acknowledgement (requested by Jordan Avery, approved by Riley Chen; changed: Role, ${ROPA_FIELDS.map((x) => x.label).join(", ")}, Owner)`]);
    expect(log("approval.ropa.version.approved")).toHaveLength(1);

    // a second version: v1 is kept as it was approved
    const f2 = { ...a1.current!, purpose: "Publish policies and record each member's acknowledgement" };
    await call("POST", "ws/ropa/RA-1/draft", { fields: f2, ownerId: casey.id }, jordan.cookie);
    expect(log("ropa.draft.saved").at(-1)).toBe("RA-1 Policy management and acknowledgement: Purpose, Owner");
    const sub2 = body<{ approvalId: string }>(await call("POST", "ws/ropa/RA-1/submit", { note: "Purpose narrowed after the annual review" }, jordan.cookie));
    expect((await decide(sub2.approvalId, "approve", casey.cookie)).status).toBe(200); // Casey did not edit this draft
    const vs = body<{ versions: { v: number; fields: RopaFields; owner: string; note: string; approvedBy: string; requestedBy: string }[] }>(await call("GET", "ws/ropa/RA-1/versions", {}, jordan.cookie)).versions;
    expect(vs.map((v) => [v.v, v.owner, v.approvedBy, v.requestedBy, v.note])).toEqual([[2, "Casey Morgan", "Casey Morgan", "Jordan Avery", "Purpose narrowed after the annual review"], [1, "Jordan Avery", "Riley Chen", "Jordan Avery", NOTE]]);
    expect(vs[1].fields.purpose).toBe(a1.current!.purpose);
    // the new owner is told once their version is in force (the requester is not told twice)
    expect(store.notices.filter((n) => n.userId === casey.id && /RoPA activity RA-1/.test(n.text))).toHaveLength(1);
  });

  it("withdrawn, rejected or expired: the draft can be changed again and nothing took effect", async () => {
    const { jordan, casey } = await people();
    await call("POST", "ws/ropa", { template: "PA-06", fields: CONTROLLER }, jordan.cookie);
    const sub = async () => body<{ approvalId: string }>(await call("POST", "ws/ropa/RA-1/submit", { note: NOTE }, jordan.cookie)).approvalId;
    const a = await sub(); expect((await decide(a, "withdraw", jordan.cookie)).status).toBe(200);
    expect((await one(jordan.cookie, "RA-1")).awaiting).toBeNull();
    const b = await sub(); expect((await decide(b, "reject", casey.cookie, "The retention needs the DPO's view first")).status).toBe(200);
    expect((await one(jordan.cookie, "RA-1"))).toMatchObject({ status: "Draft", ver: 0, awaiting: null });
    const c = await sub(); clock += 73 * H;
    const jordan2 = await signIn("jordan@acme.example"); const casey2 = await signIn("casey@acme.example");
    expect((await one(jordan2, "RA-1"))).toMatchObject({ status: "Draft", awaiting: null });
    expect(err(await decide(c, "approve", casey2))).toEqual([403, "Request is expired."]); // the sweep marked it Expired
    expect((await call("POST", "ws/ropa/RA-1/draft", { fields: { ...(await one(jordan2, "RA-1")).draft!.fields, retention: "Five years" }, ownerId: jordan.id }, jordan2)).status).toBe(200);
    expect(log("ropa.version.approved")).toEqual([]);
  });

  it("discarding a draft never approved removes the activity; discarding a later draft keeps the version in force", async () => {
    const { jordan, casey } = await people();
    await call("POST", "ws/ropa", { template: "PA-07", fields: CONTROLLER }, jordan.cookie);
    expect(body<{ removed: boolean }>(await call("POST", "ws/ropa/RA-1/discard", {}, jordan.cookie)).removed).toBe(true);
    expect((await list(jordan.cookie)).activities).toEqual([]);
    expect(log("ropa.activity.discarded")).toEqual(["RA-1 Third-party and vendor risk management (never approved)"]);
    await call("POST", "ws/ropa", { template: "PA-07", fields: CONTROLLER }, jordan.cookie); // the template can be adopted again
    const s = body<{ approvalId: string }>(await call("POST", "ws/ropa/RA-2/submit", { note: NOTE }, jordan.cookie)); await decide(s.approvalId, "approve", casey.cookie);
    const cur = (await one(jordan.cookie, "RA-2")).current!;
    await call("POST", "ws/ropa/RA-2/draft", { fields: { ...cur, recipients: "None" }, ownerId: jordan.id }, jordan.cookie);
    expect(body<{ removed: boolean }>(await call("POST", "ws/ropa/RA-2/discard", {}, jordan.cookie)).removed).toBe(false);
    expect(await one(jordan.cookie, "RA-2")).toMatchObject({ status: "Approved", ver: 1, draft: null, current: cur });
    expect(log("ropa.draft.discarded")).toEqual(["RA-2 Third-party and vendor risk management; v1 stays in force"]);
  });

  it("retiring an activity in force needs a reason and a different admin; a retired activity can't change and leaves the export", async () => {
    const { jordan, casey } = await people();
    for (const t of ["PA-05", "PA-06"]) await call("POST", "ws/ropa", { template: t, fields: CONTROLLER }, jordan.cookie);
    for (const id of ["RA-1", "RA-2"]) { const s = body<{ approvalId: string }>(await call("POST", `ws/ropa/${id}/submit`, { note: NOTE }, jordan.cookie)); await decide(s.approvalId, "approve", casey.cookie); }
    await call("POST", "ws/ropa", { template: "PA-08", fields: CONTROLLER }, jordan.cookie); // RA-3 stays a draft
    expect(err(await call("POST", "ws/ropa/RA-3/retire", { reason: "We no longer run audits" }, jordan.cookie))).toEqual([400, "Only an activity in force is retired. Discard a draft that was never approved instead."]);
    expect(err(await call("POST", "ws/ropa/RA-2/retire", { reason: "short" }, jordan.cookie))[0]).toBe(400);
    const r = body<{ approvalId: string }>(await call("POST", "ws/ropa/RA-2/retire", { reason: "The risk register moved to the group's own tool" }, jordan.cookie));
    expect((await decide(r.approvalId, "approve", jordan.cookie)).status).toBe(403);
    expect((await decide(r.approvalId, "approve", casey.cookie)).status).toBe(200);
    expect(await one(jordan.cookie, "RA-2")).toMatchObject({ status: "Retired" });
    expect(log("ropa.activity.retired")).toEqual(["RA-2 Risk management and ISO/IEC 27005 register v1 (requested by Jordan Avery, approved by Casey Morgan)"]);
    expect(err(await call("POST", "ws/ropa/RA-2/draft", { fields: (await one(jordan.cookie, "RA-2")).current, ownerId: jordan.id }, jordan.cookie))).toEqual([400, "A retired activity can't be changed."]);
    // the export: the versions in force only (RA-1), never a draft (RA-3) or a retired activity (RA-2)
    const rows = EXPORT_DATASETS.ropa.rows(await list(jordan.cookie));
    expect(rows.map((x: { id: string; version: string; owner: string; approvedBy: string }) => [x.id, x.version, x.owner, x.approvedBy])).toEqual([["RA-1", "v1", "Jordan Avery", "Casey Morgan"]]);
    expect(EXPORT_DATASETS.ropa.list).toBe("ws/ropa");
    expect(EXPORT_DATASETS.ropa.rows(null).length).toBe(ROPA.length); // the demonstration build exports the reference it shows
  });

  it("another company sees none of it and can't act on it; at most 200 activities not retired", async () => {
    const { jordan } = await people();
    await call("POST", "ws/ropa", { template: "PA-05", fields: CONTROLLER }, jordan.cookie);
    const zed = await member("zed@other.example", "admin", "Zed Moss", OTHER);
    expect((await list(zed.cookie)).activities).toEqual([]);
    expect((await call("POST", "ws/ropa/RA-1/draft", { fields: (await one(jordan.cookie, "RA-1")).draft!.fields, ownerId: zed.id }, zed.cookie)).status).toBe(404);
    expect((await call("GET", "ws/ropa/RA-1/versions", {}, zed.cookie)).status).toBe(404);
    const blank: Record<string, string> = { ...CONTROLLER, ...Object.fromEntries(ROPA_FIELDS.map((f) => [f.key, `Synthetic ${f.label.toLowerCase()}`])) };
    for (let i = 1; i < ROPA_MAX; i++) { clock += 1_000; expect((await call("POST", "ws/ropa", { fields: { ...blank, name: `Activity ${i}` } }, jordan.cookie)).status).toBe(200); } // under the write limit (core.ts RATE)
    expect(err(await call("POST", "ws/ropa", { fields: { ...blank, name: "One too many" } }, jordan.cookie))).toEqual([400, `A register holds at most ${ROPA_MAX} activities. Retire one first.`]);
  });

  it("the shared rules", () => {
    const f = ropaFieldsOf({ ...Object.fromEntries(ROPA_FIELDS.map((x) => [x.key, "  Synthetic value  "])), extra: "ignored" });
    expect(Object.keys(f)).toEqual(ROPA_FIELDS.map((x) => x.key)); expect(f.name).toBe("Synthetic value");
    expect(ropaFieldsBlock(f)).toBe(ROPA_ROLE_NEEDED); f.role = "controller"; // BP-021
    expect(ropaFieldsBlock(f)).toBeNull();
    expect(ropaFieldsBlock({ ...f, recipients: "" })).toBe('Recipients: write "None" if there are none.');
    expect(ropaFieldsBlock({ ...f, purpose: "x".repeat(601) })).toBe("Purpose: at most 600 characters.");
    expect(ropaFieldsBlock({ ...f, tom: "bell\u0007" })).toBe("Security measures (Art. 32) can't contain control characters.");
    expect(ropaFieldsBlock({ ...f, tom: "Two\nlines" })).toBeNull();
    expect(ropaChanges(f, { ...f, retention: "Five years" }, "u1", "u2")).toEqual(["Retention", "Owner"]);
    expect(ropaChanges(f, f, "u1", "u1")).toEqual([]);
    expect(ropaNoteBlock("Reviewed, no change")).toBeNull(); expect(ropaNoteBlock("short")).not.toBeNull(); expect(ropaNoteBlock("x".repeat(301))).toBe("Keep the note to 300 characters.");
    expect(ropaExportRows([{ id: "RA-1", status: "Draft", ver: 0, current: null, owner: null, approvedBy: null, approvedAt: null, reviewDue: null }])).toEqual([]);
  });

  it("BP-021: a new activity needs a role, and one from before reads Role not set until its next version sets it", async () => {
    const { jordan, casey } = await people();
    const blank: Record<string, string> = Object.fromEntries(ROPA_FIELDS.map((f) => [f.key, `Synthetic ${f.label.toLowerCase()}`]));
    for (const b of [{ template: "PA-05" }, { fields: blank }, { fields: { ...blank, role: "owner" } }]) expect(err(await call("POST", "ws/ropa", b, jordan.cookie))).toEqual([400, ROPA_ROLE_NEEDED]);
    // as an earlier version stored it: in force, no role
    await call("POST", "ws/ropa", { fields: { ...blank, ...CONTROLLER } }, jordan.cookie);
    const me = { id: jordan.id, name: "Jordan Avery", role: "admin", tenantId: ACME, ip: "" };
    await d.ws.tx(me, clock, async (t) => { const r = (await t.get<Record<string, unknown>>("ropa", "RA-1"))!; await t.update("ropa", "RA-1", { ...r.data, status: "Approved", ver: 1, current: blank, owner: "Jordan Avery", ownerId: jordan.id, draft: null }, r.version); });
    const rows = async (filters: Record<string, string>) => applyExportFilter(EXPORT_DATASETS.ropa, EXPORT_DATASETS.ropa.rows(await list(jordan.cookie)), { filters }, { mine: () => false }).map((x: { id: string }) => x.id);
    expect(await rows({ role: "Role not set" })).toEqual(["RA-1"]); expect(await rows({ role: "Controller" })).toEqual([]);
    expect(err(await call("POST", "ws/ropa/RA-1/draft", { fields: { ...blank, retention: "Five years" }, ownerId: jordan.id }, jordan.cookie))).toEqual([400, ROPA_ROLE_NEEDED]);
    // a draft saved before is not submitted without one either
    await d.ws.tx(me, clock, async (t) => { const r = (await t.get<Record<string, unknown>>("ropa", "RA-1"))!; await t.update("ropa", "RA-1", { ...r.data, draft: { fields: { ...blank, retention: "Five years" }, ownerId: jordan.id, owner: "Jordan Avery", editorIds: [], editors: [], savedAt: clock } }, r.version); });
    expect(err(await call("POST", "ws/ropa/RA-1/submit", { note: NOTE }, jordan.cookie))).toEqual([400, ROPA_ROLE_NEEDED]);
    expect((await call("POST", "ws/ropa/RA-1/draft", { fields: { ...blank, role: "joint" }, ownerId: jordan.id }, jordan.cookie)).status).toBe(200);
    expect(log("ropa.draft.saved").at(-1)).toMatch(/: Role, Retention$/);
    const s = body<{ approvalId: string }>(await call("POST", "ws/ropa/RA-1/submit", { note: NOTE }, jordan.cookie)); expect((await decide(s.approvalId, "approve", casey.cookie)).status).toBe(200);
    expect(await rows({ role: "Joint controller" })).toEqual(["RA-1"]);
  });

  it("BP-021: a processor's record names the controllers and the processing, and never a lawful basis or data subjects", async () => {
    const { jordan, casey } = await people(); const own = { role: "processor", controllers: "Example Retail Ltd, privacy@retail.example", processing: "Hosting and support" };
    expect(err(await call("POST", "ws/ropa", { template: "PA-05", fields: { role: "processor" } }, jordan.cookie))).toEqual([400, "Controllers served: at least 3 characters."]);
    expect(err(await call("POST", "ws/ropa", { template: "PA-05", fields: { ...own, processing: "" } }, jordan.cookie))).toEqual([400, "Categories of processing: at least 3 characters."]);
    const id = body<{ id: string }>(await call("POST", "ws/ropa", { template: "PA-05", fields: own }, jordan.cookie)).id;
    expect((await one(jordan.cookie, id)).draft!.fields).toMatchObject({ ...own, basis: "", subjects: "" });
    const s = body<{ approvalId: string }>(await call("POST", `ws/ropa/${id}/submit`, { note: NOTE }, jordan.cookie)); expect((await decide(s.approvalId, "approve", casey.cookie)).status).toBe(200);
    const f = (await one(jordan.cookie, id)).current!; const labels = ropaRows(f).map((x) => x.label);
    expect(labels).toEqual(["Role", "Activity", "Purpose", "Controllers served", "Categories of processing", "Personal data categories", "Recipients", "Transfers outside the EEA and safeguards", "Retention", "Security measures (Art. 32)"]);
    const row = EXPORT_DATASETS.ropa.rows(await list(jordan.cookie))[0]; const cell = (h: string) => EXPORT_DATASETS.ropa.columns.find((c) => c.header === h)!.value(row);
    expect(["role", "controllers", "processing", "basis", "subjects"].map(cell)).toEqual(["Processor", own.controllers, own.processing, "", ""]);
    // changing the role says what the record loses, so the approver sees it
    const was = { ...f, role: "controller" as const, basis: "Legitimate interests", subjects: "Employees", controllers: undefined, processing: undefined };
    expect(ropaRows(f, was).filter((x) => x.was !== undefined)).toEqual([{ label: "Role", value: "Processor", was: "Controller" }, { label: "Controllers served", value: own.controllers, was: "Not filled in" },
      { label: "Categories of processing", value: own.processing, was: "Not filled in" }, { label: "Lawful basis", value: "Removed: not part of this role's record", was: "Legitimate interests" }, { label: "Data subjects", value: "Removed: not part of this role's record", was: "Employees" }]);
    expect(sameRopaFields(f, { ...f, processing: "Something else" })).toBe(false); expect(sameRopaFields(f, { ...f, role: undefined })).toBe(false);
  });
});
