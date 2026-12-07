import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
import { approvals } from "@/lib/approvals";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { advanceQuestionnaire, gateOf, importQuestionnaire, setAnswer, setMandatory } from "@/features/questionnaires/services/questionnaires";
import { QuestionnaireAnswers } from "@/features/questionnaires/QuestionnaireAnswers";
import { WhatsMissing } from "@/features/questionnaires/QuestionnaireDetail";

/* Owner decision of 2026-12-06, item 10, on screen (demonstration data, synthetic): What's missing lists each question with the reason in
   words and an icon, and links to it; a mandatory question carries a marker with an icon and a word; N/A says whether it needs a note. The
   disabled Submit for review and its reason are checked in e2e/api/questionnaire-send-gate.api.spec.ts. */
const as = (role: string) => appStore.set({ role });
const snapshot = JSON.stringify(DATA.questionnaires);
afterEach(() => { DATA.questionnaires = JSON.parse(snapshot); approvals.set({ list: [] }); as("admin"); });
const text = (m: string) => m.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const noop = () => undefined;

describe("the screen: what is missing, N/A and the mandatory marker", () => {
  it("lists each drafted question that still needs an answer with its reason, counts the undrafted ones, and marks mandatory questions", async () => {
    as("employee");
    await importQuestionnaire("Umbrella, security review", 14, "30 Nov 2026"); await advanceQuestionnaire(0);
    const q = DATA.questionnaires[0];
    await setAnswer(0, 2, { na: true, note: "" });
    await setAnswer(0, 3, { na: true, note: "No offices outside the EU." }); await setMandatory(0, 3, true);
    await setAnswer(0, 4, { na: true, note: "No card data." });
    const g = gateOf(q);
    const m = html(<WhatsMissing q={q} g={g} onDraft={noop} draftWhy={null} />);
    expect(text(m)).toContain("What's missing 6");
    expect(m).toContain('aria-label="Questions that still need an answer"');
    const items = m.match(/<li[^>]*>.*?<\/li>/g)!;
    expect(items).toHaveLength(3);
    expect(text(items[0])).toMatch(/^Q2 .+ N\/A needs a note$/);
    expect(text(items[1])).toMatch(/^Q3 .+ Mandatory: N\/A is not enough$/);
    expect(text(items[2])).toBe("Questions 11 to 14 (4) have no draft yet. No answer yet Draft the next 10 answers");
    expect(items.slice(0, 2).every((x) => x.includes('<button type="button" class="linkbtn"') && x.includes('class="chip'))).toBe(true); // a link, and the reason as a chip with an icon
    const list = html(<QuestionnaireAnswers q={q} onMandatory={{ mark: true, unmark: true, run: noop }} />);
    const row = (n: number) => text(list.match(new RegExp(`<li[^>]*id="qa-q${n}"[^>]*>.*?</li>`))![0]);
    expect(row(2)).toContain("N/A needs a note"); expect(row(2)).toContain("Not applicable. N/A needs a note before it can be sent.");
    expect(row(3)).toContain("Mandatory Mandatory: N/A is not enough"); expect(row(3)).toContain("Unmark mandatory");
    expect(row(4)).toContain("N/A, marked by Priya Nair"); expect(row(4)).toContain("Not applicable. Note: No card data.");
    expect(row(1)).toContain("Mark mandatory");
    expect(list).toContain('aria-label="Mark question 1 mandatory"');
    expect((list.match(/class="chip info"><svg[^>]*>.*?<\/svg>Mandatory</g) ?? [])).toHaveLength(1); // the marker: an icon and the word
    // the reviewer's view (no actions) still shows the marker and the N/A notes
    const review = text(html(<QuestionnaireAnswers q={q} />));
    expect(review).toContain("Mandatory"); expect(review).not.toContain("Mark mandatory");
  });
});
