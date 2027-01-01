import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
const mode = vi.hoisted(() => ({ api: false }));
vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/", pathname: "/", push: async () => true }) }));
vi.mock("@/lib/rbac", async (load) => { const real = await load<typeof import("@/lib/rbac")>(); return Object.defineProperty({ ...real }, "API_ON", { get: () => mode.api, enumerable: true }); });
import { LayerProvider } from "@/components/shell/LayerProvider";
import { DATA } from "@/lib/data";
import { setModState, appStore } from "@/lib/store";
import { getActor } from "@/lib/sod";
import { AuditDetail } from "@/features/audits/AuditDetail";
import * as forms from "@/features/audits/EngagementForms";

const TestFacts = forms.TestFacts;
/* The engagement's page shows what its reader may act on: the button that completes it, the facts kept with a control test, who drafted a
   finding, a snapshot's download, and an issue number that opens only for a role with Issues. Synthetic data only. */
const base = { id: "AUD-T1", name: "Synthetic engagement", fw: "-", auditor: "Sample Firm", lead: "Sample Firm, Sample Auditor", stage: "Reporting", scope: "All", period: "2026", progress: 80, opened: "2026-10-01",
  pbc: [], irs: [], tests: [], findings: [], auditorAccess: "none", populationsFrozen: false, shared: { controls: [], evidence: [], policies: [] } };
const put = (over: object) => { DATA.audits.push({ ...base, ...over } as never); };
const page = (tab: string) => { setModState("audits.tab", tab); return html(<LayerProvider><AuditDetail id="AUD-T1" /></LayerProvider>); };
beforeEach(() => { appStore.set({ role: "admin" }); });
afterEach(() => { mode.api = false; appStore.set({ role: "admin" }); setModState("audits.tab", "over"); DATA.audits = DATA.audits.filter((a: { id: string }) => a.id !== "AUD-T1"); });
const primary = (p: string) => p.match(/<button class="btn btn-primary"[^>]*>.*?<\/button>/)?.[0] ?? "";

describe("completing the engagement", () => {
  it("the main button is the one that also ends the auditor's access while that is live", () => {
    put({ auditorAccess: "granted" }); expect(primary(page("pbc"))).toContain("Complete &amp; end auditor access</button>");
  });
  it("with a drafted finding waiting it is disabled and says so", () => {
    put({ auditorAccess: "granted", findings: [{ id: "F-1", title: "Synthetic", sev: "Low", status: "Draft" }] }); const b = primary(page("pbc"));
    expect(b).toContain("disabled"); expect(b).toContain("await a management decision");
  });
  it("without live access it completes, and before the last stage it moves on", () => {
    put({}); expect(primary(page("pbc"))).toContain("Complete engagement</button>"); DATA.audits.pop();
    put({ stage: "Fieldwork", auditorAccess: "granted" }); expect(primary(page("pbc"))).toContain("Move to Reporting</button>");
  });
  it("a completed engagement no longer says that its records are frozen, or how to end access", () => {
    put({ stage: "Complete", auditorAccess: "ended", populationsFrozen: true }); const p = page("over");
    expect(p).toContain("Engagement closed and locked."); expect(p).not.toContain("until it is complete"); expect(p).not.toContain("ends it now without completing");
    DATA.audits.pop(); put({ stage: "Reporting", populationsFrozen: true }); expect(page("over")).toContain("until it is complete");
  });
});

describe("control tests", () => {
  const t = { id: "ET-1", ctrl: "GOV-1", procedure: "Inspect the sampled approvals", population: 60, sample: 45, seed: "abc123", picked: Array.from({ length: 45 }, (_, i) => i + 1), result: "Pass", note: "", by: "Sample Auditor", at: "2026-11-02", resultBy: "Sample Lead", resultAt: "2026-11-05" };
  it("have a details button for the sampled items, the seed, the tester and the date", () => {
    put({ tests: [t] }); expect(page("tests")).toMatch(/<button[^>]*aria-label="Details: ET-1"/);
    const d = html(<TestFacts t={t} />); for (const x of ["abc123", "44, 45", "Sample Auditor, 2026-11-02", "Sample Lead, 2026-11-05"]) expect(d).toContain(x);
  });
  it("without a stored sample have none", () => { put({ tests: [{ id: "T-1", ctrl: "GOV-1", result: "Pass", note: "Synthetic" }] }); expect(page("tests")).not.toContain("Details: T-1"); });
});

describe("findings", () => {
  const f = { id: "F-1", title: "Synthetic finding", sev: "Low", status: "Open", issue: "R-1", draftedBy: "Sample Auditor" };
  it("name who drafted them after management accepted them too", () => {
    put({ findings: [f, { ...f, id: "F-2", draftedBy: undefined }] }); const p = page("findings"); expect(p).toContain("Drafted by"); expect(p).toContain("<td>Sample Auditor</td>");
  });
  it("link the issue for a role with Issues; an External Auditor reads its number only", () => {
    put({ findings: [f] }); expect(page("findings")).toContain('href="/ws/issues/R-1"');
    appStore.set({ role: "auditor" }); Object.assign(DATA.audits.at(-1) as object, { auditorAccess: "granted", auditor: getActor().name, lead: `External, ${getActor().name}` });
    const p = page("findings"); expect(p).toContain("R-1"); expect(p).not.toContain("/ws/issues/R-1");
  });
});

describe("a shared risk register snapshot", () => {
  const snap = { id: "RS-001", at: "2026-10-05", count: 4, scope: "All risks", hash: "0".repeat(64) };
  it("can be downloaded from the shared items, by the roles that may read it", () => {
    put({ sharedSnapshots: ["RS-001"], snapshots: [snap] }); mode.api = true;
    const b = () => page("shared").match(/<button[^>]*aria-label="Download RS-001"[^>]*>/)?.[0] ?? ""; expect(b()).not.toBe(""); expect(b()).not.toContain("disabled");
    appStore.set({ role: "owner" }); expect(b()).toContain("disabled");
  });
});
