import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, WS_LIST_LIMIT, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { visitorKey } from "@/server/ws/trust";
import { newKeyPair, type NetRequest, type NetResponse } from "@/server/integrations/net";
import { exportFilterKey, type ExportFlag } from "@/lib/exportFlags";
import type { AiAsk } from "@/server/claude";
import type { Mailer, MailMessage } from "@/server/mail";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* Paging: the checks that still read a kind with the store's list (the oldest 5,000 records) now read every record with the targeted reads
   (find, exists, count, scan). Each test fills a kind past the limit with older records and makes the record that matters the newest (record
   #5,001), then checks the rule through `handle`, as /api runs it: the PII blocker's contractor names (privacy), the AI register's hold on the
   AI Assistant (its built-in record: registered once, signals, archived or blocked), what an agent's trigger reads and the weekly posture
   figures, what an integration's discovery already knows and its runs kept, an export's "allow once" and its expiry, a Trust Center viewer's
   account, and an open incident. Synthetic people, companies, addresses and values only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const DAY = 86_400_000; const HOUR = 3600_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>(); const asked: AiAsk[] = []; const sent: MailMessage[] = [];
const KEY = newKeyPair().privateKeyPem; // made at run time for the stand-in GitHub App
const calls: { url: string; init?: NetRequest }[] = [];
const routes: { re: RegExp; method?: string; res: (url: string, init?: NetRequest) => NetResponse }[] = [];
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); asked.length = 0; sent.length = 0; calls.length = 0; routes.length = 0;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); plat.ws = ws; ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock, mail: MAIL,
    ai: { model: "test-model", ask: async (a) => { asked.push(a); return { text: "Draft: two items need attention.", inputTokens: 120, outputTokens: 30, model: "test-model" }; } },
    net: async (url: string, init?: NetRequest) => { calls.push({ url, init }); const r = routes.find((x) => x.re.test(url) && (!x.method || x.method === (init?.method ?? "GET"))); return r ? r.res(url, init) : { status: 404, headers: {}, text: "{}" }; },
    intEnv: { github: { appId: "12345", privateKey: KEY, slug: "selvara-test", clientId: "Iv1.test", clientSecret: "gh-secret" } } };
});
afterEach(() => { vi.restoreAllMocks(); });
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, cookies: Record<string, string> = {}): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : cookies,
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
type Who = { id: string; name: string; email: string; cookie: string };
async function login(w: Omit<Who, "cookie">): Promise<Who> {
  const st = await call("POST", "auth/sign-in", { email: w.email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(w.email) });
  return { ...w, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
async function member(email: string, role: string, name: string): Promise<Who> {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return login({ id, name, email });
}
async function team() {
  return { jordan: await member("jordan@acme.example", "admin", "Jordan Avery"), casey: await member("casey@acme.example", "admin", "Casey Morgan"), owen: await member("owen@acme.example", "owner", "Owen Hart") };
}
type Team = Awaited<ReturnType<typeof team>>;
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const row = (kind: string, id: string) => ws.rows.get(`${ACME}\u0000${kind}\u0000${id}`);
const dataOf = <T,>(kind: string, id: string) => row(kind, id)!.data as T;
const rowsOf = <T,>(kind: string) => [...ws.rows.values()].filter((r) => r.tenantId === ACME && r.kind === kind && !(r as { deleted?: unknown }).deleted).map((r) => ({ id: r.id, data: r.data as T }));
/** Seeds `n` records of `kind` straight into the stand-in, all older than anything the test does next (so they fill the list's limit). */
function fill(kind: string, n: number, make: (i: number) => Record<string, unknown>, prefix = "OLD") {
  const base = clock - 365 * DAY;
  for (let i = 1; i <= n; i++) { const id = `${prefix}-${i}`; ws.rows.set(`${ACME}\u0000${kind}\u0000${id}`, { tenantId: ACME, kind, id, data: { id, ...make(i) }, version: 1, created: base + i }); }
}
/** One record, created now: the newest of its kind (the one past the list's limit). */
function newest(kind: string, id: string, data: Record<string, unknown>) { clock += 1; ws.rows.set(`${ACME}\u0000${kind}\u0000${id}`, { tenantId: ACME, kind, id, data: { id, ...data }, version: 1, created: clock }); }
const sys = (): Actor => ({ id: "", name: "Test", role: "admin", tenantId: ACME, ip: "198.51.100.7" });
const listed = async (kind: string) => (await ws.tx(sys(), clock, (t) => t.list(kind))).map((x) => x.id);
const four = (who: Who, id: string, decision = "approve", reason = "Checked the request carefully") => call("POST", `ws/four-eyes/${id}/${decision}`, { reason }, who.cookie);

/* ---------------- the AI Assistant ---------------- */
type Ap = { id: string; kind: string; status: string; subject?: string };
const adata = async (who: Who) => body<{ approvals: Ap[]; runs: { id: string; decision: string; change: string }[] }>(await call("GET", "ws/data/assistant", {}, who.cookie));
const pending = async (who: Who, kind: string, subject?: string) => (await adata(who)).approvals.find((a) => a.kind === kind && a.status === "Pending" && (!subject || a.subject === subject))!;
async function turnAiOn(t: Team) {
  expect((await call("POST", "ws/assistant/ai", { on: true }, t.jordan.cookie)).status).toBe(200);
  expect((await four(t.casey, (await pending(t.casey, "ai.enable")).id)).status).toBe(200);
}
const ask = (who: Who, question: string) => call("POST", "ws/assistant/ask", { question }, who.cookie);
/** An AI system as the register holds one (not the built-in assistant). */
const aiSystem = (i: number) => ({
  name: `Model ${i}`, purpose: "Summarises tickets", tier: "Low", status: "Approved", owner: "Jordan Avery", ownerId: "someone", basis: "Legitimate interest", added: "2026-01-01", lastReview: "", nextReview: "",
  surface: "Helpdesk", model: "Model", provider: "Provider", dataReached: "Tickets", autonomy: "Suggests only", users: "Support", tools: "None", discovered: "Registered", guardrail: "Standard", euClass: "Minimal risk", euRationale: "",
  euState: { state: "Not classified", draftBy: "", draftById: "", by: "", byId: "", at: "" }, fria: { review: "Not started" }, friaVersions: [], bias: { status: "Due", last: "", result: "", by: "" }, oversight: [], signals: [],
  registeredBy: "Jordan Avery", registeredById: "someone",
});
const builtins = () => rowsOf<{ builtin?: string; status: string; guardrail: string; signals: { source: string }[] }>("ai-system").filter((x) => x.data.builtin === "assistant");

describe("paging: the PII blocker's names (privacy)", () => {
  it("a contractor past the first 5,000, with the shortest name of all, is a name the blocker finds: blocked by default, masked when the company masks", async () => {
    const t = await team();
    // the newest contractor has the shortest name: the blocker held only the 2,000 longest names before; now every name up to NAMES_MAX (lib/pii.ts)
    fill("contractor", WS_LIST_LIMIT, (i) => ({ name: `Temp Worker${i}`, role: "Contractor", dept: "Operations", contractor: true, addedBy: "Jordan Avery", addedAt: clock - 300 * DAY }));
    newest("contractor", "CT-NEW", { name: "Ana Li", role: "Contractor", dept: "Security", contractor: true, addedBy: "Jordan Avery", addedAt: clock });
    expect(await listed("contractor")).not.toContain("CT-NEW"); // the list stops at the oldest 5,000
    await turnAiOn(t);
    const r = body<{ blocked: boolean; findings: { kind: string; where: string }[] }>(await ask(t.jordan, "Draft a reminder for Ana Li about the access review"));
    expect(r.blocked).toBe(true); expect(r.findings).toEqual([{ kind: "person's name", where: "your question", count: 1 }]);
    expect(asked).toHaveLength(0); // nothing left
    await call("POST", "ws/assistant/pii-mode", { mode: "mask" }, t.jordan.cookie);
    expect((await four(t.casey, (await pending(t.casey, "ai.mask")).id)).status).toBe(200);
    expect(body<{ blocked: boolean }>(await ask(t.jordan, "Draft a reminder for Ana Li about the access review")).blocked).toBe(false);
    const out = JSON.stringify(asked.at(-1)!.messages); expect(out).toContain("[PERSON]"); expect(out).not.toContain("Ana Li");
  }, 60_000);
});

describe("paging: the AI register governs the AI Assistant past the first 5,000 AI systems", () => {
  it("registered once, signals recorded, a clean request answered; blocked or archived stops it; turned on again, it is registered anew", async () => {
    const t = await team();
    fill("ai-system", WS_LIST_LIMIT, aiSystem);
    await turnAiOn(t); // the assistant's record is the newest AI system (#5,001)
    expect(builtins()).toHaveLength(1); expect(await listed("ai-system")).not.toContain(builtins()[0].id);
    const clean = await ask(t.jordan, "Summarise what good access reviews look like");
    expect(clean.status).toBe(200); expect(body<{ blocked: boolean }>(clean).blocked).toBe(false); expect(asked).toHaveLength(1);
    // a blocked request is a signal on the assistant's record
    expect(body<{ blocked: boolean }>(await ask(t.jordan, "Email owen.hart@acme.example about it")).blocked).toBe(true);
    expect(builtins()[0].data.signals[0]).toMatchObject({ source: "PII blocker" });
    // turned off and on again: still one record, not a second
    expect((await call("POST", "ws/assistant/ai", { on: false }, t.casey.cookie)).status).toBe(200);
    await turnAiOn(t); expect(builtins()).toHaveLength(1);
    // the register stops it: a Blocked guardrail, then archived
    const id = builtins()[0].id; dataOf<{ guardrail: string }>("ai-system", id).guardrail = "Blocked";
    const blocked = await ask(t.jordan, "Summarise what good access reviews look like");
    expect(blocked.status).toBe(403); expect(body<{ error: string }>(blocked).error).toMatch(/blocked in the AI register/);
    dataOf<{ guardrail: string }>("ai-system", id).guardrail = "Standard"; dataOf<{ status: string }>("ai-system", id).status = "Archived";
    const archived = await ask(t.jordan, "Summarise what good access reviews look like");
    expect(archived.status).toBe(403); expect(body<{ error: string }>(archived).error).toMatch(/archived in the AI register\. Turn AI off and on again/);
    // as the refusal says: off and on again registers it anew, and the new record governs (the archived one stays, for the trail)
    expect((await call("POST", "ws/assistant/ai", { on: false }, t.casey.cookie)).status).toBe(200);
    await turnAiOn(t);
    expect(builtins().map((x) => x.data.status)).toEqual(["Archived", "In review"]);
    expect((await ask(t.jordan, "Summarise what good access reviews look like")).status).toBe(200);
  }, 60_000);
});

describe("paging: what an agent reads past the first 5,000 records of a kind", () => {
  it("each trigger finds the newest matching record, and the weekly posture figures count every record", async () => {
    const t = await team(); await turnAiOn(t);
    await call("POST", "ws/assistant/mcp/workspace-read/toggle", {}, t.jordan.cookie);
    expect((await four(t.casey, (await pending(t.casey, "assistant.mcp.grant")).id)).status).toBe(200);
    const agent = async (trigger: string) => {
      const a = body<{ id: string }>(await call("POST", "ws/assistant/agents", { name: `${trigger} agent`, trigger, runsAs: "Read-only" }, t.jordan.cookie));
      expect((await four(t.casey, (await pending(t.casey, "assistant.agent.enable", a.id)).id)).status).toBe(200);
      return a.id;
    };
    fill("control", WS_LIST_LIMIT, (i) => ({ title: `Control ${i}`, domain: "Operations", owner: "Owen Hart", ownerId: t.owen.id, status: "Pass", map: {} }));
    newest("control", "CTL-NEW", { title: "Quarterly firewall rule review", domain: "Network", owner: "Owen Hart", ownerId: t.owen.id, status: "Fail", map: {} });
    fill("risk", WS_LIST_LIMIT, (i) => ({ title: `Risk ${i}`, status: "Closed", rl: 5, ri: 5, ownerId: t.owen.id }));
    newest("risk", "RK-NEW", { title: "Legacy VPN without MFA", status: "Open", rl: 4, ri: 4, ownerId: t.owen.id });
    fill("evidence", WS_LIST_LIMIT, (i) => ({ name: `Evidence ${i}`, updated: "2026-01-01", review: { status: "Accepted" }, byId: t.owen.id }));
    newest("evidence", "EV-NEW", { name: "Backup restore test", updated: "2026-01-01", review: { status: "Pending review" }, byId: t.owen.id });
    fill("questionnaire", WS_LIST_LIMIT, (i) => ({ qid: `Q-${i}`, name: `Questionnaire ${i}`, status: "Submitted", authorId: t.owen.id }));
    newest("questionnaire", "Q-NEW", { qid: "Q-NEW", name: "Vendor security review", status: "Not started", authorId: t.owen.id });
    fill("issue", WS_LIST_LIMIT, (i) => ({ title: `Issue ${i}`, status: "Closed", ownerId: t.owen.id }));
    newest("issue", "ISS-NEW", { title: "MFA not enforced on the VPN", status: "Open", ownerId: t.owen.id });
    for (const k of ["control", "risk", "evidence", "questionnaire", "issue"]) expect((await listed(k)).some((x) => x.endsWith("-NEW"))).toBe(false); // the list stops at the oldest 5,000
    const runOf = async (trigger: string) => {
      const id = await agent(trigger); const before = asked.length;
      const r = await call("POST", `ws/assistant/agents/${id}/run`, {}, t.jordan.cookie); expect(r.status).toBe(200);
      expect(body<{ nothing?: boolean }>(r).nothing).toBeUndefined(); expect(asked).toHaveLength(before + 1);
      return asked.at(-1)!.messages.at(-1)!.content;
    };
    expect(await runOf("Control fails")).toContain('CTL-NEW: {"title":"Quarterly firewall rule review"');
    expect(await runOf("Risk updated")).toContain('RK-NEW: {"title":"Legacy VPN without MFA"');
    expect(await runOf("Evidence overdue")).toContain('EV-NEW: {"name":"Backup restore test"');
    expect(await runOf("On new questionnaire")).toContain('Q-NEW: {"name":"Vendor security review"');
    expect(await runOf("On schedule (weekly)")).toContain('Posture figures: {"controls":5001,"controlsFailing":1,"openRisks":1,"highRisks":1,"openIssues":1,"evidenceAwaitingReview":1}');
  }, 120_000);
});

/* ---------------- integrations ---------------- */
const J = (status: number, b: unknown): NetResponse => ({ status, headers: {}, text: JSON.stringify(b) });
const on = (re: RegExp, res: NetResponse, method?: string) => routes.push({ re, method, res: () => res });
function github() {
  on(/github\.com\/login\/oauth\/access_token/, J(200, { access_token: "gho_user" }), "POST");
  on(/api\.github\.com\/user\/installations/, J(200, { installations: [{ id: 777, app_id: 12345, account: { login: "acme-test", type: "Organization" } }] }));
  on(/api\.github\.com\/app\/installations\/777$/, J(200, { account: { login: "acme-test", type: "Organization" }, permissions: {} }));
  on(/\/app\/installations\/777\/access_tokens$/, J(201, { token: "ghs_test" }), "POST");
  on(/\/installation\/repositories/, J(200, { repositories: [{ name: "api", default_branch: "main", archived: false, owner: { login: "acme-test" } }] }));
  on(/\/orgs\/acme-test$/, J(200, { two_factor_requirement_enabled: true }));
  on(/\/orgs\/acme-test\/members\?filter=2fa_disabled/, J(200, []));
  on(/\/orgs\/acme-test\/members\?role=admin/, J(200, [{ login: "dev-one" }]));
  on(/\/orgs\/acme-test\/members\?per_page/, J(200, [{ login: "dev-one" }]));
  on(/\/orgs\/acme-test\/installations/, J(200, { installations: [{ app_slug: "copilot-reviewer" }, { app_slug: "tabnine-helper" }, { app_slug: "renovate" }] }));
  on(/dependabot\/alerts/, J(200, [])); on(/secret-scanning\/alerts/, J(200, []));
  on(/repos\/acme-test\/api\/branches\/main\/protection/, J(200, {}));
}
async function connectGithub(t: Team) {
  const id = body<{ id: string }>(await call("POST", "ws/integrations/github/start", {}, t.jordan.cookie)).id;
  const conns = body<{ connections: { id: string; verify?: { url: string } }[] }>(await call("GET", "ws/data/integrations", {}, t.jordan.cookie)).connections;
  const url = conns.find((x) => x.id === id)!.verify!.url;
  expect((await call("POST", "ws/integrations/callback", { code: "test-code", state: new URL(url).searchParams.get("state") }, t.jordan.cookie)).status).toBe(200);
  expect((await call("POST", `ws/integrations/${id}/connect`, { fields: { installationId: "777" } }, t.jordan.cookie)).status).toBe(200);
  const ap = body<{ approvals: Ap[] }>(await call("GET", "ws/data/integrations", {}, t.casey.cookie)).approvals.find((a) => a.status === "Pending")!;
  expect((await four(t.casey, ap.id)).status).toBe(200);
  return id;
}

describe("paging: an integration's sync past the first 5,000 records of a kind", () => {
  it("discovery knows the AI applications and vendors past the first 5,000, and keeps exactly the newest 200 of every run", async () => {
    const t = await team(); github(); const id = await connectGithub(t);
    fill("ai-shadow", WS_LIST_LIMIT, (i) => ({ name: `Tool ${i}`, found: "Okta (Okta)", where: "Single sign-on or authorised app", data: "People's accounts", risk: "Unregistered AI" }));
    newest("ai-shadow", "SH-NEW", { name: "Copilot-Reviewer", found: "GitHub (Organisation acme-test)", where: "GitHub App on the organisation", data: "People's accounts", risk: "Unregistered AI" });
    fill("ai-system", WS_LIST_LIMIT, aiSystem);
    newest("ai-system", "AI-NEW", { ...aiSystem(0), name: "tabnine-helper" });
    fill("vendor", WS_LIST_LIMIT, (i) => ({ name: `Supplier ${i}`, apps: [] }));
    newest("vendor", "V-NEW", { name: "Renovate", apps: [] });
    const runBase = clock - 300 * DAY;
    fill("integration-run", WS_LIST_LIMIT + 100, (i) => ({ conn: id, at: runBase + i, by: "System", ok: true, pass: 1, fail: 0, needs: 0, counts: {} }), "SYNC-OLD");
    for (const k of ["ai-shadow", "ai-system", "vendor"]) expect((await listed(k)).some((x) => x.endsWith("-NEW"))).toBe(false); // the list stops at the oldest 5,000
    expect((await call("POST", `ws/integrations/${id}/sync`, {}, t.jordan.cookie)).status).toBe(200);
    expect(rowsOf("ai-shadow")).toHaveLength(WS_LIST_LIMIT + 1); expect(log("ai.shadow.discovered")).toHaveLength(0); // both already known: nothing added
    expect(dataOf<{ apps: { name: string; source: string }[] }>("vendor", "V-NEW").apps).toEqual([{ name: "renovate", users: "—", sanctioned: false, source: id }]);
    const runs = rowsOf<{ at: number }>("integration-run"); expect(runs).toHaveLength(200);
    expect(runs.map((x) => x.id)).toContain("SYNC-1"); // this sync's run is one of them
    expect(Math.min(...runs.map((x) => x.data.at))).toBe(runBase + WS_LIST_LIMIT + 100 - 198); // and the 199 newest before it
  }, 120_000);
});

/* ---------------- exports ---------------- */
const SECRET = ["sk", "live", "Q1w2E3r4T5y6U7i8"].join("_"); // a synthetic secret-shaped value, built at run time
const exp = (who: Who) => call("POST", "ws/exports/commitments", {}, who.cookie);
const flagOf = (id: string) => dataOf<ExportFlag>("export-flag", id);

describe("paging: an export's \"allow once\" past the first 5,000 flags", () => {
  it("the allowance is found and used, and one not used within 24 hours expires", async () => {
    const t = await team();
    expect((await call("POST", "ws/commitments", { name: "Payments processor", detail: `Rotate key ${SECRET} yearly` }, t.jordan.cookie)).status).toBe(200);
    fill("export-flag", WS_LIST_LIMIT, (i) => ({ requesterId: "former-staff", requesterName: "Former Staff", dataset: "commitments", datasetLabel: "Commitments", filter: {}, filterKey: exportFilterKey({}),
      count: 1, locations: [], createdAt: clock - 300 * DAY + i, status: "Refused" }), "EXF-OLD");
    expect(body<{ flag: { id: string } }>(await exp(t.owen)).flag.id).toBe("EXF-001"); // flagged: the newest flag (#5,001)
    expect(await listed("export-flag")).not.toContain("EXF-001");
    expect((await call("POST", "ws/export-flags/EXF-001/allow", { note: "Needed for the vendor audit" }, t.jordan.cookie)).status).toBe(200);
    clock += HOUR; const owen = await login(t.owen);
    const r = await exp(owen); expect(r.status).toBe(200); expect(new TextDecoder().decode(r.bytes!)).toContain(SECRET);
    expect(flagOf("EXF-001")).toMatchObject({ status: "Used", usedAt: clock });
    const again = await exp(owen); expect(again.status).toBe(403); const id = body<{ flag: { id: string } }>(again).flag.id;
    expect((await call("POST", `ws/export-flags/${id}/allow`, {}, (await login(t.casey)).cookie)).status).toBe(200);
    clock += 25 * HOUR; const late = await exp(await login(t.owen)); expect(late.status).toBe(403);
    expect(flagOf(id).status).toBe("Expired"); expect(log("export.secret.expired").at(-1)).toMatchObject({ actor: "System", recordId: id });
  }, 60_000);
});

/* ---------------- Trust Center ---------------- */
async function publicPage() {
  await ws.tx(sys(), clock, (t) => t.insert("trust-settings", "settings", { chatbot: true, blocked: [], unblocked: {}, publicPage: { on: true, name: "Acme Test Co", ref: "acme-eu", since: "2027-01-01", by: "Jordan Avery" } }));
}
const VCOOKIE_RE = /^([^=]+)=([^;]*)/;
async function visitor(email: string) {
  await call("POST", "trust-public/acme-eu/code", { email });
  const v = await call("POST", "trust-public/acme-eu/verify", { email, code: /is (\d{6})/.exec(sent[sent.length - 1].text)![1] });
  const m = VCOOKIE_RE.exec(v.cookies![0])!; return { [m[1]]: m[2] };
}

describe("paging: a Trust Center viewer's account past the first 5,000 accounts", () => {
  it("the visitor's own account is found: they accept the NDA for themselves", async () => {
    await member("jordan@acme.example", "admin", "Jordan Avery"); await publicPage();
    fill("trust-account", WS_LIST_LIMIT, (i) => ({ company: `Customer ${i}`, domain: `customer${i}.example`, nda: "Pending", viewers: [`buyer@customer${i}.example`],
      people: [{ key: `e:${String(i).padStart(40, "0")}`, email: `buyer@customer${i}.example`, access: [] }], access: [], status: "Active" }));
    newest("trust-account", "TA-NEW", { company: "Buyer", domain: "buyer.example", nda: "Pending", viewers: ["reader@buyer.example"], people: [{ key: visitorKey(d, "reader@buyer.example"), email: "reader@buyer.example", access: [] }], access: [], status: "Active" });
    expect(await listed("trust-account")).not.toContain("TA-NEW");
    const r = await call("POST", "trust-public/acme-eu/nda", { version: 0 }, undefined, await visitor("reader@buyer.example"));
    expect(r.status).toBe(200);
    expect(dataOf<{ people: { nda?: { by: string } }[] }>("trust-account", "TA-NEW").people[0].nda).toMatchObject({ by: expect.stringContaining("@buyer.example") });
  }, 60_000);
});

/* ---------------- incidents ---------------- */
describe("paging: an open incident past the first 5,000 incidents", () => {
  it("is counted, reminded, opened and changed, and the next report gets its own number", async () => {
    const t = await team();
    fill("incident", WS_LIST_LIMIT, (i) => ({ summary: `Past incident ${i}`, startedAt: clock - 300 * DAY, started: "2026-01-01 00:00 UTC", startedBy: "Jordan Avery", startedById: t.jordan.id,
      deadline: clock - 297 * DAY, closedAt: clock - 299 * DAY, closedBy: "Jordan Avery", outcome: "Contained and reviewed" }), "INC-OLD");
    newest("incident", "INC-9001", { summary: "Suspicious sign-ins on the VPN", startedAt: clock, started: "2027-01-15 09:00 UTC", startedBy: "Jordan Avery", startedById: t.jordan.id, deadline: clock + 72 * HOUR });
    expect(await listed("incident")).not.toContain("INC-9001");
    const data = body<{ counts: Record<string, number> }>(await call("GET", "ws/data/incidents", {}, t.jordan.cookie)); expect(data.counts).toMatchObject({ open: 1, decision: 1 });
    expect(body<{ title: string; status: string }>(await call("GET", "ws/incidents/INC-9001", {}, t.jordan.cookie))).toMatchObject({ title: "Suspicious sign-ins on the VPN", status: "Investigating" });
    expect((await call("POST", "ws/incidents/INC-9001/note", { text: "Passwords reset and sessions ended" }, t.jordan.cookie)).status).toBe(200);
    expect(dataOf<{ status: string }>("incident", "INC-9001").status).toBe("Investigating");
    expect((await call("POST", "ws/incident-reports", { title: "Another one", description: "Something else went wrong." }, t.jordan.cookie)).status).toBe(200);
    expect(rowsOf("incident")).toHaveLength(WS_LIST_LIMIT + 2); // nothing else was written
  }, 60_000);
});
