import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup as html } from "react-dom/server";
import { HBarList } from "@/components/ui";
import { ComplianceBand, ComplianceBandLegend } from "@/components/kit/ComplianceBand";
import { FW_BANDS } from "@/lib/frameworks";
import { RISK_APPETITE, ACCEPT_AUTH } from "@/lib/risk";
import {
  RISK_ACCEPT_AUTH, RISK_APPETITE_LABEL, RISK_APPETITE_SCORE, RISK_BOARD_LABEL, RISK_BOARD_THRESHOLD, RISK_OWNER_LEVEL, riskAcceptSodBlock,
  riskAuthorityText, riskRequiredAuthority,
} from "@/lib/rulesWs";
import { SOD } from "@/lib/sod";
import { ROLE_LABEL } from "@/lib/rules";
import { EXPORT_ROLE_LABEL } from "@/lib/exportPolicy";
import { ROLES, ROLE_MODS } from "@/lib/rbac";
import { memberRole } from "@/lib/teamRoles";
import { USER_ROLES } from "@/services/team";
import { JOIN } from "@/features/auth/authCopy";
import tenantUsers from "@/data/tenantUsers.json";
import RiskCrit from "@/features/risk/RiskCrit";
import { ImportError, importMessage } from "@/features/risk/import/parse";

/* Six owner decisions of 2026-12-06 (docs/architecture/SPEC_BOARDS.md sections 1.3, 4 and 11). Display and landing only: no rule changes here.
   The landing page (decision 5) is tested in rbac.test.ts, the compliance bands' cut-offs (decision 3) in frameworks.test.ts. */
const src = (f: string) => readFileSync(resolve(__dirname, "../../src", f), "utf8");

describe("1. risk appetite (watch level) and the Board threshold are named apart; neither number moves", () => {
  it("keeps appetite 11 and the Board threshold 15", () => {
    expect([RISK_APPETITE, RISK_APPETITE_SCORE]).toEqual([11, 11]);
    expect([SOD.RISK_BOARD_THRESHOLD, RISK_BOARD_THRESHOLD]).toEqual([15, 15]);
  });
  it("labels them so they cannot be confused", () => {
    expect(RISK_APPETITE_LABEL).toBe("Risk appetite (watch level)");
    expect(RISK_BOARD_LABEL).toBe("Board approval needed above 15");
  });
  it("the scoring criteria show both, each with what it means", () => {
    const m = html(<RiskCrit />);
    expect(m).toContain("Board approval needed above 15:</strong> a residual score of 15 or below can be accepted");
    expect(m).toContain("Risk appetite (watch level): 11.</strong> An open risk whose current score is 11 or more");
    expect(m).not.toContain("Acceptance threshold:");
  });
  it("no screen uses the bare label any more", () => {
    expect(src("features/risk/RiskDash.tsx")).not.toContain("Above appetite (High+)");
    expect(src("features/risk/RiskGov.tsx")).not.toContain('["Appetite", ');
    expect(src("data/helpArticles.ts")).not.toContain("Accepting a risk above appetite"); // a second person verifies above 15, not above appetite
    expect(src("features/team/SettingsTab.tsx")).toContain("Risk appetite statement"); // the descriptive setting is not the watch level
  });
});

describe("2. the ladder's lowest rung is an authority level, never the risk's own owner", () => {
  it("shows Risk owner as a level and leaves the stored ladder titles alone", () => {
    expect(riskAuthorityText("Risk owner")).toBe("Risk owner level (anyone with risk-owner authority except this risk's owner)");
    expect(riskAuthorityText("Department head")).toBe("Department head");
    expect(riskAuthorityText("Board / CEO")).toBe("Board / CEO");
    expect(RISK_ACCEPT_AUTH.Low).toBe("Risk owner"); expect(ACCEPT_AUTH.Low).toBe("Risk owner"); expect(riskRequiredAuthority(3)).toBe("Risk owner");
    expect(html(<RiskCrit />)).toContain(RISK_OWNER_LEVEL.replace("'", "&#x27;"));
  });
  it("the rule already refuses the risk's owner (and its last editor or submitter), at every level", () => {
    expect(riskAcceptSodBlock(true)).toBe("Segregation of duties: you own, edited or submitted this risk, so a different person must record its acceptance.");
    expect(riskAcceptSodBlock(false)).toBeNull();
    // owner decision 2026-12-18: whether the owner may record it is a governance setting (risk.ownerMayAccept, migration 0035); every other
    // case is refused as before, and the editor or submitter never records it alone (companyOwner/governance tests cover the setting)
    expect(src("server/ws/risk.ts")).toContain("if (!ownerPath) refuse(riskAcceptSodBlock(isOwner || contributed));");
  });
});

describe("3. compliance status bands: always a label and an icon with the colour", () => {
  it("a band shows its icon and word in its ink", () => {
    const m = html(<ComplianceBand p={80} />);
    expect(m).toContain("Largely compliant"); expect(m).toContain("var(--ok-ink)"); expect(m).toContain("<svg");
    expect(html(<ComplianceBand p={55} />)).toContain("Non-compliant");
  });
  it("the legend names all five bands with their ranges", () => {
    const m = html(<ComplianceBandLegend />);
    for (const b of FW_BANDS) { expect(m).toContain(b.label); expect(m).toContain(b.range); }
    expect(m).toContain('aria-label="Compliance status bands"');
  });
  it("a ranked bar with a status writes the icon after the value, the word as its tooltip and as a column of the data table", () => {
    const m = html(<HBarList title="Readiness" rows={[{ label: "ISO 27001", value: 72, text: "72%", tone: "warn", status: { label: "Partially compliant", icon: "clock" } }]} legend={<ComplianceBandLegend />} />);
    expect(m).toContain('title="Partially compliant"'); expect(m).toContain("<th scope=\"col\">Status</th>"); expect(m).toContain("<td>Partially compliant</td>");
    expect(m).toContain("Critically non-compliant"); // the legend
    expect(html(<HBarList title="Plain" rows={[{ label: "A", value: 1 }]} />)).not.toContain(">Status<"); // no status, no column
  });
});

describe("4. the employee role is shown as Member; its id stays employee", () => {
  it("every display name says Member", () => {
    expect(ROLE_LABEL.employee).toBe("Member"); expect(EXPORT_ROLE_LABEL.employee).toBe("Member");
    expect(ROLES.find((r) => r.id === "employee")).toMatchObject({ id: "employee", name: "Member", person: "Priya Nair" });
    expect(USER_ROLES).toContain("Member"); expect(USER_ROLES).not.toContain("Employee");
    expect(JSON.stringify(tenantUsers)).not.toContain('"role":"Employee"');
    expect(JOIN.sub).toContain("You join as a Member.");
  });
  it("the id, its module list and the staff-in-general word are unchanged", () => {
    expect(Object.keys(ROLE_MODS)).toContain("employee"); expect(Object.keys(ROLE_MODS)).not.toContain("member");
    expect(memberRole({ id: "X-1", name: "Synthetic Person" })).toBe("Member");
    expect(memberRole({ id: "X-2", name: "Synthetic Contractor", contractor: true })).toBe("Vendor Contact");
    expect(src("services/people.ts")).toContain('p.contractor ? "Contractor" : "Employee"'); // employment type, not the role
  });
});

describe("6. the risk import picker no longer offers .xls; a dropped .xls is still refused with a message", () => {
  it("accepts .xlsx and .csv only", () => {
    const accept = src("features/risk/import/ImportWizard.tsx").match(/type="file" data-focus accept="([^"]+)"/)![1].split(",");
    expect(accept).toEqual([".xlsx", ".csv", "text/csv", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]);
    expect(accept).not.toContain(".xls"); expect(accept).not.toContain("application/vnd.ms-excel");
  });
  it("keeps the refusal for an old .xls", () => {
    expect(src("features/risk/import/ImportWizard.tsx")).toContain('if (ext === "xls") { no(new ImportError("legacy-xls")); return; }');
    expect(importMessage(new ImportError("legacy-xls"))).toBe("Old .xls files are not supported. Save the sheet as .xlsx or CSV and import that.");
  });
});
