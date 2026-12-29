import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { Deps } from "@/server/types";
import type { AiSystem } from "@/server/ws/ai";
import { totpAt } from "@/lib/totp";
import { STALE_COPY } from "@/lib/rulesWs";
import type { Actionable } from "@/lib/actionable";

/* Low batch 4b (owner decision): the owner path from My Work. GAP-028: a person who owns an issue or a risk treatment action, but whose role
   cannot open Issues or Risk, adds progress notes, marks their own action done and proposes their issue's closure (a colleague verifies it).
   GAP-045: an AI system's owner whose role cannot open AI governance edits its description and triages its signals; AI system owners are
   members whose role opens AI governance or My Work. Only items they own, only when their role cannot open the module, everything audited.
   Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const DAY = 86_400_000; const VIA = "by the owner from My Work";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); const ws = new MemoryWsStore(store); plat.ws = ws;
  ACME = dir.addCompany("northwind", "Northwind Payments");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock, pstore: new MemoryPlatStore(store), mail: null };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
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
  return { id, email, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => [r.status, (r.body as { error?: string } | undefined)?.error];
const day = (n: number) => new Date(clock + n * DAY).toISOString().slice(0, 10);
const actionable = async (cookie: string) => body<Actionable>(await call("GET", "ws/data/actionable", {}, cookie));
const log = (action: string) => store.auditLog.filter((x) => x.action === action).map((x) => x.target);
/** Changes a stored AI system directly (a signal from an integration, an archive decided earlier, an owner who has left). */
async function onSystem(id: string, fn: (a: AiSystem) => void) {
  const seed: Actor = { id: "seed", name: "Seed", role: "admin", tenantId: ACME, ip: "198.51.100.7", committed: [] };
  await d.ws.tx(seed, clock, async (t) => { const rec = (await t.get<AiSystem>("ai-system", id))!; fn(rec.data); await t.update("ai-system", rec.id, rec.data, rec.version); });
}
const signal = (id: string, sev: "Info" | "Review" | "Alert") => ({ id, at: clock, sev, source: "PII blocker", text: `A question named a person (${id})`, rec: "Remind the team not to paste personal data", status: "Open" as const });

async function people() {
  const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
  const owen = await member("owen@northwind.example", "owner", "Owen Hart");
  const priya = await member("priya@northwind.example", "employee", "Priya Nair");
  const eli = await member("eli@northwind.example", "employee", "Eli Park");
  const ana = await member("ana@northwind.example", "analyst", "Ana Silva");
  const morgan = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  return { jordan, owen, priya, eli, ana, morgan };
}

describe("GAP-028: an issue's owner whose role cannot open Issues updates it from My Work", () => {
  it("My Work offers the owner path only to an owner whose role cannot open Issues, with what it needs and no member ids", async () => {
    const p = await people();
    await call("POST", "ws/issues", { title: "Patch the VPN gateway", sev: "Medium", ownerId: p.priya.id, due: day(5) }, p.ana.cookie);
    await call("POST", "ws/issues", { title: "Rotate service keys", sev: "Low", ownerId: p.ana.id, due: day(9) }, p.jordan.cookie);
    const a = await actionable(p.priya.cookie);
    expect(a.tasks.find((t) => t.id === "issue:R-61")).toMatchObject({ path: null, own: "issue:R-61" });
    expect(a.owned?.issues).toEqual([{ id: "R-61", title: "Patch the VPN gateway", sev: "Medium", status: "Open", dueDate: day(5), notes: [], closure: null }]);
    // an analyst opens Issues: the task opens the issue's page, and there is no owner path
    const b = await actionable(p.ana.cookie);
    expect(b.tasks.find((t) => t.id === "issue:R-62")).toMatchObject({ path: "/ws/issues/R-62" });
    expect(b.tasks.find((t) => t.id === "issue:R-62")?.own).toBeUndefined();
    expect(b.owned?.issues).toEqual([]);
  });

  it("adds progress notes (audited, shown on the issue), never on someone else's issue, and refuses an empty one", async () => {
    const p = await people();
    await call("POST", "ws/issues", { title: "Patch the VPN gateway", sev: "High", ownerId: p.priya.id, due: day(5) }, p.ana.cookie);
    expect((await call("POST", "ws/work/owned/issues/R-61/notes", { text: "Vendor patch downloaded; change window booked for Friday." }, p.priya.cookie)).status).toBe(200);
    expect(log("issue.progress.noted")).toEqual([`R-61: Vendor patch downloaded; change window booked for Friday.; ${VIA}`]);
    const a = await actionable(p.priya.cookie);
    expect(a.owned?.issues[0].notes).toEqual([{ at: expect.any(Number), by: "Priya Nair", text: "Vendor patch downloaded; change window booked for Friday." }]);
    expect(JSON.stringify(a.owned)).not.toContain(p.priya.id);
    // the people who open Issues see the notes on the issue
    const list = body<{ issues: { id: string; notes?: { by: string; text: string }[] }[] }>(await call("GET", "ws/data/issues", {}, p.ana.cookie)).issues;
    expect(list.find((x) => x.id === "R-61")?.notes).toEqual([expect.objectContaining({ by: "Priya Nair", text: "Vendor patch downloaded; change window booked for Friday." })]);
    expect(err(await call("POST", "ws/work/owned/issues/R-61/notes", { text: "   " }, p.priya.cookie))).toEqual([400, "Write the progress note."]);
    // another member's issue, or one that does not exist: the same answer, so nothing is learnt about it
    expect(err(await call("POST", "ws/work/owned/issues/R-61/notes", { text: "Not mine" }, p.eli.cookie))).toEqual([404, "Issue not found."]);
    expect(err(await call("POST", "ws/work/owned/issues/R-99/notes", { text: "Nothing here" }, p.eli.cookie))).toEqual([404, "Issue not found."]);
    expect(log("issue.progress.noted")).toHaveLength(1);
  });

  it("caps an issue at 100 progress notes", async () => {
    const p = await people();
    await call("POST", "ws/issues", { title: "Patch the VPN gateway", sev: "Low", ownerId: p.priya.id, due: day(5) }, p.ana.cookie);
    for (let n = 0; n < 100; n++) expect((await call("POST", "ws/work/owned/issues/R-61/notes", { text: `Step ${n}` }, p.priya.cookie)).status).toBe(200);
    expect(err(await call("POST", "ws/work/owned/issues/R-61/notes", { text: "One more" }, p.priya.cookie))).toEqual([400, "An issue can have at most 100 progress notes."]);
  });

  it("proposes closing a Medium issue; a colleague who can open Issues verifies it; the owner can withdraw only their own proposal", async () => {
    const p = await people();
    await call("POST", "ws/issues", { title: "Patch the VPN gateway", sev: "Medium", ownerId: p.priya.id, due: day(5) }, p.ana.cookie);
    expect(err(await call("POST", "ws/work/owned/issues/R-61/closure", { note: "Done" }, p.priya.cookie))).toEqual([400, "A description of the fix of at least 10 characters is required."]);
    const prop = await call("POST", "ws/work/owned/issues/R-61/closure", { note: "Patched to 9.4.2 and rescanned clean." }, p.priya.cookie);
    expect(prop.status).toBe(200);
    expect(log("issue.closure.proposed")).toEqual([expect.stringMatching(new RegExp(`^R-61 \\(Medium\\) .* by Priya Nair; ${VIA}$`))]);
    expect((await actionable(p.priya.cookie)).owned?.issues[0].closure).toEqual({ by: "Priya Nair", at: day(0), note: "Patched to 9.4.2 and rescanned clean.", mine: true });
    expect(err(await call("POST", "ws/work/owned/issues/R-61/closure", { note: "Patched again, rescanned clean." }, p.priya.cookie))).toEqual([400, "A closure is already awaiting verification."]);
    // withdrawn by the owner who proposed it, then proposed again
    expect((await call("POST", "ws/work/owned/issues/R-61/closure/withdraw", {}, p.priya.cookie)).status).toBe(200);
    expect(log("issue.closure.withdrawn")).toEqual([expect.stringMatching(new RegExp(`^R-61 .*; ${VIA}$`))]);
    expect((await call("POST", "ws/work/owned/issues/R-61/closure", { note: "Patched to 9.4.2 and rescanned clean." }, p.priya.cookie)).status).toBe(200);
    // the analyst who can open Issues verifies; the issue closes and leaves My Work
    expect((await call("POST", "ws/issues/R-61/closure/decision", { decision: "verify", note: "Rescan report reviewed, clean." }, p.ana.cookie)).status).toBe(200);
    expect(log("issue.closed.verified")).toEqual([expect.stringContaining("proposed by Priya Nair, verified by Ana Silva")]);
    expect(store.notices.filter((n) => n.userId === p.priya.id && /verified the fix/.test(n.text)).map((n) => [n.text, n.link])).toEqual([["Ana Silva verified the fix and closed issue R-61.", "/ws/work"]]); // the page their role opens
    const a = await actionable(p.priya.cookie);
    expect(a.tasks.some((t) => t.id === "issue:R-61")).toBe(false); expect(a.owned?.issues).toEqual([]);
    expect(err(await call("POST", "ws/work/owned/issues/R-61/notes", { text: "After closing" }, p.priya.cookie))).toEqual([400, "This issue is closed."]);
  });

  it("a rejected closure stays on the issue in My Work with who, when and the whole reason, until it is proposed again", async () => {
    const p = await people(); const long = "The rescan report covers the primary gateway only. Please rescan the standby gateway in the second site as well, attach the report to the change record, and propose the closure again when both are clean.";
    await call("POST", "ws/issues", { title: "Patch the VPN gateway", sev: "Medium", ownerId: p.priya.id, due: day(5) }, p.ana.cookie); const mine = async () => (await actionable(p.priya.cookie)).owned?.issues[0];
    const propose = async (who: { cookie: string }, path: string) => expect((await call("POST", path, { note: "Patched to 9.4.2 and rescanned clean." }, who.cookie)).status).toBe(200);
    await propose(p.priya, "ws/work/owned/issues/R-61/closure"); expect((await mine())?.rejected).toBeUndefined();
    expect((await call("POST", "ws/issues/R-61/closure/decision", { decision: "reject", note: long }, p.ana.cookie)).status).toBe(200);
    expect(await mine()).toMatchObject({ status: "Open", closure: null, rejected: { by: "Ana Silva", at: day(0), note: long } }); expect(JSON.stringify(await mine())).not.toContain(p.ana.id);
    expect(store.notices.filter((n) => n.userId === p.priya.id).at(-1)).toMatchObject({ link: "/ws/work", text: `Ana Silva rejected the closure of issue R-61: ${long.slice(0, 119)}… Open it to read the full reason.` });
    const inIssues = async () => body<{ issues: { rejected?: object }[] }>(await call("GET", "ws/data/issues", {}, p.jordan.cookie)).issues[0].rejected; expect(await inIssues()).toMatchObject({ note: long });
    await propose(p.priya, "ws/work/owned/issues/R-61/closure"); expect((await mine())?.rejected).toBeUndefined(); expect(await inIssues()).toBeUndefined();
    expect((await call("POST", "ws/issues/R-61/closure/decision", { decision: "reject", note: "Standby gateway missing" }, p.ana.cookie)).status).toBe(200);
    await call("POST", "ws/issues/R-61/status", { status: "Closed" }, p.jordan.cookie); expect(await inIssues()).toBeUndefined(); // a colleague closed it
    // someone whose role opens Issues is sent to the issue itself
    await call("POST", "ws/issues", { title: "Rotate service keys", sev: "High", ownerId: p.priya.id, due: day(9) }, p.jordan.cookie); await propose(p.ana, "ws/issues/R-62/closure");
    await call("POST", "ws/issues/R-62/closure/decision", { decision: "reject", note: "Two keys are left" }, p.jordan.cookie);
    expect(store.notices.filter((n) => n.userId === p.ana.id).at(-1)).toMatchObject({ link: "/ws/issues/R-62", text: "Jordan Avery rejected the closure of issue R-62: Two keys are left" });
  });

  it("cannot withdraw a closure someone else proposed, and the owner never verifies their own issue", async () => {
    const p = await people();
    await call("POST", "ws/issues", { title: "Patch the VPN gateway", sev: "High", ownerId: p.priya.id, due: day(5) }, p.ana.cookie);
    expect((await call("POST", "ws/issues/R-61/closure", { note: "Patched to 9.4.2 and rescanned clean." }, p.ana.cookie)).status).toBe(200);
    expect((await actionable(p.priya.cookie)).owned?.issues[0].closure).toMatchObject({ by: "Ana Silva", mine: false });
    expect(err(await call("POST", "ws/work/owned/issues/R-61/closure/withdraw", {}, p.priya.cookie))).toEqual([403, "Only the person who proposed the closure can withdraw it."]);
    expect((await call("POST", "ws/issues/R-61/closure/decision", { decision: "verify", note: "Looks fixed to me." }, p.priya.cookie)).status).toBe(403); // her role cannot open Issues
  });

  it("a role that opens Issues updates there; roles without My Work never reach the owner path", async () => {
    const p = await people();
    await call("POST", "ws/issues", { title: "Rotate service keys", sev: "Low", ownerId: p.ana.id, due: day(9) }, p.jordan.cookie);
    expect(err(await call("POST", "ws/work/owned/issues/R-61/notes", { text: "Keys rotated in staging." }, p.ana.cookie))).toEqual([403, "You can open Issues: update it there."]);
    expect(err(await call("POST", "ws/work/owned/issues/R-61/closure", { note: "Keys rotated everywhere now." }, p.ana.cookie))).toEqual([403, "You can open Issues: update it there."]);
    expect(err(await call("POST", "ws/work/owned/issues/R-61/notes", { text: "Hello" }, p.morgan.cookie))).toEqual([403, "Not permitted."]);
    expect(log("issue.progress.noted")).toEqual([]);
  });
});

describe("GAP-028: a treatment action's owner whose role cannot open Risk updates it from My Work", () => {
  async function withAction() {
    const p = await people();
    await call("POST", "ws/risks", { title: "VPN exposure", ownerId: p.owen.id }, p.ana.cookie);
    expect((await call("POST", "ws/risks/RK-01/actions", { text: "Apply the vendor patch", ownerId: p.priya.id, due: day(3) }, p.ana.cookie)).status).toBeLessThan(300);
    return p;
  }
  const risk = async (cookie: string) => body<{ risks: { id: string; lastEditedById?: string; history: { a: string; by: string }[]; actions: { done: boolean; notes?: { text: string }[] }[] }[] }>(await call("GET", "ws/data/risk", {}, cookie)).risks.find((r) => r.id === "RK-01")!;

  it("adds progress notes (on the action, in the risk's history and the audit log) and marks it done without becoming the last editor", async () => {
    const p = await withAction();
    const a = await actionable(p.priya.cookie);
    expect(a.tasks.find((t) => t.kind === "action")).toMatchObject({ path: null, own: "action:RK-01:0" });
    expect(a.owned?.actions).toEqual([{ riskId: "RK-01", n: 0, text: "Apply the vendor patch", due: day(3), notes: [] }]);
    expect((await call("POST", "ws/work/owned/actions/RK-01/0/notes", { text: "Patch staged on the standby gateway." }, p.priya.cookie)).status).toBe(200);
    expect(log("risk.action.noted")).toEqual([`RK-01: Apply the vendor patch: Patch staged on the standby gateway.; ${VIA}`]);
    const before = await risk(p.ana.cookie);
    expect(before.actions[0].notes).toEqual([expect.objectContaining({ text: "Patch staged on the standby gateway." })]);
    expect(before.history.at(-1)).toMatchObject({ by: "Priya Nair", a: "Progress on \"Apply the vendor patch\": Patch staged on the standby gateway." });
    expect((await call("POST", "ws/work/owned/actions/RK-01/0/done", {}, p.priya.cookie)).status).toBe(200);
    expect(log("risk.action.done")).toEqual([`RK-01: Apply the vendor patch; ${VIA}`]);
    const after = await risk(p.ana.cookie);
    expect(after.actions[0].done).toBe(true);
    expect(after.lastEditedById).toBe(before.lastEditedById); // the analyst stays the last editor; the owner never becomes one
    expect(after.lastEditedById).not.toBe(p.priya.id);
    expect((await actionable(p.priya.cookie)).owned?.actions).toEqual([]);
    // one way: done again, or a note on a done action, is refused; reopening stays with the roles that open Risk
    expect(err(await call("POST", "ws/work/owned/actions/RK-01/0/done", {}, p.priya.cookie))).toEqual([400, "This action is already done."]);
    expect(err(await call("POST", "ws/work/owned/actions/RK-01/0/notes", { text: "More" }, p.priya.cookie))).toEqual([400, "This action is already done."]);
  });

  it("refuses someone else's action, a missing one, a cancelled one, and a role that opens Risk", async () => {
    const p = await withAction();
    expect(err(await call("POST", "ws/work/owned/actions/RK-01/0/done", {}, p.eli.cookie))).toEqual([404, "Action not found."]);
    expect(err(await call("POST", "ws/work/owned/actions/RK-01/7/done", {}, p.priya.cookie))).toEqual([404, "Action not found."]);
    expect(err(await call("POST", "ws/work/owned/actions/RK-09/0/done", {}, p.priya.cookie))).toEqual([404, "Action not found."]);
    expect(err(await call("POST", "ws/work/owned/actions/RK-01/0/done", {}, p.ana.cookie))).toEqual([403, "You can open Risk: update it there."]);
    expect((await call("POST", "ws/risks/RK-01/actions/0/cancel", { reason: "Replaced by a network redesign" }, p.ana.cookie)).status).toBe(200);
    expect(err(await call("POST", "ws/work/owned/actions/RK-01/0/notes", { text: "Still working on it" }, p.priya.cookie))).toEqual([400, "This action was cancelled."]);
    expect(log("risk.action.done")).toEqual([]); expect(log("risk.action.noted")).toEqual([]);
  });
});

describe("GAP-045: an AI system's owner whose role cannot open AI governance updates it from My Work", () => {
  async function withSystem() {
    const p = await people();
    expect((await call("POST", "ws/ai/systems", { name: "Ticket triage model", purpose: "Routes support tickets", ownerId: p.priya.id }, p.jordan.cookie)).status).toBe(200);
    await onSystem("AI-01", (a) => { a.signals.push(signal("SG-1", "Alert"), signal("SG-2", "Review"), signal("SG-3", "Info")); });
    return p;
  }

  it("only a member whose role opens AI governance or My Work owns an AI system", async () => {
    const p = await people();
    expect(err(await call("POST", "ws/ai/systems", { name: "Fraud scoring", ownerId: p.morgan.id }, p.jordan.cookie))).toEqual([400, "Choose a member whose role can work on this."]);
    expect((await call("POST", "ws/ai/systems", { name: "Fraud scoring", ownerId: p.eli.id }, p.jordan.cookie)).status).toBe(200);
    expect(err(await call("POST", "ws/ai/systems/AI-01/owner", { ownerId: p.morgan.id }, p.jordan.cookie))).toEqual([400, "Choose a member whose role can work on this."]);
    expect((await call("POST", "ws/ai/systems/AI-01/owner", { ownerId: p.ana.id }, p.jordan.cookie)).status).toBe(200);
  });

  it("My Work lists the system and a task to triage its open signals, only for an owner whose role cannot open AI governance", async () => {
    const p = await withSystem();
    const a = await actionable(p.priya.cookie);
    expect(a.tasks.find((t) => t.kind === "ai-signal")).toMatchObject({ id: "ai-signal:AI-01", title: "Triage 3 signals: AI-01 Ticket triage model", path: null, sev: "High", own: "ai:AI-01", decision: false });
    expect(a.owned?.ai).toEqual([{ id: "AI-01", name: "Ticket triage model", purpose: "Routes support tickets", basis: "Pending assessment", status: "In review",
      signals: ["SG-1", "SG-2", "SG-3"].map((id, n) => ({ id, at: clock, sev: ["Alert", "Review", "Info"][n], source: "PII blocker", text: `A question named a person (${id})`, rec: "Remind the team not to paste personal data" })) }]);
    // an owner-role member opens AI governance: no task and no owner path, even for a system they own
    expect((await call("POST", "ws/ai/systems/AI-01/owner", { ownerId: p.owen.id }, p.jordan.cookie)).status).toBe(200);
    const b = await actionable(p.owen.cookie);
    expect(b.tasks.some((t) => t.kind === "ai-signal")).toBe(false); expect(b.owned?.ai).toEqual([]);
    expect(err(await call("POST", "ws/work/owned/ai/AI-01", { name: "Renamed" }, p.owen.cookie))).toEqual([403, "You can open AI governance: update it there."]);
    expect((await actionable(p.priya.cookie)).owned?.ai).toEqual([]);
  });

  it("edits the description and triages: a risk and an issue owned by them, a dismissal with a reason; each once, all audited", async () => {
    const p = await withSystem();
    expect((await call("POST", "ws/work/owned/ai/AI-01", { name: "Ticket triage model v2", purpose: "Routes and tags support tickets", basis: "Legitimate interest" }, p.priya.cookie)).status).toBe(200);
    expect(log("ai.updated")).toEqual([`AI-01 Ticket triage model → Ticket triage model v2; ${VIA}`]);
    expect((await actionable(p.priya.cookie)).owned?.ai[0]).toMatchObject({ name: "Ticket triage model v2", purpose: "Routes and tags support tickets", basis: "Legitimate interest" });
    const r = await call("POST", "ws/work/owned/ai/AI-01/signals/SG-1/risk", {}, p.priya.cookie);
    expect(r.status).toBe(200); const riskId = body<{ ref: string }>(r).ref;
    const i = await call("POST", "ws/work/owned/ai/AI-01/signals/SG-2/issue", {}, p.priya.cookie);
    expect(i.status).toBe(200); const issueId = body<{ ref: string }>(i).ref;
    expect(err(await call("POST", "ws/work/owned/ai/AI-01/signals/SG-3/dismiss", { reason: "dup" }, p.priya.cookie))).toEqual([400, "Give a reason of at least 10 characters."]);
    expect((await call("POST", "ws/work/owned/ai/AI-01/signals/SG-3/dismiss", { reason: "Test question from the training session" }, p.priya.cookie)).status).toBe(200);
    expect(err(await call("POST", "ws/work/owned/ai/AI-01/signals/SG-3/issue", {}, p.priya.cookie))).toEqual([400, "This signal was already triaged."]);
    expect(log("ai.signal.risk_raised")).toEqual([`AI-01 Ticket triage model v2: SG-1 → ${riskId}; ${VIA}`]);
    expect(log("ai.signal.issue_raised")).toEqual([`AI-01 Ticket triage model v2: SG-2 → ${issueId}; ${VIA}`]);
    expect(log("ai.signal.dismissed")).toEqual([`AI-01 Ticket triage model v2: SG-3: Test question from the training session; ${VIA}`]);
    // what was raised is theirs: the issue is on their My Work with the owner path, the risk is in the register with them as owner
    const a = await actionable(p.priya.cookie);
    expect(a.tasks.some((t) => t.kind === "ai-signal")).toBe(false);
    expect(a.owned?.issues.map((x) => [x.id, x.sev])).toEqual([[issueId, "Medium"]]);
    const risks = body<{ risks: { id: string; ownerId: string }[] }>(await call("GET", "ws/data/risk", {}, p.ana.cookie)).risks;
    expect(risks.find((x) => x.id === riskId)?.ownerId).toBe(p.priya.id);
  });

  it("changes only the fields that are sent, and refuses one that somebody else changed since the owner started", async () => {
    const p = await withSystem(); const now = async () => { const x = (await actionable(p.priya.cookie)).owned!.ai[0]; return [x.name, x.purpose, x.basis]; };
    const own = (b: Record<string, unknown>) => call("POST", "ws/work/owned/ai/AI-01", b, p.priya.cookie);
    expect((await call("POST", "ws/ai/systems/AI-01", { name: "Ticket triage model", purpose: "Routes and tags support tickets", basis: "Pending assessment" }, p.jordan.cookie)).status).toBe(200);
    expect((await own({ basis: "Contract", was: { basis: "Pending assessment" } })).status).toBe(200);
    expect(await now()).toEqual(["Ticket triage model", "Routes and tags support tickets", "Contract"]);
    expect(err(await own({ name: "Mine", purpose: "Routes tickets", was: { name: "Ticket triage model", purpose: "Routes support tickets" } }))).toEqual([409, STALE_COPY]);
    expect(await now()).toEqual(["Ticket triage model", "Routes and tags support tickets", "Contract"]); expect(log("ai.updated")).toHaveLength(2);
    expect((await own({ purpose: "", was: { purpose: "Routes and tags support tickets" } })).status).toBe(200); expect((await now())[1]).toBe("");
  });

  it("refuses another member, an archived system and an analyst-owned system's non-owner; the module refuses a signal when its owner cannot work on it", async () => {
    const p = await withSystem();
    expect(err(await call("POST", "ws/work/owned/ai/AI-01", { name: "Mine now" }, p.eli.cookie))).toEqual([404, "AI system not found."]);
    expect(err(await call("POST", "ws/work/owned/ai/AI-09/signals/SG-1/dismiss", { reason: "Nothing to see here" }, p.priya.cookie))).toEqual([404, "AI system not found."]);
    // the owner has left the company: the module cannot raise a risk or an issue on them; dismissing still works
    await onSystem("AI-01", (a) => { a.ownerId = "former-member"; a.owner = "Former Member"; });
    expect(err(await call("POST", "ws/ai/systems/AI-01/signals/SG-1/risk", {}, p.jordan.cookie))).toEqual([403, "The system's owner cannot work on this: change the system's owner first."]);
    expect(err(await call("POST", "ws/ai/systems/AI-01/signals/SG-2/issue", {}, p.jordan.cookie))).toEqual([403, "The system's owner cannot work on this: change the system's owner first."]);
    expect((await call("POST", "ws/ai/systems/AI-01/signals/SG-3/dismiss", { reason: "Test question from the training session" }, p.jordan.cookie)).status).toBe(200);
    // archived: read-only, and no longer on My Work
    await onSystem("AI-01", (a) => { a.ownerId = p.priya.id; a.owner = "Priya Nair"; a.status = "Archived"; });
    expect(err(await call("POST", "ws/work/owned/ai/AI-01/signals/SG-1/dismiss", { reason: "Nothing to see here" }, p.priya.cookie))).toEqual([403, "This AI system is archived and read-only."]);
    expect((await actionable(p.priya.cookie)).owned?.ai).toEqual([]);
    expect(log("ai.signal.risk_raised")).toEqual([]); expect(log("ai.signal.issue_raised")).toEqual([]);
  });

  it("an analyst who owns a system (their role opens My Work, not AI governance) uses the owner path too", async () => {
    const p = await withSystem();
    expect((await call("POST", "ws/ai/systems/AI-01/owner", { ownerId: p.ana.id }, p.jordan.cookie)).status).toBe(200);
    expect((await actionable(p.ana.cookie)).tasks.find((t) => t.kind === "ai-signal")).toMatchObject({ own: "ai:AI-01" });
    expect((await call("POST", "ws/work/owned/ai/AI-01/signals/SG-1/risk", {}, p.ana.cookie)).status).toBe(200);
  });
});
