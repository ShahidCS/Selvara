import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { approvalRecord } from "@/server/ws/structured";
import { totpAt } from "@/lib/totp";
import { answerBlock, answerShown, draftFor, isQuestionsWrite, LIBRARY_CHANGED, listTotal, lowerTotalText, matchAnswer, PUBLISH_PENDING, QUESTIONS_BODY_MAX, QUESTIONS_BYTES_MAX, questionsBlock, questionsPlan, withQuestions, type LibraryRef } from "@/lib/answerLibrary";
import { NO_COMPLIANCE_LEAD } from "@/lib/duties";
import { approvals } from "@/lib/approvals";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { ANSWER_LIB, TRUST } from "@/lib/trustData";
import { addQuestions, advanceQuestionnaire, editAnswer, gateOf, importQuestionnaire, requestSend, setAnswer, setAnswerVisibility, shownAnswers, verifyAnswer } from "@/features/questionnaires/services/questionnaires";
import { botAnswer, faqEntries } from "@/features/trust/services/trust";
import { decide } from "@/services/sodApprovals";

/* BP-036 (drafts, suggestions, sources and limits) and BP-039 (who may see a library answer): the shared rules, the server through `handle`,
   then the demonstration build. What visitors receive is in ws-trust-exposure.test.ts. Synthetic people and companies only. */
const lib = (id: string, q: string, a = `Answer ${id}`, verified = true): LibraryRef => ({ id, version: 1, q, a, verified });

describe("matching a customer's question with the library (BP-036)", () => {
  const L = [lib("AL-1", "Do you encrypt data at rest?"), lib("AL-2", "هل تقومون بتشفير البيانات؟"), lib("AL-3", "データを暗号化していますか？"), lib("AL-4", "???")];
  it("compares any script; a question matches only its own answer, never everything", () => {
    expect(matchAnswer("  do you ENCRYPT data, at rest ", L)).toMatchObject({ exact: true, hit: { id: "AL-1" } });
    expect(matchAnswer("هل تقومون بتشفير البيانات", L)).toMatchObject({ exact: true, hit: { id: "AL-2" } });
    expect(matchAnswer("データを暗号化していますか", L)).toMatchObject({ exact: true, hit: { id: "AL-3" } });
    expect(matchAnswer("هل لديكم خطة للطوارئ؟", L)).toBeNull(); expect(matchAnswer("バックアップはありますか？", L)).toBeNull(); expect(matchAnswer("...", L)).toBeNull();
  });
  it("only suggests a similar question's answer, and leaves the rest empty", () => {
    expect(draftFor("Do you encrypt data at rest and in backups?", L)).toEqual({ a: "", source: { kind: "none" }, suggest: { kind: "library", id: "AL-1" } });
    expect(draftFor("Who approves firewall changes?", L)).toEqual({ a: "", source: { kind: "none" } });
    expect(matchAnswer("data", L)).toBeNull(); // too little in common
    expect(matchAnswer("Same?", [lib("a", "Same?", "x", false), lib("b", "same", "y")])!.hit.id).toBe("b"); // a verified one first
  });
  it("refuses a question or a list over the limit with the reason, never cutting", () => {
    expect(questionsBlock(["ok", "x".repeat(2000)])).toBeNull();
    expect(questionsBlock(["ok", "x".repeat(2001)])).toBe("Question 2 has 2,001 characters; a question holds at most 2,000. Nothing was saved. Shorten it or split it into separate questions.");
    expect(questionsBlock(Array(1000).fill("q"))).toBeNull();
    expect(questionsBlock(Array(1001).fill("q"))).toMatch(/^You gave 1,001 questions; one list holds at most 1,000\. Nothing was saved\./);
    expect(questionsBlock(Array(1000).fill("x".repeat(1000)))).toMatch(/too long together/);
  });
  it("lets only the requests that carry questions be larger, and an allowed list fits in one", () => {
    expect(isQuestionsWrite("POST", ["ws", "questionnaires"])).toBe(true); expect(isQuestionsWrite("POST", ["ws", "questionnaires", "Q-1", "questions"])).toBe(true);
    for (const p of [["ws", "questionnaires", "Q-1", "advance"], ["ws", "questionnaires", "Q-1", "questions", "1"], ["ws", "answer-library"]]) expect(isQuestionsWrite("POST", p)).toBe(false);
    expect(QUESTIONS_BYTES_MAX).toBeLessThan(QUESTIONS_BODY_MAX);
  });
  it("says why a library answer does not count", () => {
    const get = (x: Partial<LibraryRef> = {}) => () => ({ ...lib("AL-1", "Q?", "A"), ...x }); const e = (source: Record<string, unknown>, q = "Q?") => ({ n: 1, q, a: "A", source: { kind: "library", id: "AL-1", ...source } });
    expect(answerBlock(e({ q: "Q?" }), 1, get())).toBeNull(); expect(answerBlock(e({ q: "Q?" }), 0, get())).toBe("no-question");
    expect(answerBlock(e({ q: "Q?" }), 1, get({ verified: false }))).toBe("unverified"); expect(answerBlock(e({ q: "Q?" }), 1, get({ a: "B" }))).toBe("changed");
    expect(answerBlock(e({ q: "Q?" }), 1, get({ q: "Other?" }))).toBe("changed"); expect(answerBlock(e({ q: "Q?" }), 1, () => undefined)).toBe("changed");
    expect(answerBlock(e({}, "Something else?"), 1, get())).toBe("unconfirmed"); expect(answerBlock(e({}), 1, get())).toBeNull(); // drafted before this rule
    expect(answerBlock({ n: 1, q: "Q?", a: "A", source: { kind: "written" } }, 1, () => undefined)).toBeNull();
  });
  it("the forms keep the longer total and say what a lower one removes", () => {
    expect(listTotal(null, 100, 144)).toBe("144"); expect(listTotal(null, 1000, 1200)).toBe("1200"); expect(listTotal(null, 150, 144)).toBe("150"); expect(listTotal("100", 90, 144)).toBe("100");
    const drafts = [{ n: 99, q: "", a: "" }, { n: 101, q: "", a: "" }, { n: 102, q: "", a: "", suggest: { kind: "written" as const, a: "Typed", by: "Priya Nair" } }];
    expect(lowerTotalText(144, questionsPlan(drafts, 0, 100, 144, 100))).toBe("This lowers the total from 144 to 100 and removes 2 drafts, 1 written by a person.");
    expect(lowerTotalText(144, questionsPlan(drafts, 0, 100, 144, 120))).toBe("This lowers the total from 144 to 120. No drafts are removed."); expect(lowerTotalText(144, questionsPlan(drafts, 0, 100, 144))).toBeNull();
    expect(lowerTotalText(144, questionsPlan(drafts, 0, 100, 144, 50))).toBeNull(); expect(questionsPlan(drafts, 0, 100, 144, NaN).refuse).toBe("Enter the number of questions in all (100 to 100,000).");
  });
  it("adding questions later drafts again and keeps what a person wrote as a suggestion", () => {
    const old = [{ n: 1, q: "Stand-in", a: "Lib", source: { kind: "library", id: "AL-9" }, mandatory: true }, { n: 2, q: "Stand-in", a: "Typed", source: { kind: "written", by: "Priya Nair" } }, { n: 3, q: "x", a: "gone", source: { kind: "none" } }];
    expect(withQuestions(old, 0, ["Do you encrypt data at rest?", "Real two?"], 2, L)).toEqual([
      expect.objectContaining({ n: 1, a: "Answer AL-1", mandatory: true, source: expect.objectContaining({ id: "AL-1" }) }),
      { n: 2, q: "Real two?", a: "", source: { kind: "none" }, suggest: { kind: "written", a: "Typed", by: "Priya Nair" } }]);
  });
});

/* ---------------------------------------------------------------- the server ---------------------------------------------------------------- */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>(); type C = Record<string, string>;
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); ws = new MemoryWsStore(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookies: C = {}): Promise<Res> =>
  handle(d, { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW }); const secret = auth.secretOf(email)!;
  const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000; used.set(email, Math.floor(clock / 30_000));
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(secret, clock) });
  return { id, c: { [COOKIE]: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] } as C };
}
const team = async () => ({ jordan: await member("jordan@acme.example", "admin", "Jordan Avery"), casey: await member("casey@acme.example", "admin", "Casey Morgan"), owen: await member("owen@acme.example", "owner", "Owen Hart"), priya: await member("priya@acme.example", "employee", "Priya Nair") });
const body = <T,>(r: Res) => r.body as T; const err = (r: Res) => (r.body as { error?: string }).error ?? "";
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
type A = { n: number; a: string; block?: string; suggest?: Record<string, unknown>; source: Record<string, unknown> };
type Data = { questionnaires: { qid: string; prog: string; status: string; questionsKnown: number; answers: A[] }[]; answers: { id: string; shown: string; verified: boolean; pendingPublish?: string }[]; approvals: { id: string; kind: string }[] };
const data = async (c: C) => body<Data>(await call("GET", "ws/data/questionnaires", {}, c));
const four = (c: C, id: string, x = "approve") => call("POST", `ws/four-eyes/${id}/${x}`, { reason: "Read every answer and its source" }, c);
const row = (kind: string, id: string) => ws.rows.get([...ws.rows.keys()].find((x) => x.includes(`${kind}\u0000${id}`))!)! as { data: Record<string, unknown> };
const addLib = async (c: C, q: string, a: string, verifier?: C) => { const { id } = body<{ id: string }>(await call("POST", "ws/answer-library", { q, a }, c)); if (verifier) expect((await call("POST", `ws/answer-library/${id}/verify`, {}, verifier)).status).toBe(200); return id; };
const imp = async (c: C, total: number, questions?: string[]) => body<{ qid: string }>(await call("POST", "ws/questionnaires", { name: "Globex, CAIQ", total, ...(questions ? { questions } : {}) }, c)).qid;

describe("the server: drafting and sources (BP-036)", () => {
  it("refuses drafting, answering and sending without the customer's questions; adding them opens it", async () => {
    const { jordan, owen, priya } = await team(); await addLib(owen.c, "Do you encrypt data at rest?", "Yes.", jordan.c);
    const qid = await imp(priya.c, 3);
    const no = "This questionnaire has no questions yet. Add the customer's questions first.";
    let r = await call("POST", `ws/questionnaires/${qid}/advance`, {}, priya.c); expect(r.status).toBe(400); expect(err(r)).toBe(no);
    const add = (b: Record<string, unknown>, c = priya.c) => call("POST", `ws/questionnaires/${qid}/questions`, b, c);
    expect(err(await add({ questions: [] }))).toBe("Paste the customer's questions, one per line.");
    expect(err(await add({ questions: ["x".repeat(2001)] }))).toMatch(/^Question 1 has 2,001 characters/);
    expect(err(await add({ questions: ["One?", "Two?"], total: 1 }))).toBe("Enter the number of questions in all (2 to 100,000).");
    expect(body(await add({ questions: ["Do you encrypt data at rest?"], total: 3 }))).toEqual({ added: 1, total: 3 });
    expect((await call("POST", `ws/questionnaires/${qid}/advance`, {}, priya.c)).status).toBe(200);
    r = await call("POST", `ws/questionnaires/${qid}/advance`, {}, priya.c); expect(err(r)).toBe("Questions 2 to 3 have no text yet. Add the customer's questions first.");
    expect((await add({ questions: ["Two?", "Three?"] })).status).toBe(200);
    expect(log("questionnaire.questions.added").map((x) => x.target)).toEqual(["Globex, CAIQ: questions 1 to 1 of 3 added by Priya Nair", "Globex, CAIQ: questions 2 to 3 of 3 added by Priya Nair"]);
    await call("POST", `ws/questionnaires/${qid}/advance`, {}, priya.c);
    expect((await data(jordan.c)).questionnaires[0]).toMatchObject({ prog: "1 / 3", questionsKnown: 3, answers: [{ a: "Yes." }, { a: "", source: { kind: "none" } }, { a: "" }] });
    const other = await member("noor@acme.example", "employee", "Noor Diaz"); expect((await add({ questions: ["Four?"] }, other.c)).status).toBe(404); // not given to them
  });
  it("takes 1,200 questions in two parts, and an unsent questionnaire's total can be raised later", async () => {
    const { jordan, casey, priya } = await team(); const all = Array.from({ length: 1200 }, (_, i) => `Question ${i + 1}?`);
    const qid = await imp(priya.c, 1200); const add = (b: Record<string, unknown>) => call("POST", `ws/questionnaires/${qid}/questions`, b, priya.c); const now = async () => (await data(jordan.c)).questionnaires[0];
    expect(err(await add({ questions: all }))).toMatch(/^You gave 1,200 questions/);
    expect(body(await add({ questions: all.slice(0, 1000) }))).toEqual({ added: 1000, total: 1200 }); // the total it has stays
    expect(await now()).toMatchObject({ prog: "0 / 1200", questionsKnown: 1000 });
    expect(body(await add({ questions: all.slice(1000) }))).toEqual({ added: 200, total: 1200 }); expect((await now()).questionsKnown).toBe(1200);
    expect(row("questionnaire", qid).data.questions).toEqual(all);
    const short = await imp(priya.c, 1, ["One?"]); const more = (b: Record<string, unknown>, c = priya.c) => call("POST", `ws/questionnaires/${short}/questions`, b, c); // imported with a total that was too low
    expect(body(await more({ questions: ["Two?"] }))).toEqual({ added: 1, total: 2 }); expect(body(await more({ total: 3 }))).toEqual({ added: 0, total: 3 });
    expect(err(await more({ total: 3 }))).toBe("Paste the customer's questions, one per line."); expect(err(await more({ total: 1 }))).toBe("Enter the number of questions in all (2 to 100,000).");
    expect(err(await call("POST", `ws/questionnaires/${short}/send-for-review`, {}, priya.c))).toMatch(/^3 questions still need an answer/); // the gate counts the raised total
    expect((await more({ total: 2 })).status).toBe(200); expect(log("questionnaire.total.changed").map((x) => x.target)).toEqual(["Globex, CAIQ: total 2 to 3 by Priya Nair", "Globex, CAIQ: total 3 to 2 by Priya Nair"]);
    await call("POST", `ws/questionnaires/${short}/advance`, {}, priya.c); for (const n of [1, 2]) await call("POST", `ws/questionnaires/${short}/answers/${n}`, { a: "Yes." }, priya.c);
    expect((await call("POST", `ws/questionnaires/${short}/send-for-review`, {}, priya.c)).status).toBe(200); expect(err(await more({ total: 9 }))).toBe("This questionnaire is awaiting review and cannot be edited.");
    expect((await four(casey.c, (await data(casey.c)).approvals[0].id)).status).toBe(200); expect(err(await more({ questions: ["Three?"] }))).toBe("This questionnaire has already been sent.");
  });
  it("never lowers the total by itself; a lower one is asked for, and the log says what went", async () => {
    const { jordan, priya } = await team(); const qid = await imp(priya.c, 4); const add = (b: Record<string, unknown>) => call("POST", `ws/questionnaires/${qid}/questions`, b, priya.c);
    row("questionnaire", qid).data.answers = [1, 2, 3, 4].map((n) => ({ n, q: "Stand-in", a: "Text", source: n === 4 ? { kind: "written", by: "Priya Nair" } : { kind: "none" } }));
    expect(body(await add({ questions: ["One?"] }))).toEqual({ added: 1, total: 4 }); expect((await data(jordan.c)).questionnaires[0].answers).toHaveLength(4); // the written answer stays
    expect(body(await add({ questions: ["Two?"], total: 2 }))).toEqual({ added: 1, total: 2 }); expect((await data(jordan.c)).questionnaires[0].answers).toHaveLength(2);
    expect(log("questionnaire.questions.added").map((x) => x.target)).toEqual(["Globex, CAIQ: questions 1 to 1 of 4 added by Priya Nair", "Globex, CAIQ: questions 2 to 2 of 2 added by Priya Nair; total 4 to 2, 2 drafts removed (1 written by a person)"]);
  });
  it("refuses an import over the limits and saves nothing", async () => {
    const { priya, jordan } = await team();
    for (const [questions, why] of [[["x".repeat(2001)], /^Question 1 has 2,001/], [Array(1001).fill("q?"), /^You gave 1,001 questions/]] as [string[], RegExp][]) {
      const r = await call("POST", "ws/questionnaires", { name: "Too long", total: 2000, questions }, priya.c); expect(r.status).toBe(400); expect(err(r)).toMatch(why);
    }
    expect((await data(jordan.c)).questionnaires).toEqual([]);
    const long = "y".repeat(2000); const qid = await imp(priya.c, 1, [long]); await call("POST", `ws/questionnaires/${qid}/advance`, {}, priya.c);
    expect((row("questionnaire", qid).data.answers as { q: string }[])[0].q).toBe(long); // kept whole
  });
  it("a similar answer is a suggestion a person accepts, as they read it", async () => {
    const { jordan, owen, priya } = await team(); const id = await addLib(owen.c, "Do you encrypt data at rest?", "Yes.", jordan.c);
    const qid = await imp(priya.c, 1, ["Do you encrypt data at rest and in backups?"]); await call("POST", `ws/questionnaires/${qid}/advance`, {}, priya.c);
    let q = (await data(jordan.c)).questionnaires[0]; expect(q.prog).toBe("0 / 1"); expect(q.answers[0]).toMatchObject({ a: "", suggest: { kind: "library", id, a: "Yes.", verified: true } });
    const version = q.answers[0].suggest!.version as number;
    const r = await call("POST", `ws/questionnaires/${qid}/answers/1`, { libraryId: id, version: version - 1 }, priya.c); expect(r.status).toBe(409); expect(err(r)).toBe(LIBRARY_CHANGED);
    expect((await call("POST", `ws/questionnaires/${qid}/answers/1`, { libraryId: id, version }, priya.c)).status).toBe(200);
    q = (await data(jordan.c)).questionnaires[0]; expect(q.prog).toBe("1 / 1"); expect(q.answers[0].suggest).toBeUndefined(); expect(q.answers[0].block).toBeUndefined();
  });
  it("submission and approval are refused while an answer's library source is unverified or changed; saving the text as your own settles it", async () => {
    const { jordan, casey, owen, priya } = await team(); const Q = "Do you encrypt data at rest?"; const id = await addLib(owen.c, Q, "Yes.");
    const qid = await imp(priya.c, 1, [Q]); await call("POST", `ws/questionnaires/${qid}/advance`, {}, priya.c);
    const send = () => call("POST", `ws/questionnaires/${qid}/send-for-review`, {}, priya.c); const block = async () => (await data(jordan.c)).questionnaires[0].answers[0].block;
    expect(err(await send())).toBe("1 question still needs an answer: 1 from a library answer that is not verified"); expect(await block()).toBe("unverified");
    await call("POST", `ws/answer-library/${id}/verify`, {}, casey.c); expect(await block()).toBeUndefined(); expect((await send()).status).toBe(200);
    await call("POST", `ws/answer-library/${id}`, { q: Q, a: "Yes, mostly." }, owen.c); // edited while the review waits
    const ap = (await data(jordan.c)).approvals.find((x) => x.kind === "q.send")!; const r = await four(jordan.c, ap.id);
    expect(r.status).toBe(409); expect(err(r)).toBe("1 question still needs an answer: 1 from a library answer that changed since. Reject this request.");
    expect((await four(jordan.c, ap.id, "reject")).status).toBe(200); expect(await block()).toBe("changed");
    expect((await call("POST", `ws/questionnaires/${qid}/answers/1`, { a: "Yes." }, priya.c)).status).toBe(200); // adopted as their own
    expect(await block()).toBeUndefined(); expect((await send()).status).toBe(200);
  });
  it("a questionnaire drafted before this rule keeps its drafts; they count once the questions are known", async () => {
    const { jordan, owen, priya } = await team(); const id = await addLib(owen.c, "Do you encrypt data at rest?", "Yes.", jordan.c); const qid = await imp(priya.c, 2);
    row("questionnaire", qid).data.answers = [{ n: 1, q: "Do you encrypt data at rest?", a: "Yes.", source: { kind: "library", id, version: 1, verified: false } }, { n: 2, q: "Do you encrypt data at rest?", a: "Typed by hand.", source: { kind: "written", by: "Priya Nair" } }];
    expect((await data(jordan.c)).questionnaires[0]).toMatchObject({ prog: "0 / 2", answers: [{ block: "no-question", a: "Yes." }, { block: "no-question", a: "Typed by hand." }] });
    expect(err(await call("POST", `ws/questionnaires/${qid}/send-for-review`, {}, priya.c))).toBe("2 questions still need an answer: 2 without the customer's question");
    expect(err(await call("POST", `ws/questionnaires/${qid}/answers/2`, { a: "x" }, priya.c))).toMatch(/^This questionnaire has no questions yet/);
    await call("POST", `ws/questionnaires/${qid}/questions`, { questions: ["Do you encrypt data at rest?", "Who approves changes?"] }, priya.c);
    const q = (await data(jordan.c)).questionnaires[0]; expect(q).toMatchObject({ prog: "1 / 2", answers: [{ a: "Yes." }, { a: "", suggest: { kind: "written", a: "Typed by hand.", by: "Priya Nair" } }] });
  });
});

describe("the server: who may see a library answer (BP-039)", () => {
  const vis = (c: C, ids: string[], visibility: string) => call("POST", "ws/answer-visibility", { ids, visibility }, c);
  it("public needs a verified answer and a second admin or owner who did not write or edit it; several fit one request; internal is immediate", async () => {
    const { jordan, casey, owen, priya } = await team(); const a = await addLib(owen.c, "One?", "First."), b = await addLib(owen.c, "Two?", "Second.", jordan.c);
    const shown = async () => Object.fromEntries((await data(jordan.c)).answers.map((x) => [x.id, x.shown]));
    expect(err(await vis(jordan.c, [a], "public"))).toBe("Only a verified answer can be made public. Have it verified first.");
    expect((await vis(priya.c, [b], "public")).status).toBe(403); expect((await vis(priya.c, [b], "internal")).status).toBe(403);
    expect(err(await vis(jordan.c, [b], "nda"))).toBe("Choose internal or public."); expect((await vis(jordan.c, ["AL-99"], "public")).status).toBe(404); expect((await vis(jordan.c, [], "public")).status).toBe(400);
    await call("POST", `ws/answer-library/${a}/verify`, {}, jordan.c);
    expect(body(await vis(jordan.c, [a, b], "public"))).toEqual({ visibility: "public", count: 2, pending: true }); expect(await shown()).toEqual({ [a]: "internal", [b]: "internal" });
    expect(err(await vis(casey.c, [a], "public"))).toBe("Making this answer public is already awaiting approval."); expect(err(await vis(casey.c, [a], "internal"))).toBe(PUBLISH_PENDING);
    const ap = (await data(jordan.c)).approvals.find((x) => x.kind === "q.publish")!;
    expect((await four(jordan.c, ap.id)).status).toBe(403); expect((await four(owen.c, ap.id)).status).toBe(403); expect((await four(priya.c, ap.id)).status).toBe(403); // asked, wrote, not an approver
    expect((await four(casey.c, ap.id)).status).toBe(200); expect(await shown()).toEqual({ [a]: "public", [b]: "public" });
    expect(log("answer.published")).toHaveLength(2); expect(log("answer.publication_requested")).toHaveLength(1); expect(err(await vis(jordan.c, [a], "public"))).toBe("This answer is already public.");
    expect(body(await vis(owen.c, [a], "internal"))).toEqual({ visibility: "internal", count: 1, pending: false }); expect(await shown()).toEqual({ [a]: "internal", [b]: "public" });
    expect(log("answer.made_internal")).toHaveLength(1); expect(err(await vis(owen.c, [a], "internal"))).toBe("This answer is already internal.");
  });
  it("an edit takes it back: the same wording is public once verified again, a changed one only once published again", async () => {
    const { jordan, casey, owen, priya } = await team(); const id = await addLib(owen.c, "One?", "First.", jordan.c); await vis(jordan.c, [id], "public");
    await four(casey.c, (await data(jordan.c)).approvals[0].id); const shown = async () => (await data(jordan.c)).answers[0].shown; const edit = (a: string) => call("POST", `ws/answer-library/${id}`, { q: "One?", a }, priya.c);
    await edit("First."); expect(await shown()).toBe("paused"); await call("POST", `ws/answer-library/${id}/verify`, {}, casey.c); expect(await shown()).toBe("public");
    await edit("Changed."); expect(await shown()).toBe("republish"); await call("POST", `ws/answer-library/${id}/verify`, {}, casey.c); expect(await shown()).toBe("republish");
    expect(log("answer.edited").map((x) => x.target)).toEqual(["One? (off the public page until verified again)", "One? (off the public page until verified again and published again)"]);
    expect((await vis(jordan.c, [id], "public")).status).toBe(200);
  });
  it("an approval publishes only the wording that was asked for", async () => {
    const { jordan, casey, owen, priya } = await team(); const id = await addLib(owen.c, "One?", "First.", jordan.c); await vis(jordan.c, [id], "public");
    await call("POST", `ws/answer-library/${id}`, { q: "One?", a: "Other." }, priya.c); await call("POST", `ws/answer-library/${id}/verify`, {}, casey.c);
    const r = await four(casey.c, (await data(jordan.c)).approvals[0].id); expect(r.status).toBe(409); expect(err(r)).toMatch(/^An answer in this request changed or is no longer verified\. Reject it/);
    expect((await data(jordan.c)).answers[0].shown).toBe("internal");
  });
  it("an answer verified before this rule waits for a decision, and keeping it internal settles it", async () => {
    const { jordan, owen } = await team(); const id = await addLib(owen.c, "One?", "First.", jordan.c); delete row("answer", id).data.visibility;
    expect((await data(jordan.c)).answers[0].shown).toBe("confirm"); expect((await vis(jordan.c, [id], "internal")).status).toBe(200);
    expect((await data(jordan.c)).answers[0].shown).toBe("internal"); expect(log("answer.kept_internal")).toHaveLength(1);
  });
  it("the log of a request for several answers names every one of them", async () => {
    const { jordan, owen } = await team(); const ids: string[] = []; for (let i = 0; i < 40; i++) ids.push(await addLib(owen.c, `Question number ${i} about how we protect data?`, "Yes.", jordan.c));
    expect((await vis(jordan.c, ids, "public")).status).toBe(200); const said = log("answer.publication_requested")[0].target as string;
    expect(ids.filter((id) => !new RegExp(`${id}[,:]`).test(said))).toEqual([]);
    expect(approvalRecord({ kind: "q.publish", subject: "answer-library" })).toBeUndefined(); expect(approvalRecord({ kind: "q.publish", subject: ids[0] })).toEqual({ kind: "answer", id: ids[0] });
  });
  it("is refused when nobody could decide it, and on the Regulated plan a Compliance Lead decides it", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"), owen = await member("owen@acme.example", "owner", "Owen Hart"), priya = await member("priya@acme.example", "employee", "Priya Nair");
    const id = await addLib(owen.c, "One?", "First.", jordan.c);
    expect(err(await vis(jordan.c, [id], "public"))).toBe("Nobody could approve this: it needs an admin or owner other than you who did not write or edit this answer.");
    dir.govPlatform.set(ACME, { tier: "regulated", locks: {} }); expect(err(await vis(jordan.c, [id], "public"))).toBe(NO_COMPLIANCE_LEAD);
    dir.memberships.find((m) => m.userId === priya.id)!.duties = ["compliance_lead"];
    expect((await vis(jordan.c, [id], "public")).status).toBe(200); const ap = (await data(jordan.c)).approvals.find((x) => x.kind === "q.publish")!;
    const seen = body<{ owned?: { requests?: { id: string; facts: unknown[] }[] } }>(await call("GET", "ws/data/actionable", {}, priya.c)).owned!.requests!.find((x) => x.id === ap.id)!; expect(seen.facts).toContainEqual({ label: "One?", value: "First." });
    expect((await four(priya.c, ap.id)).status).toBe(200); expect((await data(jordan.c)).answers[0].shown).toBe("public");
  });
});

/* -------------------------------------------------------- the demonstration build -------------------------------------------------------- */
describe("the demonstration follows the same rules", () => {
  const as = (role: string) => appStore.set({ role }); const qSnap = JSON.stringify(DATA.questionnaires), lSnap = JSON.stringify(ANSWER_LIB);
  afterEach(() => { DATA.questionnaires = JSON.parse(qSnap); ANSWER_LIB.splice(0, ANSWER_LIB.length, ...JSON.parse(lSnap)); approvals.set({ list: [] }); TRUST.sections.faq = true; as("admin"); });
  it("BP-036: no drafts without questions, suggestions to accept, limits and the gate", async () => {
    as("employee"); await importQuestionnaire("Umbrella", 2, "30 Nov 2026"); const q = DATA.questionnaires[0];
    await importQuestionnaire("Umbrella, in parts", 3, "30 Nov 2026"); expect(await addQuestions(0, ["One?", "Two?"])).toEqual({ added: 2, total: 3 }); // the total stays, goes down only when asked, and can be corrected
    expect(await addQuestions(0, [], 2)).toEqual({ added: 0, total: 2 }); expect(await addQuestions(0, ["Three?"])).toEqual({ added: 1, total: 3 }); await expect(addQuestions(0, [])).rejects.toThrow("Paste the customer's questions"); DATA.questionnaires.shift();
    await expect(advanceQuestionnaire(0)).rejects.toThrow("This questionnaire has no questions yet. Add the customer's questions first.");
    await expect(importQuestionnaire("Too long", 1, "x", ["x".repeat(2001)])).rejects.toThrow("Question 1 has 2,001 characters");
    await addQuestions(0, ["Do you encrypt data at rest and in backups?", "What is your RTO/RPO?"], 2); await advanceQuestionnaire(0);
    const [one, two] = shownAnswers(q)!; expect(one).toMatchObject({ a: "", suggest: { kind: "library" } }); expect(two.block).toBe("unverified");
    const s = one.suggest as LibraryRef; await setAnswer(0, 1, { libId: s.id, version: s.version }); expect(gateOf(q).missing).toBe(1);
    await expect(requestSend(0)).rejects.toThrow("1 from a library answer that is not verified");
    await setAnswer(0, 2, { text: two.a }); await requestSend(0); await editAnswer(ANSWER_LIB.findIndex((a) => a.q === s.q), s.q, "Changed.");
    as("admin"); await expect(decide(q.pendingSend, "approve", "Read every answer, fine to send")).rejects.toThrow("1 from a library answer that changed since. Reject this request.");
  });
  it("BP-039: verified is internal until a second person approves; the public page and the chatbot follow, and so does hiding the FAQ", async () => {
    const i = ANSWER_LIB.findIndex((a) => a.verified); const a = ANSWER_LIB[i]; expect(answerShown(a)).toBe("confirm"); a.author = "Priya Nair"; delete a.editedBy; a.a = "Yes, zebra encryption.";
    const open = () => faqEntries().some((f) => f.a === a.a); expect(open()).toBe(false); expect(botAnswer(a.q)).not.toBe(a.a);
    as("employee"); await expect(setAnswerVisibility([a], "public")).rejects.toThrow(/Not permitted/);
    as("admin"); await setAnswerVisibility([a], "public"); const ap = approvals.get().list.find((x) => x.kind === "q.publish")!; await expect(decide(ap.id, "approve", "Read the answer, fine")).rejects.toThrow();
    as("admin2"); await decide(ap.id, "approve", "Read the answer, fine"); expect(open()).toBe(true); expect(botAnswer(a.q)).toBe(a.a);
    TRUST.sections.faq = false; expect(botAnswer(a.q)).toBeNull(); TRUST.sections.faq = true;
    as("employee"); await editAnswer(i, a.q, "Yes, okapi encryption."); expect(open()).toBe(false); as("admin2"); await verifyAnswer(i); expect(open()).toBe(false); expect(answerShown(a)).toBe("republish");
    await setAnswerVisibility([a], "internal"); expect(answerShown(a)).toBe("internal");
  });
});
