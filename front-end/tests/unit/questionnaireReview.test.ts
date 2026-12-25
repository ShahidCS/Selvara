import { afterEach, describe, expect, it } from "vitest";
import { approvals } from "@/lib/approvals";
import { DATA } from "@/lib/data";
import { SodError } from "@/lib/sod";
import { appStore } from "@/lib/store";
import { ANSWER_LIB } from "@/lib/trustData";
import { advanceQuestionnaire, answersOf, gateOf, requestSend, setAnswer } from "@/features/questionnaires/services/questionnaires";
import { decide } from "@/services/sodApprovals";

/* B3 (D2-27): every answered question has an answer the author and the reviewer can read, with its source; what is sent is what the
   reviewer saw. Demonstration data (synthetic). Personas: employee = Priya Nair (the author), admin = Jordan Avery (the reviewer). */
const as = (role: string) => appStore.set({ role });
const snapshot = JSON.stringify(DATA.questionnaires);
afterEach(() => { DATA.questionnaires = JSON.parse(snapshot); approvals.set({ list: [] }); as("admin"); });

describe("questionnaire answers", () => {
  it("has a source for each answered question, and Answer next 10 drafts only what the library answers (BP-036)", async () => {
    as("employee");
    const i = DATA.questionnaires.findIndex((q) => q.name === "Globex, vendor due diligence"); const q = DATA.questionnaires[i];
    expect(q.prog).toBe("18 / 144");
    const first = answersOf(q)!.map((x) => ({ ...x }));
    expect(first).toHaveLength(18);
    expect(first.map((x) => x.n)).toEqual(Array.from({ length: 18 }, (_, k) => k + 1));
    for (const x of first) {
      const lib = ANSWER_LIB.find((l) => l.q === x.q);
      if (lib) { expect(x.a).toBe(lib.a); expect(x.source).toMatchObject({ kind: "library", verified: true }); }
      else expect(x.source).toEqual({ kind: "written", by: "Priya Nair" }); // never another question's library answer
    }
    await advanceQuestionnaire(i);
    expect(q.prog).toBe("18 / 144"); // one unverified library answer, one suggestion and eight without an answer: none counts
    expect(answersOf(q)![19]).toMatchObject({ q: "What is your RTO/RPO?", source: { kind: "library", verified: false } });
    expect(answersOf(q)![20]).toMatchObject({ a: "", source: { kind: "none" }, suggest: { kind: "library" } });
    expect(answersOf(q)![21]).toMatchObject({ a: "", source: { kind: "none" } }); expect(answersOf(q)![21].suggest).toBeUndefined();
    expect(answersOf(q)!.map((x) => x.n)).toEqual(Array.from({ length: 28 }, (_, k) => k + 1));
    expect(answersOf(q)!.slice(0, 18)).toEqual(first); // earlier answers do not change
    expect(answersOf(DATA.questionnaires.find((x) => x.name === "Contoso, CAIQ"))).toEqual([]); // nothing answered yet
  });

  it("what is sent is what the reviewer saw: approving the send does not add answers", async () => {
    as("employee");
    const i = DATA.questionnaires.findIndex((q) => q.name === "Globex, vendor due diligence"); const q = DATA.questionnaires[i];
    await advanceQuestionnaire(i);
    await expect(requestSend(i)).rejects.toThrow("126 questions still need an answer: 125 unanswered, 1 from a library answer that is not verified"); // item 10: every question first
    while (gateOf(q).undrafted) await advanceQuestionnaire(i);
    for (const m of gateOf(q).items) await setAnswer(i, m.n, { text: "Written for this customer." });
    await requestSend(i);
    const seen = JSON.stringify(answersOf(q));
    await expect(decide(q.pendingSend, "approve", "Read every answer, fine to send")).rejects.toBeInstanceOf(SodError); // the author cannot approve
    as("admin");
    await decide(q.pendingSend, "approve", "Read every answer, fine to send");
    expect(q.status).toBe("Complete");
    expect(q.prog).toBe("144 / 144");
    expect(JSON.stringify(answersOf(q))).toBe(seen);
  });
});
