import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EXTRA_DUTIES, dutiesOf, dutyReads, type Duty } from "@/lib/duties";
import { dutyDoes, recordedForAll, recordedOnly } from "@/lib/dutyEffect";
import { effectiveAll, DEFAULT_PLATFORM } from "@/lib/governance";
import { modAllowed } from "@/server/ws/common";
import { Company } from "./companyFixture";

/* A duty that opens and decides nothing for a member is labelled "Recorded only", worked out from the rules themselves (owner decision of
   2026-12-29; SOD_MATRIX section 25). Synthetic people and companies only. */
const settings = (tier: "standard" | "regulated", over: Record<string, string> = {}) => ({ ...effectiveAll({ ...DEFAULT_PLATFORM, tier }, { values: {}, delegates: [] }), ...over });
const who = (role: string, tier: "standard" | "regulated" = "standard", over: Record<string, string> = {}, extra: string[] = []) =>
  ({ role, tier, effective: dutiesOf(role, extra, tier).effective, settings: settings(tier, over), opens: (m: string) => modAllowed(role, m) });

describe("which duties are recorded only", () => {
  it("for a member on Standard: all but the four that decide something or read everything", () => {
    expect(EXTRA_DUTIES.filter((x) => !recordedOnly(who("employee")).includes(x)).sort()).toEqual(["compliance_lead", "internal_auditor", "privacy_officer", "risk_committee"]);
  });
  it("Privacy Officer and Compliance Lead decide personal data breaches, unless the company chose any other Company Admin", () => {
    const admins = { "incident.breachDecider": "admin" };
    for (const duty of ["privacy_officer", "compliance_lead"] as Duty[]) {
      for (const role of ["employee", "analyst", "owner"]) { expect(recordedOnly(who(role)), role + duty).not.toContain(duty); expect(recordedOnly(who(role, "standard", { "incident.breachDecider": "two" })), role + duty).not.toContain(duty); expect(recordedOnly(who(role, "standard", admins)), role + duty).toContain(duty); }
    }
    expect(recordedOnly(who("employee", "regulated"))).not.toContain("privacy_officer"); expect(recordedOnly(who("employee", "regulated", admins))).toContain("privacy_officer");
  });
  it("on Regulated, Compliance Lead decides programme requests", () => {
    expect(recordedOnly(who("employee", "regulated"))).not.toContain("compliance_lead"); expect(recordedOnly(who("employee", "regulated", { "incident.breachDecider": "admin" }))).not.toContain("compliance_lead");
  });
  it("Risk Manager counts for a Process Owner while the company names it for the second approval, and never for a member", () => {
    const named = { "risk.authority.medium": "risk_manager" };
    expect(recordedOnly(who("owner"))).toContain("risk_manager"); expect(recordedOnly(who("owner", "standard", named))).not.toContain("risk_manager");
    expect(recordedOnly(who("employee", "standard", named))).toContain("risk_manager");
  });
  it("Internal Auditor counts while there is a module the role does not open, by the rule the server reads with", () => {
    expect(dutyReads((m) => modAllowed("employee", m), ["internal_auditor"] as Duty[], "issues")).toBe(true);
    expect(dutyDoes(who("employee", "standard", {}, ["internal_auditor"]), "internal_auditor")).toBe(true);
  });
  it("a group's label is for every role its members can have", () => {
    const all = recordedForAll({ tier: "standard", settings: settings("standard"), opens: modAllowed });
    expect(all).toContain("control_tester"); expect(all).not.toContain("risk_committee");
    expect(recordedForAll({ tier: "standard", settings: settings("standard", { "risk.authority.medium": "risk_manager" }), opens: modAllowed })).not.toContain("risk_manager");
  });
});

describe("the label on the server and in the notice", () => {
  it("the member list says it per member, and the notice to the person says it too", async () => {
    const co = new Company(); const jordan = await co.member("Jordan", "admin"); const priya = await co.member("Priya", "employee");
    const list = await co.ok<{ members: { id: string; recordedOnly: string[] }[] }>("GET", "team/duties", {}, jordan);
    expect(list.members.find((m) => m.id === priya.id)!.recordedOnly).toContain("control_tester");
    await co.ok("POST", `team/members/${priya.id}/duties`, { duty: "control_tester", on: true }, jordan);
    expect(co.told(priya).filter((x) => /Control Tester/.test(x))).toEqual([expect.stringMatching(/gave you the Control Tester duty in .+\. It is recorded only: it does not open a module or let you decide anything yet, and your role stays the same\.$/)]);
  });
});

vi.mock("@/hooks/useLayer", async (orig) => ({ ...(await orig<object>()), useLayer: () => ({ toast: () => undefined, openModal: () => undefined }) }));
describe("the label on the screen", () => {
  it("the add dialog says so for the duty chosen", async () => {
    const { AddDuty } = await import("@/features/team/Duties");
    const m = { id: "u1", name: "Priya Nair", role: "employee", me: false, preset: [], extra: [], effective: [], inactive: [], pending: null };
    const def = { id: "control_tester", label: "Control Tester", help: "Responsible for testing controls.", extra: true, privileged: false };
    const html = (recorded: string[]) => renderToStaticMarkup(<AddDuty info={{ tier: "standard", duties: [def], toxic: [], members: [] }} m={{ ...m, recordedOnly: recorded }} close={() => undefined} />);
    expect(html(["control_tester"])).toMatch(/Control Tester \(recorded only\)[\s\S]*Recorded only\.<\/strong> This duty is kept/); expect(html([])).not.toMatch(/recorded only/i);
  });
});
