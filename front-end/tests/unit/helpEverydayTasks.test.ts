import { describe, expect, it } from "vitest";
import { HELP_ARTICLES, searchArticles } from "@/data/helpArticles";
import { HELP_TOPICS } from "@/services/help";

/** The Help centre answers what a Member does every day, with the words they search for. */
describe("guides for everyday tasks", () => {
  it.each([["request access", "request-access"], ["evidence request", "answer-evidence-request"], ["questionnaire", "answer-questionnaire"], ["acknowledge policy", "acknowledge-policy"], ["update issue", "update-issue"],
    ["close an issue", "update-issue"], ["report an incident", "report-incident"], ["data breach", "report-incident"], ["lost laptop", "report-incident"], ["lost phone", "lost-authenticator"], ["lost authenticator", "lost-authenticator"]])("'%s' finds its guide first", (q, id) => { expect(searchArticles(q)[0]?.id).toBe(id); });
  it("every guide has a known topic, its own id, and a page to open", () => {
    expect(new Set(HELP_ARTICLES.map((a) => a.id)).size).toBe(HELP_ARTICLES.length);
    for (const a of HELP_ARTICLES) { expect(HELP_TOPICS.map((t) => t[0]), a.id).toContain(a.topic); expect(a.open?.href, a.id).toMatch(/^\/(ws|help|auth)\//); }
  });
});
