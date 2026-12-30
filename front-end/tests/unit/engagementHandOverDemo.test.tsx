import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { AuditReportBody } from "@/features/audits/AuditModals";
import * as svc from "@/services/audits";
import { activityOf } from "@/services/activity";

/* The demonstration follows the server's rules (owner decision 2026-12-29): what a new lead auditor sees of earlier work, and how long the audit
   log is shared. The report on the screen has the sections of the file. AUD-05 is led by F. Vega and has one test and one accepted finding. */
const seed = JSON.stringify(DATA.audits); const as = (role: string) => appStore.set({ role });
afterEach(() => { DATA.audits = JSON.parse(seed); as("super"); });
const audit = (id: string) => svc.findAudit(id)!; const mine = () => svc.visibleAudits().find((a) => a.id === "AUD-05")!;
const last = (action: string) => WS_AUDIT.filter((e) => e.action === action).at(-1)!.target;

describe("demonstration: a new lead auditor and earlier work", () => {
  it("the grant dialog names who can lead, what they will see and what they will not", () => {
    as("admin"); expect(svc.leadCandidates(audit("AUD-05")).map((p) => p.name)).toEqual(["F. Vega", "Morgan Blake"]); expect(svc.leadCandidates(audit("AUD-01")).map((p) => p.name)).toEqual(["Morgan Blake"]);
    expect(svc.earlierWorkFor(audit("AUD-05"), "F. Vega")).toBe(""); expect(svc.earlierWorkFor(audit("AUD-05"), "Morgan Blake")).toBe("1 control test");
    expect(svc.grantShows(audit("AUD-05"))).toEqual(["The engagement, its framework (-) and its requests to the company (1)", "No shared records yet", "Findings the company accepted (1)", "None of the audit log"]);
  });
  it("they see it only when it is handed over: list, report and Activity", async () => {
    as("admin"); await svc.grantAuditorAccess("AUD-05"); audit("AUD-05").irs.push({ id: "IR-01", item: "Rules of engagement", by: "F. Vega", at: "2026-10-02", status: "Open", response: "" });
    await svc.respondInformationRequest("AUD-05", "IR-01", "Signed on the first day"); await svc.revokeAuditorAccess("AUD-05", "The testing firm changed its people");
    await svc.grantAuditorAccess("AUD-05", "Morgan Blake"); expect(audit("AUD-05").lead).toBe("External, Morgan Blake");
    expect(last("audit.auditor.access.granted")).toBe("AUD-05 Penetration test 2026 → Morgan Blake; earlier work not handed over: 1 information request, 1 control test");
    as("auditor"); expect([mine().irs, mine().tests, mine().findings.map((f: { id: string }) => f.id), mine().earlierHeld]).toEqual([[], [], ["F-03"], true]);
    await expect(svc.closeInformationRequest("AUD-05", "IR-01")).rejects.toThrow("Request not found.");
    expect(await svc.exportReport("AUD-05")).not.toMatch(/IR-01|T-05/); expect(JSON.stringify((await activityOf("audit", "AUD-05")).entries)).not.toContain("IR-01");
    as("admin"); expect(audit("AUD-05").irs).toHaveLength(1); expect(JSON.stringify((await activityOf("audit", "AUD-05")).entries)).toContain("IR-01");
    await svc.revokeAuditorAccess("AUD-05", "The scope changed for this year"); await svc.grantAuditorAccess("AUD-05", "Morgan Blake", "", true);
    as("auditor"); expect(mine().irs).toHaveLength(1); expect(await svc.exportReport("AUD-05")).toContain("Rules of engagement");
  });
  it("auditors read that somebody's access ended, never why; management reads the reason", async () => {
    const texts = async () => [JSON.stringify((await activityOf("audit", "AUD-05")).entries), ...(appStore.get().role === "auditor" ? [JSON.stringify((await svc.readSharedLog("AUD-05")).entries)] : [])];
    as("admin"); await svc.grantAuditorAccess("AUD-05"); await svc.assignAuditor("AUD-05", "Morgan Blake"); await svc.removeAssignedAuditor("AUD-05", "Morgan Blake", "The assignment was given to a colleague");
    await svc.revokeAuditorAccess("AUD-05", "The testing firm changed its people"); await svc.grantAuditorAccess("AUD-05", "Morgan Blake"); const day = WS_AUDIT.at(-1)!.at.slice(0, 10); await svc.setLogShare("AUD-05", { from: day, to: day });
    as("auditor"); const seen = await texts(); expect(seen).toHaveLength(2);
    for (const t of seen) { expect(t).not.toMatch(/given to a colleague|changed its people/); expect(t).toMatch(/Morgan Blake removed by [^"]*; reason withheld"/); expect(t).toMatch(/the engagement stays at [^"]*; reason withheld"/); }
    as("admin"); const [all] = await texts(); expect(all).toContain("given to a colleague"); expect(all).toContain("changed its people");
  });
  it("the audit log is shared for one access only, and its end is recorded", async () => {
    as("admin"); await svc.grantAuditorAccess("AUD-01"); await svc.setLogShare("AUD-01", { from: "2026-10-01", to: "2026-10-31" }); await svc.revokeAuditorAccess("AUD-01", "The audit firm changed its people");
    // the dialog leaves out a period that was shared for an access that has ended, as the server's grant does
    expect(svc.grantShows({ ...audit("AUD-01"), access: { status: "ended", endedAt: "2026-11-05", endedAtStamp: "2026-11-05 10:00" }, logShare: { from: "2026-10-01", to: "2026-10-31", at: "2026-11-01 09:00" } })).toContain("None of the audit log");
    expect(svc.grantShows({ ...audit("AUD-01"), access: { status: "ended", endedAt: "2026-11-05", endedAtStamp: "2026-11-05 10:00" }, logShare: { from: "2026-10-01", to: "2026-10-31", at: "2026-11-06 09:00" } })).toContain("The audit log from 2026-10-01 to 2026-10-31");
    expect(svc.logShareOf(audit("AUD-01"))).toBeNull(); expect(last("audit.log.unshared")).toBe("AUD-01 ISO 27001 surveillance: audit log 2026-10-01 to 2026-10-31; auditor access ended");
  });
});

it("the report on the screen has the sections of the file, with the draft findings it leaves out", async () => {
  as("admin"); await svc.grantAuditorAccess("AUD-06"); as("auditor"); await svc.draftFinding("AUD-06", { title: "Two leavers kept their access", sev: "High", rec: "" }); as("admin");
  const file = await svc.exportReport("AUD-06"); const screen = renderToStaticMarkup(<AuditReportBody id="AUD-06" />);
  for (const x of ["Engagement", "Requests (PBC)", "Information requests", "Control tests", "Evidence verdicts", "Findings", "Type and period: not set", "Draft findings left out of this report: 1"]) { expect(file, x).toContain(x); expect(screen, x).toContain(x); }
  expect(file + screen).not.toContain("Two leavers");
});
