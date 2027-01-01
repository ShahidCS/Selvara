import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, queryOf, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type WsTx } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { decideApproval } from "@/lib/approvalKit";
import { approvals } from "@/lib/approvals";
import { demoNoticesFor } from "@/lib/demoNotices";
import { ANSWER_LIB } from "@/lib/trustData";
import { NEEDS_FILE } from "@/lib/trustSections";
import { onePagePdf } from "./pdfFixture";
import { publishResource, subscribeUpdates, toggleVisibility, uploadResourceFile, unsubscribeUpdates, isSubscribed } from "@/features/trust/services/trust";
import { setIssueStatus } from "@/features/issues/services/issues";
import { editAnswer, editAnswerBlock } from "@/features/questionnaires/services/questionnaires";

/* Low batch 7a: GAP-062 members who subscribe to Trust Center updates in the workspace get an in-app notice when a document is made public,
   and can unsubscribe; GAP-023 an audit finding accepted as an issue closes when the issue is closed (moved, or verified for High and Critical)
   and opens again when the issue is reopened, audited; GAP-052 a library answer is edited from its drawer (a verified one is unpublished until
   verified again). Through `handle`, as /api runs it, against the in-memory stand-ins; the demonstration's services after. Synthetic people only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, query?: string, raw?: Uint8Array): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, raw, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, query: queryOf(query === undefined ? undefined : `?${query}`),
    headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
type Who = { id: string; email: string; cookie: string };
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, email, cookie: await signIn(email) };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error: string }).error;
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  return { jordan, casey, owen, priya };
}
const four = (cookie: string, id: string, decision: string, reason = "Checked the document") => call("POST", `ws/four-eyes/${id}/${decision}`, { reason }, cookie);

describe("GAP-062: members who subscribe are told in the app when a document is made public", () => {
  type T = { approvals: { id: string; kind: string; status: string }[]; public: { subscribed: boolean } | null };
  const tdata = async (cookie: string) => body<T>(await call("GET", "ws/data/trust", {}, cookie));
  const told = (who: Who) => store.notices.filter((n) => n.userId === who.id && n.text.startsWith("The Trust Center published")).map((n) => n.text);
  /** Jordan adds a document with its file and asks to make it public; Casey approves it (four-eyes). */
  async function publish(t: Awaited<ReturnType<typeof team>>, name: string) {
    const { id } = body<{ id: string }>(await call("POST", "ws/trust/resources", { name }, t.jordan.cookie));
    expect((await call("POST", `ws/trust/resources/${id}/file`, { name: "document.pdf" }, t.jordan.cookie, undefined, onePagePdf())).status).toBe(200);
    expect(body<{ pending: boolean }>(await call("POST", `ws/trust/resources/${id}/visibility`, {}, t.jordan.cookie)).pending).toBe(true);
    const ap = (await tdata(t.jordan.cookie)).approvals.find((a) => a.kind === "trust.publish" && a.status === "Pending")!;
    expect((await four(t.casey.cookie, ap.id, "approve")).status).toBe(200);
  }

  it("a subscriber gets one notice per document made public, others none; the number told is audited; they unsubscribe themselves", async () => {
    const t = await team();
    const val = await member("val@customer.example", "viewer", "Val Viewer"); const vic = await member("vic@customer.example", "viewer", "Vic Viewer");
    expect((await call("POST", "ws/trust/subscriptions", {}, val.cookie)).status).toBe(200);
    expect((await tdata(val.cookie)).public?.subscribed).toBe(true);
    await publish(t, "SOC 2 report");
    expect(told(val)).toEqual(['The Trust Center published "SOC 2 report". Open it to read the document.']);
    expect(store.notices.find((n) => n.userId === val.id && n.text.startsWith("The Trust Center published"))?.link).toBe("/ws/trust");
    expect(told(vic)).toEqual([]);
    expect(log("trust.updates.members_told").map((e) => e.target)).toEqual(["SOC 2 report: 1 member subscriber(s) told in the app"]);
    // Val stops it: audited, refused a second time, and the next document is not announced to them
    expect((await call("POST", "ws/trust/subscriptions/cancel", {}, val.cookie)).status).toBe(200);
    expect(log("trust.unsubscribed").map((e) => e.target)).toEqual(["Val Viewer"]);
    expect((await tdata(val.cookie)).public?.subscribed).toBe(false);
    const again = await call("POST", "ws/trust/subscriptions/cancel", {}, val.cookie); expect(again.status).toBe(400); expect(err(again)).toBe("You are not subscribed.");
    await publish(t, "Penetration test summary");
    expect(told(val)).toHaveLength(1); expect(log("trust.updates.members_told")).toHaveLength(1);
  });
  it("a member who unsubscribed subscribes again, also when either was done on an earlier version; the count is of those subscribed now", async () => {
    const t = await team(); const val = await member("val@customer.example", "viewer", "Val Viewer"); const vic = await member("vic@customer.example", "viewer", "Vic Viewer"); const wes = await member("wes@customer.example", "viewer", "Wes Viewer");
    const sub = async (w: Who, end = false) => (await call("POST", `ws/trust/subscriptions${end ? "/cancel" : ""}`, {}, w.cookie)).status;
    const on = async (w: Who) => (await tdata(w.cookie)).public?.subscribed; const count = async () => body<{ subscribers: number }>(await call("GET", "ws/data/trust", {}, t.jordan.cookie)).subscribers;
    const old = (f: (x: WsTx) => Promise<void>) => d.ws.tx({ id: "", name: "earlier version", role: "admin", tenantId: ACME, ip: "x" }, clock, f);
    for (let i = 0; i < 2; i++) { expect(await sub(val)).toBe(200); expect(await sub(val)).toBe(400); expect(await on(val)).toBe(true); expect(await count()).toBe(1); expect(await sub(val, true)).toBe(200); expect(await on(val)).toBe(false); expect(await count()).toBe(0); }
    // v0.7.0 kept the subscription under the member's id, and removed that record when they unsubscribed
    await old((x) => x.insert("trust-sub", vic.id, { userId: vic.id, at: "2026-12-01" })); expect(await on(vic)).toBe(true); expect(await sub(vic)).toBe(400);
    expect(await sub(vic, true)).toBe(200); expect(await on(vic)).toBe(false); expect(await sub(vic)).toBe(200);
    await old((x) => x.insert("trust-sub", wes.id, { userId: wes.id, at: "2026-12-01" })); await old(async (x) => x.remove("trust-sub", wes.id, (await x.get("trust-sub", wes.id))!.version));
    expect(await sub(wes)).toBe(200); expect(await on(wes)).toBe(true); expect(await count()).toBe(2);
    await publish(t, "SOC 2 report"); expect([told(val).length, told(vic).length, told(wes).length]).toEqual([0, 1, 1]); // once each
    // both records (subscribed on v0.7.1, and again on v0.7.0 after a rollback): one unsubscribe ends both
    await old((x) => x.insert("trust-sub", val.id, { userId: val.id, at: "2026-12-01" })); await old(async (x) => x.update("trust-sub", `m-${val.id}`, { userId: val.id, at: "2026-12-01" }, (await x.get("trust-sub", `m-${val.id}`))!.version));
    expect(await sub(val, true)).toBe(200); expect(await on(val)).toBe(false);
  });

  it("nothing is announced while the page hides its documents", async () => {
    const t = await team(); const val = await member("val@customer.example", "viewer", "Val Viewer");
    expect((await call("POST", "ws/trust/subscriptions", {}, val.cookie)).status).toBe(200);
    expect((await call("POST", "ws/trust/sections", { section: "documents", on: false }, t.jordan.cookie)).status).toBe(200);
    await publish(t, "ISO 27001 certificate");
    expect(told(val)).toEqual([]); expect(log("trust.updates.members_told")).toHaveLength(0);
  });
});

describe("GAP-023: a finding follows the issue it became", () => {
  type F = { id: string; status: string; issue: string; closedBy?: string; closedAt?: string; closedHow?: string };
  type A = { id: string; stage: string; findings: F[] };
  const until = () => new Date(clock + 20 * 86400_000).toISOString().slice(0, 10);
  const finding = async (cookie: string, aid: string, fid: string) => body<{ audits: A[] }>(await call("GET", "ws/data/audits", {}, cookie)).audits.find((x) => x.id === aid)!.findings.find((f) => f.id === fid)!;
  /** An engagement with Mo as its auditor; Mo drafts a finding and Jordan accepts it into an issue (Jordan owns the issue). */
  async function setup(t: Awaited<ReturnType<typeof team>>, sev: string) {
    const mo = await member(`mo-${sev.toLowerCase()}@audit.example`, "auditor", "Mo Reyes");
    const { id: aid } = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance" }, t.jordan.cookie));
    expect((await call("POST", `ws/audits/${aid}/auditor-access`, { auditorId: mo.id, until: until() }, t.jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/audits/${aid}/findings`, { title: "Leavers keep access for several weeks", sev }, mo.cookie)).status).toBe(200);
    const fid = body<{ audits: A[] }>(await call("GET", "ws/data/audits", {}, t.jordan.cookie)).audits.find((x) => x.id === aid)!.findings[0].id;
    const iid = body<{ issue: string }>(await call("POST", `ws/audits/${aid}/findings/${fid}/issue`, {}, t.jordan.cookie)).issue;
    return { aid, fid, iid };
  }

  it("Medium: closed when the issue is moved to Closed, open again when it is reopened, audited both ways, also after the engagement is complete", async () => {
    const t = await team(); const { aid, fid, iid } = await setup(t, "Medium");
    expect(await finding(t.jordan.cookie, aid, fid)).toMatchObject({ status: "Open", issue: iid });
    expect((await call("POST", `ws/issues/${iid}/status`, { status: "Closed" }, t.jordan.cookie)).status).toBe(200);
    const day = new Date(clock).toISOString().slice(0, 10);
    expect(await finding(t.jordan.cookie, aid, fid)).toMatchObject({ status: "Closed", closedBy: "Jordan Avery", closedAt: day, closedHow: `issue ${iid} closed` });
    expect(log("audit.finding.closed").map((e) => [e.actor, e.target])).toEqual([["Jordan Avery", `${aid} ${fid}: issue ${iid} closed by Jordan Avery`]]);
    // with every finding closed, the engagement completes without a reason for open findings
    expect((await call("POST", `ws/audits/${aid}/auditor-access/end`, { reason: "" }, t.jordan.cookie)).status).toBe(200);
    // reopening the issue (an admin or owner) opens the finding again, even on the completed engagement; nothing else in it changes
    expect((await call("POST", `ws/issues/${iid}/status`, { status: "In progress", reason: "The leaver kept their access" }, t.casey.cookie)).status).toBe(200); // BP-001: with a reason
    const f = await finding(t.jordan.cookie, aid, fid);
    expect(f.status).toBe("Open"); expect(f.closedBy).toBeUndefined(); expect(f.closedHow).toBeUndefined();
    expect(log("audit.finding.reopened").map((e) => [e.actor, e.target])).toEqual([["Casey Morgan", `${aid} ${fid}: issue ${iid} reopened by Casey Morgan`]]);
    expect(body<{ audits: A[] }>(await call("GET", "ws/data/audits", {}, t.jordan.cookie)).audits.find((x) => x.id === aid)!.stage).toBe("Complete");
    // moving it between open states again changes nothing in the finding
    expect((await call("POST", `ws/issues/${iid}/status`, { status: "Open" }, t.casey.cookie)).status).toBe(200);
    expect(log("audit.finding.reopened")).toHaveLength(1);
  });

  it("High: closed only when a different person verifies the fix, and the audit entry says so", async () => {
    const t = await team(); const { aid, fid, iid } = await setup(t, "High");
    expect((await call("POST", `ws/issues/${iid}/status`, { status: "Closed" }, t.jordan.cookie)).status).toBe(403);
    expect((await call("POST", `ws/issues/${iid}/closure`, { note: "Leaver access removed by the daily job" }, t.casey.cookie)).status).toBe(200);
    expect((await finding(t.jordan.cookie, aid, fid)).status).toBe("Open"); // a proposed closure is not a closed finding
    expect((await call("POST", `ws/issues/${iid}/closure/decision`, { decision: "verify", note: "Checked the job log for a month" }, t.owen.cookie)).status).toBe(200);
    expect(await finding(t.jordan.cookie, aid, fid)).toMatchObject({ status: "Closed", closedBy: "Owen Hart", closedHow: `issue ${iid} closed after the fix was verified` });
    expect(log("audit.finding.closed").map((e) => e.target)).toEqual([`${aid} ${fid}: issue ${iid} closed after the fix was verified by Owen Hart`]);
  });

  it("an issue that did not come from a finding changes no engagement", async () => {
    const t = await team();
    const { id } = body<{ id: string }>(await call("POST", "ws/issues", { title: "Patch the edge proxies", sev: "Low", ownerId: t.jordan.id }, t.jordan.cookie));
    expect((await call("POST", `ws/issues/${id}/status`, { status: "Closed" }, t.jordan.cookie)).status).toBe(200);
    expect(log("audit.finding.closed")).toHaveLength(0);
  });
});

describe("GAP-052: a library answer is edited (the server route the drawer now uses)", () => {
  type Ans = { id: string; q: string; a: string; verified: boolean; editedBy?: string; verifiedBy?: string };
  const lib = async (cookie: string) => body<{ answers: Ans[] }>(await call("GET", "ws/data/questionnaires", {}, cookie)).answers;
  it("an employee corrects a verified answer: it is unverified until a different admin or owner verifies it again", async () => {
    const t = await team();
    expect((await call("POST", "ws/answer-library", { q: "Do you encrypt data at rest?", a: "Yes, with AES-256." }, t.casey.cookie)).status).toBe(200);
    const id = (await lib(t.jordan.cookie))[0].id;
    expect((await call("POST", `ws/answer-library/${id}/verify`, {}, t.owen.cookie)).status).toBe(200);
    expect((await call("POST", `ws/answer-library/${id}`, { q: "Do you encrypt data at rest?", a: "Yes, with AES-256 and keys in a managed KMS." }, t.priya.cookie)).status).toBe(200);
    expect((await lib(t.jordan.cookie)).find((x) => x.id === id)).toMatchObject({ a: "Yes, with AES-256 and keys in a managed KMS.", verified: false, editedBy: "Priya Nair" });
    expect(log("answer.edited").map((e) => e.target)).toEqual(["Do you encrypt data at rest? (unverified until verified again)"]);
    const mo = await member("mo@audit.example", "auditor", "Mo Reyes");
    expect((await call("POST", `ws/answer-library/${id}`, { q: "x", a: "y" }, mo.cookie)).status).toBe(403);
  });
});

describe("the demonstration follows the same rules", () => {
  beforeEach(() => { appStore.set({ role: "admin" }); }); // Jordan Avery, Company Admin
  it("GAP-062: a subscriber is told when a document is made public, and can unsubscribe", async () => {
    expect(isSubscribed(undefined)).toBe(false);
    await subscribeUpdates("jordan@acme.example"); expect(isSubscribed(undefined)).toBe(true);
    await expect(subscribeUpdates("jordan@acme.example")).rejects.toThrow("You are already subscribed.");
    await expect(publishResource("Demo bridge letter", "Public")).rejects.toThrow(NEEDS_FILE);
    await publishResource("Demo bridge letter"); const i = DATA.trust.findIndex((x: { name: string }) => x.name === "Demo bridge letter");
    await expect(toggleVisibility(i)).rejects.toThrow(NEEDS_FILE); await uploadResourceFile(i, new File(["Synthetic"], "bridge-letter.txt")); await toggleVisibility(i);
    const ap = approvals.get().list.find((a) => a.kind === "trust.publish" && a.status === "Pending" && a.payload.name === "Demo bridge letter")!;
    appStore.set({ role: "admin2" }); decideApproval(ap.id, "approve", "Checked the letter wording");
    expect(demoNoticesFor("Jordan Avery").filter((n) => n.text === 'The Trust Center published "Demo bridge letter". Open it to read the document.')).toHaveLength(1);
    appStore.set({ role: "admin" });
    expect(await unsubscribeUpdates()).toEqual({ ok: true }); expect(isSubscribed(undefined)).toBe(false);
    await expect(unsubscribeUpdates()).rejects.toThrow("You are not subscribed.");
  });
  it("GAP-023: the finding closes and reopens with its issue", async () => {
    DATA.issues.unshift({ id: "R-D23", title: "Demo leaver access", sev: "Low", status: "Open", owner: "Owen Hart", due: "Due 14d", createdBy: "Jordan Avery" });
    DATA.audits.push({ id: "AUD-D23", name: "Demo surveillance", fw: "ISO 27001", auditor: "Demo firm", lead: "External", stage: "Reporting", scope: "x", period: "x", progress: 85, opened: "2026-01-01",
      pbc: [], tests: [], findings: [{ id: "F-D23", title: "Demo leaver access", sev: "Low", status: "Open", rec: "", issue: "R-D23" }], irs: [], auditorAccess: "none" });
    const f = DATA.audits.find((x: { id: string }) => x.id === "AUD-D23").findings[0];
    await setIssueStatus("R-D23", "Closed");
    expect(f).toMatchObject({ status: "Closed", closedBy: "Jordan Avery", closedHow: "issue R-D23 closed" });
    await setIssueStatus("R-D23", "Open", "The leaver kept their access"); // BP-001: with a reason
    expect(f.status).toBe("Open"); expect(f.closedHow).toBeUndefined();
  });
  it("GAP-052: the roles that work on questionnaires edit an answer; a verified one is unverified again", async () => {
    ANSWER_LIB.unshift({ q: "Demo: do you log admin access?", a: "Yes.", verified: true, uses: 0, author: "Casey Morgan", verifiedBy: "Owen Hart" });
    appStore.set({ role: "employee" }); expect(editAnswerBlock()).toBeNull();
    expect(await editAnswer(0, "Demo: do you log admin access?", "Yes, and the log is kept for a year.")).toEqual({ wasVerified: true });
    expect(ANSWER_LIB[0]).toMatchObject({ a: "Yes, and the log is kept for a year.", verified: false, editedBy: "Priya Nair" }); expect(ANSWER_LIB[0].verifiedBy).toBeUndefined();
    appStore.set({ role: "auditor" });
    expect(editAnswerBlock()).toBe("Not permitted: editing a library answer requires admin or owner or employee.");
    await expect(editAnswer(0, "x", "y")).rejects.toThrow("Not permitted: editing a library answer requires admin or owner or employee.");
  });
});
