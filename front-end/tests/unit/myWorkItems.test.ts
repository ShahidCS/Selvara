import { beforeEach, describe, expect, it } from "vitest";
import type { Where } from "@/server/ws/fields";
import { body, world, type Who, type World } from "./identityHarness";

/* My Work lists what was given to a person and what waits for their decision, wherever it was made (docs/guides/workflows/work.md): each item
   by the rule that decides its action. Through `handle`, as /api runs it. Synthetic people and companies only. */
let x: World; let jordan: Who; let casey: Who; let owen: Who; let ana: Who; let priya: Who;
beforeEach(async () => {
  x = world(); const m = (e: string, n: string, r: string) => x.member(`${e}@northwind.example`, n, [x.NORTH, r]);
  jordan = await m("jordan", "Jordan Avery", "admin"); casey = await m("casey", "Casey Morgan", "admin"); owen = await m("owen", "Owen Hart", "owner"); ana = await m("ana", "Ana Silva", "analyst"); priya = await m("priya", "Priya Nair", "employee");
});
const ok = (r: { status: number; body?: unknown }) => { expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r; };
const post = (who: Who, path: string, b: Record<string, unknown> = {}) => x.call("POST", `ws/${path}`, b, who.cookie);
type T = { id: string; kind: string; title: string; path: string | null; decision: boolean; detail: string; due: string | null };
const tasks = async (w: Who) => body<{ tasks: T[] }>(ok(await x.call("GET", "ws/data/actionable", {}, w.cookie))).tasks;
const has = async (w: Who, id: string) => (await tasks(w)).find((t) => t.id.startsWith(id));
const day = (n: number) => new Date(x.w.clock + n * 86400_000).toISOString().slice(0, 10);

describe("waiting for a decision", () => {
  it("a vendor request: the admins and owners but not whoever asked; they are told once; gone when it is decided", async () => {
    const id = body<{ id: string }>(ok(await post(priya, "vendor-requests", { name: "Example Mail Ltd", reason: "Newsletters", crit: "High", data: false }))).id;
    for (const w of [jordan, casey, owen]) { expect(await has(w, `vendor-request:${id}`)).toMatchObject({ decision: true, path: "/ws/vendors" }); expect(x.told(w.id, /Priya Nair asked for a new vendor: Example Mail Ltd/).map((n) => n.link)).toEqual(["/ws/vendors"]); }
    for (const w of [ana, priya]) { expect(await has(w, "vendor-request")).toBeUndefined(); expect(x.told(w.id, /new vendor/)).toHaveLength(0); }
    ok(await post(jordan, `vendor-requests/${id}/dismiss`, { reason: "Another service covers this" })); expect(await has(casey, "vendor-request")).toBeUndefined();
    const own = body<{ id: string }>(ok(await post(casey, "vendor-requests", { name: "Example Chat Ltd", reason: "Support", crit: "Low" }))).id; expect(await has(casey, `vendor-request:${own}`)).toBeUndefined(); expect(await has(jordan, `vendor-request:${own}`)).toBeDefined();
  });
  it("AI governance: the class to confirm, the assessment to decide and the review to complete, for whoever may take the step", async () => {
    const id = body<{ id: string }>(ok(await post(jordan, "ai/systems", { name: "Synthetic triage model", purpose: "Sorts tickets", tier: "Medium", ownerId: owen.id }))).id;
    ok(await post(jordan, `ai/systems/${id}/eu-classification`, { transparency: true })); expect(await has(casey, `ai-class:${id}`)).toMatchObject({ decision: true, path: `/ws/ai/${id}` }); for (const w of [jordan, owen, ana, priya]) expect(await has(w, "ai-class")).toBeUndefined();
    ok(await post(jordan, `ai/systems/${id}/impact-assessment`, { status: "Complete", summary: "No effect on individuals beyond the order of their tickets." })); ok(await post(jordan, `ai/systems/${id}/impact-assessment/submit`));
    expect(await has(casey, `ai-assessment:${id}`)).toBeDefined(); for (const w of [jordan, owen]) expect(await has(w, "ai-assessment")).toBeUndefined();
    ok(await post(casey, `ai/systems/${id}/impact-assessment/approve`)); ok(await post(casey, `ai/systems/${id}/eu-classification/confirm`)); expect(await has(casey, "ai-class")).toBeUndefined(); expect(await has(casey, "ai-assessment")).toBeUndefined();
    const step = await has(casey, `ai-review:${id}`); const done = await post(casey, `ai/systems/${id}/review`); expect(!!step).toBe(done.status < 300); expect(await has(jordan, "ai-review")).toBeUndefined(); // listed exactly when it can be completed
  });
  it("a commitment and the library answers: a second admin or owner, not their author", async () => {
    const c = body<{ id: string }>(ok(await post(jordan, "commitments", { name: "Synthetic customer, notice 48h", detail: "Breach notice" }))).id;
    expect(await has(casey, `commitment:${c}`)).toBeDefined(); expect(await has(jordan, "commitment")).toBeUndefined();
    for (const q of ["Do you encrypt data at rest?", "Do you test backups?"]) ok(await post(jordan, "answer-library", { q, a: "Yes, with managed keys." }));
    expect(await has(casey, "answers")).toMatchObject({ title: "Verify 2 library answers", path: "/ws/questionnaires" }); expect(await has(jordan, "answers")).toBeUndefined(); expect(await has(priya, "answers")).toBeUndefined();
  });
});

describe("given to a person, or back with them", () => {
  it("a questionnaire: its assignee, who is told once; not again when others are added", async () => {
    const q = body<{ qid: string }>(ok(await post(jordan, "questionnaires", { name: "Synthetic customer, SIG Lite", total: 2, due: day(10) }))).qid; const give = (ids: string[], was: string[]) => post(jordan, `questionnaires/${q}/assign`, { ids, was });
    ok(await give([priya.id], [])); expect(await has(priya, `questionnaire:${q}`)).toMatchObject({ decision: false, path: `/ws/questionnaires/${q}`, due: day(10) }); expect(x.told(priya.id, /gave you the customer questionnaire/).map((n) => n.link)).toEqual([`/ws/questionnaires/${q}`]);
    ok(await give([priya.id, owen.id, jordan.id], [priya.id])); expect(x.told(priya.id, /gave you/)).toHaveLength(1); expect(x.told(owen.id, /gave you/)).toHaveLength(1); expect(x.told(jordan.id, /gave you/)).toHaveLength(0); expect(await has(casey, "questionnaire")).toBeUndefined();
  });
  it("audit evidence someone was named for, until it was received", async () => {
    const a = body<{ id: string }>(ok(await post(jordan, "audits", { name: "Synthetic ISO 27001 stage 1", fw: "iso27001", auditor: "Example Assurance", scope: "Head office" }))).id;
    ok(await post(jordan, `audits/${a}/pbc`, { item: "Leaver list for the quarter", ownerId: priya.id })); const t = await has(priya, `audit-item:${a}`); expect(t).toMatchObject({ title: "Send to Jordan Avery: Leaver list for the quarter", path: null, decision: false });
    const pid = t!.id.split(":")[2]; ok(await post(jordan, `audits/${a}/pbc/${pid}/advance`)); expect(await has(priya, "audit-item")).toBeDefined(); ok(await post(jordan, `audits/${a}/pbc/${pid}/advance`)); expect(await has(priya, "audit-item")).toBeUndefined();
  });
  it("a policy sent back and evidence that was rejected, for their owner and collector", async () => {
    const p = body<{ id: string }>(ok(await post(owen, "policies", { name: "Synthetic access policy", body: "Access is given to people who need it, and it is reviewed every quarter by its owner.", cycle: 12, ownerId: owen.id, owner: "Owen Hart" }))).id;
    expect(await has(owen, "policy-submit")).toBeUndefined(); ok(await post(owen, `policies/${p}/submit`, { approverId: casey.id })); const hash = body<{ hash: string }>(ok(await post(casey, `policies/${p}/review`))).hash;
    ok(await post(casey, `policies/${p}/reject`, { reason: "The review cycle is not stated anywhere", hash })); expect(await has(owen, `policy-submit:${p}`)).toMatchObject({ path: `/ws/policies/${p}`, decision: false, detail: expect.stringContaining("The review cycle") });
    ok(await post(owen, `policies/${p}/submit`, { approverId: casey.id })); expect(await has(owen, "policy-submit")).toBeUndefined();
    const e = body<{ id: string }>(ok(await post(ana, "evidence", { name: "Q3 minutes", type: "Record" }))).id; ok(await post(casey, `evidence/${e}/review`, { decision: "Rejected", note: "It does not show the period", seen: 1 }));
    expect(await has(ana, `evidence-again:${e}`)).toMatchObject({ path: `/ws/evidence/${e}` }); expect(await has(jordan, "evidence-again")).toBeUndefined();
  });
});

describe("a company with many records", () => {
  const seed = (rows: [string, string, Record<string, unknown>][]) => x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { for (const [kind, id, data] of rows) await t.insert(kind, id, data); });
  const evidence = (id: string, by: Who, status = "Rejected") => ["evidence", id, { id, name: `Item ${id}`, type: "Record", ver: 1, by: "A colleague", byId: by.id, controls: [], attachments: [], history: [], review: { status, note: "It does not show the period" } }] as [string, string, Record<string, unknown>];
  it("opens My Work however many evidence items were rejected, and lists only the person's own", async () => {
    await seed([...Array.from({ length: 2001 }, (_, i) => evidence(`EV-${i + 100}`, ana)), evidence("EV-9999", owen)]);
    expect((await tasks(owen)).filter((t) => t.kind === "evidence-update").map((t) => t.id)).toEqual(["evidence-again:EV-9999"]);
  });
  it("reads only what can still be a task: no finished questionnaire, verified answer, reviewed commitment or test without a pending Pass", async () => {
    const q = (id: string, status: string, who: Who) => ["questionnaire", id, { qid: id, name: `Customer ${id}`, total: 1, answered: 0, status, dueDate: "", author: "A colleague", authorId: jordan.id, editors: [], assignees: [{ id: who.id, name: "x" }] }] as [string, string, Record<string, unknown>];
    const a = (id: string, verified?: boolean) => ["answer", id, { id, q: `Question ${id}`, a: "Yes", uses: 0, author: "A colleague", authorId: jordan.id, ...(verified === undefined ? {} : { verified }) }] as [string, string, Record<string, unknown>];
    const c = (id: string, status: string) => ["commitment", id, { id, name: id, detail: "", status, by: "A colleague", byId: jordan.id, at: "" }] as [string, string, Record<string, unknown>];
    const test = (id: string, pending?: object) => ["test", id, { id, name: id, source: "Manual", controls: [], logic: "", result: "Pass", cadence: "", last: "", items: [], ...(pending ? { pending } : {}) }] as [string, string, Record<string, unknown>];
    await seed([q("Q-1", "Complete", owen), q("Q-2", "In progress", owen), q("Q-3", "In progress", ana), a("A-1", true), a("A-2", false), a("A-3"), c("C-1", "OK"), c("C-2", "Review"), test("T-1"), test("T-2", { note: "", by: "Ana Silva", byId: ana.id, at: "2026-12-01T00:00:00Z" }), evidence("EV-1", ana), evidence("EV-2", owen), evidence("EV-3", owen, "Accepted")]);
    const read: string[] = []; const tx = x.d.ws.tx.bind(x.d.ws);
    x.d.ws.tx = ((actor, now, work, ...rest) => tx(actor, now, (t) => work(new Proxy(t, { get: (o, k) => {
      const f = Reflect.get(o, k) as unknown; if (typeof f !== "function") return f;
      if (k === "scan") return (kind: string, where: Where, fn: (b: { id: string }[]) => unknown, opts?: object) => o.scan(kind, where, (b) => { read.push(...b.map((r) => r.id)); return fn(b) as undefined; }, opts);
      return f.bind(o); } })), ...rest)) as typeof x.d.ws.tx;
    const mine = await tasks(owen); expect(read.filter((id) => /^(Q|A|C|T|EV)-/.test(id)).sort()).toEqual(["A-2", "A-3", "C-2", "EV-2", "Q-2", "T-2"]);
    for (const id of ["questionnaire:Q-2", "commitment:C-2", "test-signoff:T-2", "evidence-again:EV-2"]) expect(mine.some((t) => t.id === id), id).toBe(true); expect(mine.find((t) => t.kind === "answer")?.title).toBe("Verify 2 library answers");
  });
});
