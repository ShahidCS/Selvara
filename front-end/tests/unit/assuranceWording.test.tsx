import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
const mode = vi.hoisted(() => ({ api: false }));
vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/", pathname: "/", push: async () => true }) }));
vi.mock("@/lib/rbac", async (load) => { const real = await load<typeof import("@/lib/rbac")>(); return Object.defineProperty({ ...real }, "API_ON", { get: () => mode.api, enumerable: true }); });
import { LayerProvider } from "@/components/shell/LayerProvider";
import { DATA } from "@/lib/data";
import { ROLES } from "@/lib/rbac";
import { sentence } from "@/lib/format";
import { appStore } from "@/lib/store";
import { boardPackHTML, demoBoardItems } from "@/features/overview/lib/boardPack";
import { metrics } from "@/lib/metrics";
import AuditsModule from "@/features/audits/AuditsModule";
import { EvidenceView } from "@/features/auditlog/EvidenceView";
import { IssueDetail } from "@/features/issues/IssueDetail";
import { reviewerPick } from "@/features/evidence/services/evidence";
import { peopleFor } from "@/components/kit/BulkAssign";
import { evidenceReviewerRoleBlock } from "@/lib/rulesWs";
import { promoteFinding } from "@/services/audits";

/* Labels say only what is true: a warning word needs something to warn about, a count its right plural, an issue its source, and a picker the
   people whom the server accepts. Synthetic data only. */
const kept = { risks: DATA.risks, controls: DATA.controls, vendors: DATA.vendors, audits: DATA.audits, issues: DATA.issues };
beforeEach(() => { appStore.set({ role: "admin" }); });
afterEach(() => { mode.api = false; Object.assign(DATA, kept); appStore.set({ role: "admin" }); });
const wrap = (x: React.ReactNode) => html(<LayerProvider>{x}</LayerProvider>);

describe("the board pack's tiles", () => {
  const tile = (label: string) => boardPackHTML("file", demoBoardItems(() => true)).split(/(?=<div class="bp-kpi(?: bp-kpi-(?:accent|warn|bad))?">)/).slice(1).map((x) => x.split("</div></div>")[0]).find((x) => x.includes(label)) ?? "";
  it("carry a warning word while there is something to warn about", () => {
    const m = metrics(); expect([m.aboveAppetite, m.overdueControls].every((n) => n > 0)).toBe(true);
    expect(tile("above appetite")).toContain("Watch"); expect(tile("Controls failing")).toContain("Needs action");
  });
  it("carry none at zero, and open risks none while all are within appetite", () => {
    DATA.controls = []; DATA.vendors = []; DATA.risks = []; for (const l of ["above appetite", "Controls failing", "Vendor reviews due"]) { expect(tile(l), l).not.toBe(""); expect(tile(l), l).not.toMatch(/Watch|Needs action/); }
  });
});

describe("counts and sentences", () => {
  it("one audit is one audit", () => {
    DATA.audits = kept.audits.slice(0, 1); expect(wrap(<AuditsModule />)).toContain("1 audit in total"); DATA.audits = kept.audits.slice(0, 2); expect(wrap(<AuditsModule />)).toContain("2 audits in total");
  });
  it("a typed reason ends with one full stop", () => { expect(sentence("The scan is unreadable. ")).toBe("The scan is unreadable."); expect(sentence("Page 2 is missing")).toBe("Page 2 is missing."); expect(sentence("Is this all?")).toBe("Is this all?"); expect(sentence(undefined)).toBe(""); });
  it("an empty exports register names what its package holds: the log, and in the demonstration the processing register too", () => {
    const p = () => wrap(<EvidenceView can onGenerate={() => undefined} />); expect(p()).toContain("current log and RoPA register"); mode.api = true; const live = p(); expect(live).toContain("seal the current log for an auditor"); expect(live).not.toContain("RoPA");
  });
});

describe("the source of an issue", () => {
  const issue = (over: object) => { DATA.issues = [{ id: "R-T1", title: "Synthetic", sev: "Low", status: "Open", owner: "Sample Owner", due: "Due 14d", ...over }, ...kept.issues] as never; return wrap(<IssueDetail id="R-T1" />); };
  it("an audit finding is named, with a link for a role with Audits and as text for others", () => {
    const p = issue({ source: "AUD-12/F-3" }); expect(p).toContain("<dt>Source</dt>"); expect(p).toMatch(/<a[^>]*href="\/ws\/audits\/AUD-12"[^>]*>Audit finding F-3, AUD-12<\/a>/);
    appStore.set({ role: "analyst" }); const q = issue({ source: "AUD-12/F-3" }); expect(q).toContain("Audit finding F-3, AUD-12"); expect(q).not.toContain("/ws/audits/");
  });
  it("any other source is shown as stored, and an issue without one has no such line", () => {
    expect(issue({ source: "AI signal S-1 on AI-01" })).toContain("AI signal S-1 on AI-01"); expect(issue({})).not.toContain("<dt>Source</dt>");
  });
  it("an accepted finding gives its issue that source in the demonstration too", async () => {
    DATA.audits = [{ id: "AUD-T1", name: "Synthetic", stage: "Fieldwork", lead: "Internal, Sample Owner", findings: [{ id: "F-1", title: "Synthetic finding", sev: "Low", status: "Open" }], pbc: [], irs: [], tests: [] }] as never; DATA.issues = [...kept.issues];
    const r = await promoteFinding("AUD-T1", "F-1"); expect((DATA.issues as { id: string; source?: string }[]).find((i) => i.id === r!.iid)?.source).toBe("AUD-T1/F-1");
  });
});

describe("the evidence reviewer picker", () => {
  const people = (["admin", "owner", "analyst", "employee", "auditor"] as const).map((role) => ({ id: `u-${role}`, name: `Sample ${role}`, role }));
  it("offers only the roles that review evidence, in both builds", () => {
    expect(peopleFor(reviewerPick(), people).map((m) => m.role)).toEqual(["admin", "owner", "analyst"]);
    const base = (name: string) => ROLES.find((r) => r.person === name)!.id.replace(/2$/, ""); const names = reviewerPick().demoPeople;
    expect(names.length).toBeGreaterThan(1); for (const n of names) expect(evidenceReviewerRoleBlock(n, base(n)), n).toBeNull();
  });
  it("another picker offers everyone", () => { expect(peopleFor({}, people)).toHaveLength(5); });
});
