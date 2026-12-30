import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LayerProvider } from "@/components/shell/LayerProvider";
import { MemberRecoveryForm, MemberResetForm, PendingApprovals } from "@/features/mfa";
import { ADMIN_AUDIT } from "@/lib/adminAudit";
import { decideApproval, whyCannotDecide, withdrawApproval } from "@/lib/approvalFlow";
import { approvals } from "@/lib/approvals";
import { ASSISTED_RESETS, PLATFORM_STAFF, RESET_ASSISTED_BLOCK, RESET_ASSISTED_NOTE, RESET_NOW_YOURS } from "@/lib/assistedReset";
import { WS_AUDIT } from "@/lib/audit";
import { DATA } from "@/lib/data";
import { demoNoticesFor } from "@/lib/demoNotices";
import { elevationActive, endElevation, startElevation } from "@/lib/elevation";
import { adminDecisionsFor } from "@/lib/notifications";
import { RECOVERY_REASONS } from "@/lib/passwordRecovery";
import { isSamePerson } from "@/lib/sod";
import { appStore } from "@/lib/store";
import { linkUntil } from "@/services/mfa";
import { requestMemberMfaReset, requestPasswordRecovery } from "@/services/people";

vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/ws/people", pathname: "/", push: async () => true }) }));

/* The demonstration follows the server's rule for an ordinary member whose reset nobody else in the company could approve (assistedReset.test.ts).
   Synthetic people only. */
const as = (role: string) => appStore.set({ role }); const last = () => approvals.get().list[0]; const WHY = "Checked with the company on a call"; let was: typeof DATA.people;
const f = (reason: string, approver = "") => ({ checks: { callback: true, sponsor: true, idCheck: true }, reason, reasonText: "Called back on the number on file", ticket: "SEC-9", approver });
const reset = (approver = "", personId = "PT-2") => requestMemberMfaReset({ ...f("Lost authenticator device", approver), personId });
const recover = () => requestPasswordRecovery({ ...f(RECOVERY_REASONS[0]), personId: "PT-1" });
const away = (name: string, on = true) => { const p = DATA.people.find((x) => x.id === `PT-${name}`); if (on && !p) DATA.people.push({ id: `PT-${name}`, name, role: "Member", dept: "Support", device: "Compliant", mfa: true, suspended: { at: Date.now(), reason: "On leave" } }); else if (p) DATA.people.splice(DATA.people.indexOf(p), 1); };
const html = (x: React.ReactElement) => renderToStaticMarkup(<LayerProvider>{x}</LayerProvider>);
const elevate = () => { as("super"); if (!elevationActive()) expect(startElevation("super", "Deciding assisted requests today", 30, "OPS-12").ok).toBe(true); };
const row = (action: string) => WS_AUDIT.filter((x) => x.action === action).at(-1)!;
beforeEach(() => { was = DATA.people; approvals.set({ list: [] }); as("admin");
  DATA.people = [...was.filter((p) => !["Casey Morgan", "Owen Hart", "Taylor Reed"].includes(p.name)), { id: "PT-1", name: "Ash Test", role: "Member", dept: "Support", device: "Compliant", mfa: false }, { id: "PT-2", name: "Kai Test", role: "Member", dept: "Support", device: "Compliant", mfa: true }];
  for (const n of ["Casey Morgan", "Owen Hart", "Taylor Reed"]) away(n); });
afterEach(() => { endElevation(); as("admin"); DATA.people = was; });

describe("a member's reset that nobody else in the company could approve, in the demonstration", () => {
  it("is decided by an elevated super admin with a reason, and the company reads Selvara platform staff", async () => {
    await reset(); const a = last(); expect(a.payload.approver).toBe(""); expect(row("person.mfa.reset.requested").target).toContain(`${PLATFORM_STAFF} decide it (platform-assisted)`);
    expect(whyCannotDecide(a)).not.toBeNull(); as("support"); expect(whyCannotDecide(a)).not.toBeNull(); as("super"); expect(whyCannotDecide(a)).toMatch(/Elevate/); expect(adminDecisionsFor("super").map((x) => x.a.id)).toContain(a.id);
    elevate(); expect(() => decideApproval(a.id, true, "short")).toThrow(/10 characters/); decideApproval(a.id, true, WHY);
    expect(DATA.people.find((p) => p.id === "PT-2")!.mfa).toBe(false); expect(row("person.mfa.reset")).toMatchObject({ actor: PLATFORM_STAFF }); expect(row("person.mfa.reset").target).toContain(`approved by ${PLATFORM_STAFF}`); expect(JSON.stringify(row("person.mfa.reset"))).not.toContain("Dana");
    expect(ADMIN_AUDIT.some((x) => x.action === "platform.assist.approved" && JSON.stringify(x).includes(WHY))).toBe(true);
    const told = demoNoticesFor("Jordan Avery").find((x) => x.text.includes("Kai Test"))!; expect(told.path).toBe("/ws/people"); expect(told.text).toContain(PLATFORM_STAFF); expect(told.text).not.toContain("Dana");
    as("admin"); const page = html(<PendingApprovals kinds={[...ASSISTED_RESETS]} />); expect(page).toContain(PLATFORM_STAFF); expect(page).not.toContain("Dana");
  });
  it("a password recovery too, and a rejection changes nothing", async () => {
    await recover(); const a = last(); elevate(); decideApproval(a.id, false, WHY); expect(row("person.password.recovery.rejected")).toMatchObject({ actor: PLATFORM_STAFF }); expect(linkUntil(a)).toBeNull();
    as("admin"); await recover(); elevate(); decideApproval(last().id, true, WHY); expect(linkUntil(last())).not.toBeNull(); expect(row("person.password.recovery").target).toContain(PLATFORM_STAFF);
  });
  it("when somebody could approve it meanwhile Selvara decides neither way, and the company asks again", async () => {
    await reset(); const a = last(); await expect(reset()).rejects.toThrow(/already pending/); away("Owen Hart", false); elevate();
    for (const yes of [true, false]) expect(() => decideApproval(a.id, yes, WHY)).toThrow(/Selvara does not decide it/); expect(a.status).toBe("Pending"); expect(DATA.people.find((p) => p.id === "PT-2")!.mfa).toBe(true);
    as("admin"); expect(html(<PendingApprovals kinds={[...ASSISTED_RESETS]} />)).toContain(RESET_NOW_YOURS); await expect(reset()).rejects.toThrow(/named approver/); expect(a.status).toBe("Pending");
    await reset("Owen Hart"); expect(a.status).toBe("Withdrawn"); expect(last()).toMatchObject({ status: "Pending", domain: "ws", approverRoles: ["admin", "owner"] });
  });
  it("somebody privileged keeps two approvers of their company, and the requester withdraws without an elevation", async () => {
    DATA.access.push({ id: "AC-T", user: "Kai Test", system: "Cloud", level: "Admin", status: "Active", granted: "2026-01-05" });
    try { await expect(reset()).rejects.toThrow(/needs 2 eligible approver/); expect(html(<MemberResetForm personId="PT-2" close={() => {}} />)).not.toContain(RESET_ASSISTED_NOTE); } finally { DATA.access.pop(); }
    await reset(); expect(withdrawApproval(last().id).status).toBe("Withdrawn"); expect(row("person.mfa.reset.withdrawn").actor).toBe("Jordan Avery");
  });
  it("is checked again at the decision, as on the server: the person, their access and whoever asked", async () => {
    const no = (re: RegExp, a = last()) => { elevate(); expect(() => decideApproval(a.id, true, WHY)).toThrow(re); expect(a.status).toBe("Pending"); as("admin"); };
    for (const ask of [reset, recover]) {
      approvals.set({ list: [] }); await ask(); const p = DATA.people.find((x) => x.name === last().subject)!;
      p.suspended = { at: Date.now(), reason: "On leave" }; no(/not an active member of the company\. Reject this request/); delete p.suspended;
      p.wsRole = "Process Owner"; no(/holds privileged access now.*Reject this request/); delete p.wsRole;
      const asker = DATA.people.find((x) => isSamePerson(x.name, "Jordan Avery"))!; const role = asker.wsRole; asker.wsRole = "Member"; no(/Jordan Avery is no longer an active admin of the company/); if (role) asker.wsRole = role; else delete asker.wsRole;
      elevate(); decideApproval(last().id, true, WHY); expect(last().status).toBe("Approved"); as("admin");
    }
  });
  it("an admin who takes over from the one who asked asks again, also when nobody else could approve theirs", async () => {
    await reset(); const a = last(); away("Casey Morgan", false); away("Jordan Avery"); as("admin2"); expect(html(<PendingApprovals kinds={[...ASSISTED_RESETS]} />)).toContain(RESET_NOW_YOURS);
    await reset(); expect(a.status).toBe("Withdrawn"); expect(last()).toMatchObject({ status: "Pending", domain: "admin", requestedBy: "Casey Morgan" }); await expect(reset()).rejects.toThrow(/already pending/);
  });
  it("Platform Support does not see it", async () => {
    await reset(); as("support"); const page = html(<PendingApprovals kinds={[...ASSISTED_RESETS]} assisted />); expect(page).not.toContain("Kai Test"); expect(page).not.toContain("SEC-9"); as("super"); expect(html(<PendingApprovals kinds={[...ASSISTED_RESETS]} assisted />)).toContain("Kai Test");
  });
  it("the forms and the pages say who decides", async () => {
    for (const x of [<MemberResetForm key="a" personId="PT-2" close={() => {}} />, <MemberRecoveryForm key="b" personId="PT-1" close={() => {}} />]) { const t = html(x); expect(t).toContain(RESET_ASSISTED_NOTE); expect(t).not.toContain("Named second approver"); expect(t).toContain(`${PLATFORM_STAFF} must approve`); }
    await reset(); expect(html(<PendingApprovals kinds={[...ASSISTED_RESETS]} />)).toContain(RESET_ASSISTED_BLOCK); elevate(); expect(html(<PendingApprovals kinds={[...ASSISTED_RESETS]} assisted />)).toContain(`Approve ${last().id}`);
    as("admin"); away("Owen Hart", false); expect(html(<MemberResetForm personId="PT-2" close={() => {}} />)).toContain("Named second approver");
  });
});
