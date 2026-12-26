import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { gateMessage, questionnaireGate, UNMARK_SENT } from "@/lib/questionnaireGate";
import { approvals } from "@/lib/approvals";
import { WS_AUDIT } from "@/lib/audit";
import { DATA } from "@/lib/data";
import { SodError } from "@/lib/sod";
import { appStore } from "@/lib/store";
import { advanceQuestionnaire, answersOf, gateOf, importQuestionnaire, mandatoryBlock, requestSend, sendBlock, setAnswer, setMandatory } from "@/features/questionnaires/services/questionnaires";
import { decide } from "@/services/sodApprovals";

/* Owner decision of 2026-12-06, item 10: a questionnaire is sent only when every question is answered or marked N/A with a note; a mandatory
   question needs a real answer (N/A is not enough, even with a note); the screen shows what is missing; no override for any role. The server
   through `handle` against the in-memory stand-ins, then the demonstration build's store, with the same words. Synthetic people only. */

describe("the gate's count and words (lib/questionnaireGate.ts, shared by both builds)", () => {
  const e = (n: number, a: string, more: Record<string, unknown> = {}) => ({ n, a, ...more });
  it("counts each reason and words the refusal with how many and why", () => {
    const g = questionnaireGate([e(1, "Yes"), e(2, ""), e(3, "", { na: true }), e(4, "", { na: true, note: "We hold no card data", mandatory: true }), e(5, "", { na: true, note: "No offices" })], 6);
    expect(g).toMatchObject({ total: 6, answered: 1, naNoted: 1, missing: 4, unanswered: 2, naNoNote: 1, mandatoryNa: 1, undrafted: 1 });
    expect(g.items).toEqual([{ n: 2, why: "unanswered" }, { n: 3, why: "na-note" }, { n: 4, why: "mandatory-na" }]);
    expect(gateMessage(g)).toBe("4 questions still need an answer: 2 unanswered, 1 marked N/A without a note, 1 mandatory question marked N/A");
    expect(gateMessage(questionnaireGate([e(1, "Yes"), e(2, "")], 2))).toBe("1 question still needs an answer: 1 unanswered");
    expect(gateMessage(questionnaireGate([e(1, "", { na: true, mandatory: true }), e(2, "", { na: true, note: "n/a", mandatory: true }), e(3, "No")], 3))).toBe("2 questions still need an answer: 2 mandatory questions marked N/A");
    expect(gateMessage(questionnaireGate([e(1, "Yes"), e(2, "", { na: true, note: "  " })], 2))).toBe("1 question still needs an answer: 1 marked N/A without a note"); // a blank note is no note
    expect(gateMessage(questionnaireGate([e(1, "Yes", { mandatory: true }), e(2, "", { na: true, note: "No offices" })], 2))).toBeNull();
  });
});

/* ---------------------------------------------------------------- the server ---------------------------------------------------------------- */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookies: Record<string, string> = {}): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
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
  return { id, c: { [COOKIE]: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] } };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error?: string }).error ?? "";
type QView = { qid: string; prog: string; status: string; answers: { n: number; q: string; a: string; na?: boolean; note?: string; mandatory?: boolean }[] };
const data = async (c: Record<string, string>) => body<{ questionnaires: QView[]; approvals: { id: string; payload: Record<string, unknown> }[] }>(await call("GET", "ws/data/questionnaires", {}, c));
const four = (c: Record<string, string>, id: string) => call("POST", `ws/four-eyes/${id}/approve`, { reason: "Read every answer and its source" }, c);
const QS = ["Do you encrypt data at rest?", "Do you run a bug bounty?", "Where are your data centres?", "Who approves firewall changes?"];

describe("the server: the send gate (item 10)", () => {
  async function team() {
    return { jordan: await member("jordan@acme.example", "admin", "Jordan Avery"), casey: await member("casey@acme.example", "admin", "Casey Morgan"),
      owen: await member("owen@acme.example", "owner", "Owen Hart"), priya: await member("priya@acme.example", "employee", "Priya Nair") };
  }
  /** A questionnaire of four imported questions; the library answers the first (verified), so after drafting three have no answer. */
  async function drafted(c: Record<string, string>, lib: Record<string, string>, verifier: Record<string, string>) {
    const { id } = body<{ id: string }>(await call("POST", "ws/answer-library", { q: QS[0], a: "Yes, AES-256 with managed keys." }, lib));
    expect((await call("POST", `ws/answer-library/${id}/verify`, {}, verifier)).status).toBe(200); // BP-036: only a verified library answer counts
    const { qid } = body<{ qid: string }>(await call("POST", "ws/questionnaires", { name: "Globex, CAIQ", total: 4, questions: QS }, c));
    expect((await call("POST", `ws/questionnaires/${qid}/advance`, {}, c)).status).toBe(200);
    return qid;
  }
  const send = (qid: string, c: Record<string, string>, extra: Record<string, unknown> = {}) => call("POST", `ws/questionnaires/${qid}/send-for-review`, extra, c);
  const ans = (qid: string, n: number, b: Record<string, unknown>, c: Record<string, string>) => call("POST", `ws/questionnaires/${qid}/answers/${n}`, b, c);
  const mark = (qid: string, n: number, on: boolean, c: Record<string, string>) => call("POST", `ws/questionnaires/${qid}/questions/${n}/mandatory`, { mandatory: on }, c);

  it("refuses unanswered questions, N/A without a note and a mandatory question marked N/A, with the count; sends when complete", async () => {
    const { jordan, casey, owen, priya } = await team();
    const qid = await drafted(priya.c, owen.c, jordan.c);
    // unanswered
    let r = await send(qid, priya.c);
    expect(r.status).toBe(400); expect(err(r)).toBe("3 questions still need an answer: 3 unanswered");
    // N/A without a note can be saved (people work in steps) but counts as missing
    expect((await ans(qid, 2, { na: true }, priya.c)).status).toBe(200);
    expect((await data(jordan.c)).questionnaires[0].answers[1]).toMatchObject({ a: "", na: true, source: { kind: "written", by: "Priya Nair" } });
    expect(log("questionnaire.answer.changed").at(-1)!.target).toBe("Globex, CAIQ Q2: marked N/A by Priya Nair (no note yet)");
    r = await send(qid, priya.c); expect(err(r)).toBe("3 questions still need an answer: 2 unanswered, 1 marked N/A without a note");
    // N/A with a note counts, until the question is marked mandatory
    expect((await ans(qid, 3, { na: true, note: "We run no data centres of our own; see the hosting provider's report." }, priya.c)).status).toBe(200);
    expect((await mark(qid, 3, true, owen.c)).status).toBe(200);
    r = await send(qid, priya.c);
    expect(err(r)).toBe("3 questions still need an answer: 1 unanswered, 1 marked N/A without a note, 1 mandatory question marked N/A");
    expect((await data(jordan.c)).questionnaires[0].prog).toBe("1 / 4"); // the list counts what counts for the send
    // a mandatory question cannot be marked N/A at all
    expect((await mark(qid, 2, true, owen.c)).status).toBe(200);
    r = await ans(qid, 2, { na: true, note: "Not relevant to us" }, priya.c);
    expect(r.status).toBe(400); expect(err(r)).toBe("Question 2 is mandatory, so it needs a real answer. N/A is not enough.");
    // complete it: real answers for the mandatory questions; the second N/A keeps its note on a question that is not mandatory
    expect((await mark(qid, 3, false, owen.c)).status).toBe(200);
    expect((await ans(qid, 2, { a: "No; we run a coordinated disclosure policy." }, priya.c)).status).toBe(200);
    expect((await ans(qid, 4, { a: "The change advisory board, recorded in the ticket." }, priya.c)).status).toBe(200);
    r = await send(qid, priya.c); expect(r.status).toBe(200); expect(body<{ prog: string }>(r).prog).toBe("4 / 4");
    const ap = (await data(jordan.c)).approvals[0];
    expect((await four(owen.c, ap.id)).status).toBe(403); // marked questions: an editor, never the reviewer
    expect((await four(jordan.c, ap.id)).body).toEqual({ status: "Approved" });
    expect((await data(casey.c)).questionnaires[0].status).toBe("Complete");
    expect(log("questionnaire.completed")[0].target).toMatch(/^Globex, CAIQ \(sent externally; 4 answers \(1 N\/A with a note\), content [0-9a-f]{12}; author Priya Nair; reviewed by Jordan Avery\)$/);
  });

  it("has no override: an admin or an owner is refused the same way, whatever the request says", async () => {
    const { jordan, owen, priya } = await team();
    const qid = await drafted(priya.c, owen.c, jordan.c);
    for (const c of [jordan.c, owen.c]) {
      for (const extra of [{}, { override: true }, { force: true, reason: "The customer agreed by phone" }]) {
        const r = await send(qid, c, extra); expect(r.status).toBe(400); expect(err(r)).toBe("3 questions still need an answer: 3 unanswered");
      }
    }
    expect(log("questionnaire.send_requested")).toHaveLength(0);
  });

  it("the review is refused at approval when the gate fails then (deny by default)", async () => {
    const { jordan, owen, priya } = await team();
    const qid = await drafted(priya.c, owen.c, jordan.c);
    await ans(qid, 2, { a: "No." }, priya.c); await ans(qid, 3, { na: true, note: "No data centres of our own." }, priya.c); await ans(qid, 4, { a: "The security lead." }, priya.c);
    expect((await send(qid, priya.c)).status).toBe(200);
    const ap = (await data(jordan.c)).approvals[0];
    // the mandatory flag is not part of what is sent, so a change behind the review (as a stale or forged copy would) is caught by the gate itself
    const rows = (d.ws as MemoryWsStore).rows; const k = [...rows.keys()].find((x) => x.includes("questionnaire\u0000" + qid))!;
    (rows.get(k)! as { data: { answers: { mandatory?: boolean }[] } }).data.answers[2].mandatory = true;
    const r = await four(jordan.c, ap.id);
    expect(r.status).toBe(409); expect(err(r)).toBe("1 question still needs an answer: 1 mandatory question marked N/A. Reject this request.");
    expect((await data(jordan.c)).questionnaires[0].status).not.toBe("Complete");
  });

  it("marking and unmarking: the roles that work on questionnaires, audited with the question; refused while the review is pending and once sent", async () => {
    const { jordan, casey, owen, priya } = await team();
    const vic = await member("vic@acme.example", "viewer", "Vic Viewer"); const rhea = await member("rhea@acme.example", "analyst", "Rhea Analyst");
    const qid = await drafted(priya.c, owen.c, jordan.c);
    // who: admin, owner and employee (the people who import and answer it); nobody else
    expect((await mark(qid, 1, true, priya.c)).status).toBe(200);
    expect((await mark(qid, 1, false, jordan.c)).status).toBe(200);
    expect((await mark(qid, 1, true, owen.c)).status).toBe(200);
    for (const c of [vic.c, rhea.c]) expect((await mark(qid, 2, true, c)).status).toBe(403);
    expect(log("questionnaire.mandatory.marked").map((x) => `${x.actor}: ${x.target}`)).toEqual([
      'Priya Nair: Globex, CAIQ Q1: "Do you encrypt data at rest?" marked mandatory by Priya Nair',
      'Owen Hart: Globex, CAIQ Q1: "Do you encrypt data at rest?" marked mandatory by Owen Hart',
    ]);
    expect(log("questionnaire.mandatory.unmarked").map((x) => `${x.actor}: ${x.target}`)).toEqual(['Jordan Avery: Globex, CAIQ Q1: "Do you encrypt data at rest?" no longer mandatory by Jordan Avery']);
    // checks: a real choice, a drafted question, a change
    expect(err(await call("POST", `ws/questionnaires/${qid}/questions/1/mandatory`, { mandatory: "yes" }, owen.c))).toBe("Say whether the question is mandatory.");
    expect((await mark(qid, 9, true, owen.c)).status).toBe(404);
    expect(err(await mark(qid, 1, true, owen.c))).toBe("Question 1 is already mandatory.");
    // pending review: no change either way
    await ans(qid, 2, { a: "No." }, priya.c); await ans(qid, 3, { a: "Two regions of our cloud provider." }, priya.c); await ans(qid, 4, { a: "The security lead." }, priya.c);
    expect((await send(qid, priya.c)).status).toBe(200);
    for (const on of [true, false]) expect(err(await mark(qid, on ? 2 : 1, on, owen.c))).toBe("This questionnaire is awaiting review and cannot be edited.");
    const ap = (await data(jordan.c)).approvals[0];
    expect((await four(jordan.c, ap.id)).status).toBe(403); // Jordan unmarked a question: an editor, never the reviewer
    expect((await four(casey.c, ap.id)).body).toEqual({ status: "Approved" });
    // sent: unmarking is never allowed (and nothing else changes either)
    let r = await mark(qid, 1, false, owen.c); expect(r.status).toBe(400); expect(err(r)).toBe(UNMARK_SENT);
    r = await mark(qid, 2, true, owen.c); expect(err(r)).toBe("This questionnaire has already been sent.");
    expect((await data(jordan.c)).questionnaires[0].answers[0].mandatory).toBe(true);
  });

  it("a questionnaire already sent is unchanged; one in progress meets the gate at its next submission", async () => {
    const { jordan, owen, priya } = await team();
    const sent = await drafted(priya.c, owen.c, jordan.c); const draft = body<{ qid: string }>(await call("POST", "ws/questionnaires", { name: "Initech, SIG Lite", total: 4 }, priya.c)).qid;
    const rows = (d.ws as MemoryWsStore).rows; const rec = (id: string) => rows.get([...rows.keys()].find((x) => x.includes("questionnaire\u0000" + id))!)! as { data: Record<string, unknown> };
    // as an older release left them: one sent with no answers kept, one in progress with its count only
    Object.assign(rec(sent).data, { status: "Complete", answered: 4, sentBy: "Priya Nair", reviewedBy: "Jordan Avery" }); delete rec(sent).data.answers;
    Object.assign(rec(draft).data, { status: "In progress", answered: 4 }); delete rec(draft).data.answers;
    const list = (await data(jordan.c)).questionnaires;
    expect(list.find((x) => x.qid === sent)).toMatchObject({ status: "Complete", prog: "4 / 4" });
    expect(list.find((x) => x.qid === draft)).toMatchObject({ prog: "0 / 4" }); // its answers start again (GAP-051), so the gate counts them missing
    const r = await send(draft, priya.c); expect(err(r)).toBe("4 questions still need an answer: 4 unanswered");
  });
});

/* -------------------------------------------------------- the demonstration build -------------------------------------------------------- */
const as = (role: string) => appStore.set({ role });
const qSnapshot = JSON.stringify(DATA.questionnaires);
afterEach(() => { DATA.questionnaires = JSON.parse(qSnapshot); approvals.set({ list: [] }); as("admin"); });

describe("the demonstration build: the same send gate (item 10)", () => {
  /** A questionnaire of 12 questions with the first ten drafted from the library (each asks a question the library has a verified answer to). */
  async function twelve() {
    await importQuestionnaire("Umbrella, security review", 12, "30 Nov 2026", Array(12).fill("Do you encrypt data at rest?"));
    await advanceQuestionnaire(0);
    return { i: 0, q: DATA.questionnaires[0] };
  }
  it("refuses unanswered questions, N/A without a note and a mandatory question marked N/A, with the same words; sends when complete", async () => {
    as("employee");
    const { i, q } = await twelve();
    await expect(requestSend(i)).rejects.toThrow("2 questions still need an answer: 2 unanswered");
    await advanceQuestionnaire(i);
    expect(sendBlock(q)).toBeNull();
    await setAnswer(i, 4, { na: true, note: "" }); // saved without a note
    expect(answersOf(q)![3]).toMatchObject({ a: "", na: true, source: { kind: "written", by: "Priya Nair" } });
    expect(answersOf(q)![3].note).toBeUndefined();
    await expect(requestSend(i)).rejects.toThrow("1 question still needs an answer: 1 marked N/A without a note");
    await setAnswer(i, 4, { na: true, note: "We have no offices outside the EU." });
    await setAnswer(i, 5, { na: true, note: "No card data is processed." });
    await setMandatory(i, 5, true);
    await expect(requestSend(i)).rejects.toThrow("1 question still needs an answer: 1 mandatory question marked N/A");
    expect(q.prog).toBe("11 / 12");
    await setMandatory(i, 6, true);
    await expect(setAnswer(i, 6, { na: true, note: "Not relevant" })).rejects.toThrow("Question 6 is mandatory, so it needs a real answer. N/A is not enough.");
    await setAnswer(i, 5, { text: "Card data is handled by our payment provider only." });
    expect(gateOf(q)).toMatchObject({ answered: 11, naNoted: 1, missing: 0 });
    await requestSend(i);
    as("admin");
    await decide(q.pendingSend, "approve", "Read every answer, fine to send");
    expect(q.status).toBe("Complete");
  });

  it("has no override: an admin or an owner is refused the same way", async () => {
    as("employee"); const { i } = await twelve();
    for (const r of ["admin", "admin2", "owner", "owner2"]) { as(r); await expect(requestSend(i)).rejects.toThrow("2 questions still need an answer: 2 unanswered"); }
  });

  it("refuses the approval when the gate fails then", async () => {
    as("employee"); const { i, q } = await twelve(); await advanceQuestionnaire(i);
    await setAnswer(i, 3, { na: true, note: "No staff abroad." });
    await requestSend(i);
    answersOf(q)![2].mandatory = true; // not part of the content the reviewer approves: the gate itself catches it
    as("admin");
    await expect(decide(q.pendingSend, "approve", "Read every answer, fine to send")).rejects.toThrow("1 question still needs an answer: 1 mandatory question marked N/A. Reject this request.");
    expect(q.status).not.toBe("Complete");
  });

  it("marking and unmarking: the roles that work on questionnaires, audited with the question; never while pending, never unmarked once sent", async () => {
    as("employee"); const { i, q } = await twelve(); await advanceQuestionnaire(i);
    const before = WS_AUDIT.length; const logged = (action: string) => WS_AUDIT.slice(before).filter((x) => x.action === action).map((x) => `${x.actor}: ${x.target}`);
    await setMandatory(i, 1, true);
    as("owner"); await setMandatory(i, 1, false);
    as("admin2"); await setMandatory(i, 2, true);
    for (const r of ["auditor", "viewer", "analyst", "vendor"]) { as(r); await expect(setMandatory(i, 3, true)).rejects.toBeInstanceOf(SodError); expect(mandatoryBlock(q)).toBe("Not permitted: marking a question mandatory requires admin or owner or employee."); }
    expect(WS_AUDIT.length).toBe(before + 3);
    const first = answersOf(q)![0].q, second = answersOf(q)![1].q;
    expect(logged("questionnaire.mandatory.marked")).toEqual([`Priya Nair: Umbrella, security review Q1: "${first}" marked mandatory by Priya Nair`, `Casey Morgan: Umbrella, security review Q2: "${second}" marked mandatory by Casey Morgan`]);
    expect(logged("questionnaire.mandatory.unmarked")).toEqual([`Owen Hart: Umbrella, security review Q1: "${first}" no longer mandatory by Owen Hart`]);
    as("admin"); await expect(setMandatory(i, 2, true)).rejects.toThrow("Question 2 is already mandatory.");
    await expect(setMandatory(i, 40, true)).rejects.toThrow("Question not found.");
    as("employee"); await requestSend(i);
    as("admin"); await expect(setMandatory(i, 3, true)).rejects.toThrow("This questionnaire is awaiting review and cannot be edited.");
    expect(mandatoryBlock(q)).toBe("This questionnaire is awaiting review and cannot be edited.");
    await decide(q.pendingSend, "approve", "Read every answer, fine to send"); // Jordan never marked a question: may review
    expect(q.status).toBe("Complete");
    as("admin2"); await expect(setMandatory(i, 2, false)).rejects.toThrow(UNMARK_SENT);
    expect(mandatoryBlock(q, true)).toBe(UNMARK_SENT);
    await expect(setMandatory(i, 3, true)).rejects.toThrow("This questionnaire has already been sent.");
    expect(answersOf(q)![1].mandatory).toBe(true);
  });

  it("the people who marked questions never review the send", async () => {
    as("employee"); const { i, q } = await twelve(); await advanceQuestionnaire(i);
    as("admin"); await setMandatory(i, 1, true);
    as("employee"); await requestSend(i);
    as("admin"); await expect(decide(q.pendingSend, "approve", "Read every answer, fine to send")).rejects.toBeInstanceOf(SodError);
    as("admin2"); await decide(q.pendingSend, "approve", "Read every answer, fine to send");
    expect(q.status).toBe("Complete");
  });
});
