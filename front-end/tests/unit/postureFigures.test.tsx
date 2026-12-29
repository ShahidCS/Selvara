import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import OverviewModule from "@/features/overview/OverviewModule";
import ReportsModule from "@/features/reports/ReportsModule";
import { boardPackHTML, demoBoardItems } from "@/features/overview/lib/boardPack";
import { DATA, FRAMEWORK_REQS } from "@/lib/data";
import { countFor } from "@/lib/counts";
import { fwEdits, frameworksInScope } from "@/lib/frameworks";
import { metrics, openIssuesBySeverity, weightedCompliance } from "@/lib/metrics";
import { listedIssues } from "@/lib/reportPacks";
import { appStore } from "@/lib/store";
import { Company, body } from "./companyFixture";

/* The figures management and the board read are the same on Overview, Reports and the board pack: compliance over the frameworks in scope
   (owner decision of 2026-12-29), the open issues by severity, and a pack that lists every critical issue and says when a list is cut. */
vi.mock("@/hooks/useLayer", () => ({ useLayer: () => ({ toast: () => {}, openModal: () => {}, openDrawer: () => {}, close: () => {} }) }));
vi.mock("@/components/shell/LayerProvider", () => ({ useLayer: () => ({ toast: () => {}, openModal: () => {} }), LayerFoot: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("next/router", () => ({ useRouter: () => ({ query: {}, pathname: "/ws/[...slug]", asPath: "/ws/overview", push: () => {}, events: { on: () => {}, off: () => {} } }) }));
const kept = { fw: DATA.frameworks, iss: DATA.issues, edits: { ...fwEdits.get() } }; const REQS = ["posture-a", "posture-b", "posture-c"];
const fw = (id: string, name: string, met: number, of: number) => {
  FRAMEWORK_REQS[id] = { g: [["", "General"]], r: Array.from({ length: of }, (_, i) => [`${i + 1}`, `Requirement ${i + 1}`]) };
  const pass = DATA.controls.find((c) => c.status === "Pass")!.id;
  (fwEdits.get().REQ_CTRL as Record<string, Record<string, string[]>>)[id] = Object.fromEntries(Array.from({ length: met }, (_, i) => [`${i + 1}`, [pass]]));
  return { id, name, kind: "Standard", pct: 0, controls: of, gaps: 0, audit: "" };
};
const scope = (s: Record<string, boolean>) => fwEdits.set({ SCOPE: s });
beforeEach(() => { appStore.set({ role: "admin" }); fwEdits.set({ REQ_CTRL: {}, SCOPE: {}, SNOOZE: {}, NA: {} }); DATA.frameworks = [fw("posture-a", "Company baseline", 3, 3), fw("posture-b", "Payments rules", 1, 9), fw("posture-c", "Privacy rules", 0, 4)] as typeof DATA.frameworks; });
afterEach(() => { DATA.frameworks = kept.fw; DATA.issues = kept.iss; fwEdits.set(kept.edits); for (const r of REQS) delete FRAMEWORK_REQS[r]; });
const pack = () => boardPackHTML("file", demoBoardItems(() => true));
const text = (m: string) => m.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|"); /** The KPI tile of that name on a page: its value and caption. */
const tileOf = (page: string) => page.split("|Weighted compliance|")[1].slice(0, 90);
const overview = () => text(renderToStaticMarkup(<OverviewModule />)); const reports = () => text(renderToStaticMarkup(<ReportsModule />));

describe("weighted compliance counts the frameworks in scope", () => {
  it("the same figure on Overview, Reports and the board pack, and a change of scope moves all three", () => {
    for (const [s, pct] of [[{ "posture-b": false, "posture-c": false }, 100], [{ "posture-c": false }, 33]] as const) {
      scope(s); expect(metrics().compliance).toBe(pct);
      for (const page of [overview(), reports()]) expect(tileOf(page)).toContain(`|${pct}%|`);
      expect(pack()).toContain(`Weighted compliance stands at ${pct}%`);
    }
  });
  it("a framework out of scope is in none of the readiness lists", () => {
    scope({ "posture-b": false });
    for (const page of [overview(), reports(), pack()]) { expect(page).toContain("Company baseline"); expect(page).not.toContain("Payments rules"); }
  });
  it("a snoozed framework in scope counts; one nobody has assessed is left out of the percentage and shown as Not assessed", () => {
    scope({}); fwEdits.set({ SNOOZE: { "posture-b": true } });
    expect(weightedCompliance()).toEqual({ pct: 33, about: "2 of 3 frameworks in scope assessed" }); // (100 x 3 + 11 x 9) / 12, without posture-c
    expect(frameworksInScope().map((f) => f.id)).toEqual(REQS);
    const html = pack(); expect(html).toMatch(/Privacy rules<\/span>.*?bp-bar-v">Not assessed</); expect(html).not.toContain('bp-bar-v">0%');
    expect(overview()).toMatch(/\|Privacy rules\|(Not assessed|[^%]*\|Not assessed)\|/);
  });
  it("without a framework in scope, or with none assessed, there is a dash and the reason, never 0%", () => {
    scope(Object.fromEntries(REQS.map((x) => [x, false]))); expect(weightedCompliance()).toEqual({ pct: null, about: "No frameworks in scope" });
    for (const page of [overview(), reports()]) { expect(tileOf(page)).toMatch(/^—\|No frameworks in scope\|/); expect(page).not.toContain("|0%|No"); }
    expect(pack()).toContain("Weighted compliance is not available: no frameworks in scope.");
    scope({ "posture-a": false, "posture-b": false }); expect(weightedCompliance()).toEqual({ pct: null, about: "Not assessed yet" });
  });
});

const issue = (n: number, sev: string, status = "Open", due = "Due 14d") => ({ id: `ISS-${n}`, title: `Issue number ${n}`, sev, status, owner: "O. Hart", due });
describe("open issues", () => {
  it("are counted the same everywhere: closed ones left out, critical ones shown", () => {
    DATA.issues = [issue(1, "Critical"), issue(2, "Medium", "Closed"), issue(3, "Low")] as typeof DATA.issues;
    expect(openIssuesBySeverity().map((x) => [x.label, x.value])).toEqual([["Critical", 1], ["High", 0], ["Medium", 0], ["Low", 1]]);
    expect(metrics().openIssues).toBe(2); expect(countFor("issues", "admin")).toBe(2);
    expect(overview()).toContain("|Open issues by severity|Critical|1|High|0|Medium|0|Low|1|"); expect(reports()).toMatch(/Open issues by severity\|.*\|Critical\|/);
  });
  it("the board pack lists the most severe first, then the earliest due, always every critical one, and says how many it lists", () => {
    DATA.issues = [...Array.from({ length: 10 }, (_, i) => issue(i + 1, "Low")), issue(11, "High", "Open", "Due 30d"), issue(12, "High", "Open", "Overdue 7d"), issue(13, "Critical")] as typeof DATA.issues;
    const items = demoBoardItems(() => true); expect(items.issues!.map((i) => i.id).slice(0, 4)).toEqual(["ISS-13", "ISS-12", "ISS-11", "ISS-1"]); expect(items.issues).toHaveLength(8);
    expect(pack()).toContain("8 of 13 open issues listed. The full list is in Issues.");
    DATA.issues = Array.from({ length: 11 }, (_, i) => issue(i + 1, "Critical")) as typeof DATA.issues;
    expect(demoBoardItems(() => true).issues).toHaveLength(11); expect(pack()).toContain("11 of 11 open issues listed.</p>");
    expect(listedIssues([{ sev: "Low" }, { sev: "High" }], () => NaN, 1)).toEqual([{ sev: "High" }]);
  });
  it("on the server the board pack and the posture report hold every critical issue, however old, and the totals", async () => {
    const co = new Company(); const ada = await co.member("Ada", "admin"); const due = (n: number) => new Date(co.clock + n * 86_400_000).toISOString().slice(0, 10);
    const add = (title: string, sev: string, d: number) => co.ok<{ id: string }>("POST", "ws/issues", { title, sev, ownerId: ada.id, due: due(d) }, ada);
    const { id: old } = await add("Backups are not encrypted", "Critical", 40); for (let i = 0; i < 11; i++) { await add(`Small finding ${i + 1}`, "Low", 20 - i); co.clock += 1000; }
    const r = body<{ issues: { id: string; title: string }[]; of: { issues: number; risks: number } }>(await co.call("POST", "ws/overview/board-pack", {}, ada));
    expect([r.issues[0].id, r.issues.length, r.of]).toEqual([old, 8, { issues: 12, risks: 0 }]); expect(r.issues.slice(1, 3).map((x) => x.title)).toEqual(["Small finding 11", "Small finding 10"]);
    const text = (await co.ok<{ content: string }>("POST", "ws/reports/generate", { name: "Executive security posture" }, ada)).content;
    expect(text).toContain("Backups are not encrypted"); expect(text).toContain("1 of 1 overdue or critical issues listed.");
  });
});
