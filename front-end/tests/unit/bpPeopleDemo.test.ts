import "./demoConfirm";
import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { approvals } from "@/lib/approvals";
import { CONTRACTOR_EMAIL_TAKEN } from "@/lib/contractors";
import { addContractor, findPerson, isPrivilegedPerson, offboardPerson, offboardPreview, offboardReceivers, saveContractorDetails } from "@/services/people";
import { changeMemberRole, inviteMember, requestTrustedNet, resumeMember, suspendMember } from "@/services/team";
import { placeHold, requestRelease, RETENTION, setRetention } from "@/features/team/services/governance";
import { eligibleApprovers } from "@/services/mfa";
import { teamAskedText } from "@/lib/requestPath";
import { demoNoticesFor } from "@/lib/demoNotices";
import { resumedText, roleChangedText } from "@/lib/memberNotices";
import { memberRole } from "@/lib/teamRoles";

/* BP-017, BP-019 and BP-028 in the demonstration build: the same rules as the server (bpPeople.test.ts). Synthetic data only. */
afterEach(() => { approvals.set({ list: [] }); for (const p of DATA.people) delete p.suspended; appStore.set({ role: "admin" }); });
const members = () => DATA.people.filter((p) => !p.contractor);
const plain = () => members().find((p) => !isPrivilegedPerson(p))!; const owen = () => members().find((p) => p.name === "Owen Hart")!;
const run = async <T,>(f: () => T | Promise<T>) => f(); // a refusal may be thrown at once
const logged = (a: string) => WS_AUDIT.filter((e) => e.action === a).at(-1)?.target;

describe("demonstration: suspending and resuming (BP-028)", () => {
  it("an admin suspends with a reason; never themselves or the Company Owner; a member without privileged access is resumed at once", async () => {
    appStore.set({ role: "admin" }); const p = plain(); const why = "Unusual sign-ins are being checked";
    await expect(run(() => suspendMember(p.id, "short"))).rejects.toThrow(/reason/i); expect(p.suspended).toBeUndefined();
    const me = members().find((x) => x.name === "Jordan Avery")!; await expect(run(() => suspendMember(me.id, why))).rejects.toThrow();
    expect(await suspendMember(p.id, why)).toEqual({ status: "Suspended" }); expect(logged("member.suspended")).toBe(`${p.name}; reason: ${why}`);
    await expect(run(() => suspendMember(p.id, why))).rejects.toThrow("This member is already suspended.");
    expect(await resumeMember(p.id, "The sign-ins were their own")).toEqual({ pending: false }); expect(p.suspended).toBeUndefined();
    appStore.set({ role: "employee" }); await expect(run(() => suspendMember(p.id, why))).rejects.toThrow();
  });
  it("a privileged person is resumed only through a second admin", async () => {
    appStore.set({ role: "admin" }); const p = owen(); await suspendMember(p.id, "Lost laptop, checking the account");
    expect(await resumeMember(p.id, "The laptop was found, all clear")).toEqual({ pending: true }); expect(p.suspended).toBeTruthy();
    await expect(run(() => resumeMember(p.id, "The laptop was found, all clear"))).rejects.toThrow("already awaiting approval");
  });
});

describe("demonstration: contractors and offboarding (BP-017, BP-019)", () => {
  it("a new contractor needs a unique email, a company, a sponsor and an end date; the details can be changed later", async () => {
    appStore.set({ role: "admin" }); const sponsor = owen();
    const ok = { email: "sam.reed@partner.example", company: "Partner Consulting", vendorId: "", sponsorId: sponsor.id, endDate: new Date(Date.now() + 60 * 86400_000).toISOString().slice(0, 10) };
    const base = { name: "Sam Reed", role: "Tester", dept: "" }; const n = DATA.people.length;
    const p = members().find((x) => x.id !== sponsor.id)!; const role = p.wsRole; p.wsRole = "External Auditor";
    await expect(run(() => addContractor({ ...base, ...ok, sponsorId: p.id }))).rejects.toThrow(/^Choose a sponsor/); if (role) p.wsRole = role; else delete p.wsRole; // an outside role
    for (const bad of [{ email: "" }, { company: "" }, { sponsorId: "" }, { endDate: "" }]) await expect(run(() => addContractor({ ...base, ...ok, ...bad }))).rejects.toThrow();
    expect(DATA.people.length).toBe(n);
    const { id } = await addContractor({ ...base, ...ok }); expect(findPerson(id)!.details).toMatchObject({ email: ok.email, sponsor: sponsor.name });
    await expect(run(() => addContractor({ ...base, name: "Someone Else", ...ok }))).rejects.toThrow(CONTRACTOR_EMAIL_TAKEN);
    await saveContractorDetails(id, { ...ok, company: "Another Firm" }); expect(findPerson(id)!.details.company).toBe("Another Firm");
    expect((await offboardPreview(sponsor.id)).contractors).toBeGreaterThanOrEqual(1); // counted before the sponsor is offboarded
    DATA.people.splice(DATA.people.findIndex((p) => p.id === id), 1);
  });
});

describe("demonstration: the person a change of access is about", () => {
  it("reads in the app that their role changed or their access was resumed, never that they were suspended", async () => {
    appStore.set({ role: "admin" }); const p = plain(); const was = p.wsRole; const from = memberRole(p); const mine = () => demoNoticesFor(p.name).map((n) => n.text);
    await suspendMember(p.id, "Unusual sign-ins are being checked"); expect(mine().filter((t) => /suspended/.test(t))).toEqual([]);
    const n = mine().length; await resumeMember(p.id, "The sign-ins were their own"); expect(mine()[0]).toBe(resumedText("this company")); expect(mine().length).toBeLessThanOrEqual(n + 1);
    const to = from === "Risk Analyst" ? "Member" : "Risk Analyst"; await changeMemberRole(p.id, to); expect(mine()[0]).toBe(roleChangedText("this company", from, to));
    if (was) p.wsRole = was; else delete p.wsRole;
  });
});

describe("demonstration: a Team request that waits for another admin", () => {
  it("is told to the other admins, never to the person who asked or the one it is about", async () => {
    appStore.set({ role: "admin" }); const p = owen(); const asked = (name: string) => demoNoticesFor(name).filter((n) => /asked to/.test(n.text)).map((n) => [n.text, n.path]); const others = eligibleApprovers(["admin"]); expect(others.length).toBeGreaterThan(0);
    await inviteMember({ email: "new.owner@company.example", role: "Process Owner" }); await suspendMember(p.id, "Lost laptop, checking the account"); await resumeMember(p.id, "The laptop was found, all clear");
    await requestTrustedNet("203.0.113.0/24", "Head office"); const r = RETENTION[0]; setRetention(r.id, r.months + 12, "Longer for a review"); setRetention(r.id, r.months - 12, "The review is over");
    placeHold(r.id, "Regulator asked to keep it"); requestRelease(r.id, "The matter is closed");
    const list = approvals.get().list.filter((a) => a.kind.startsWith("team-")).map((a) => [teamAskedText("Jordan Avery", a.title), "/ws/team/members"]); expect(list).toHaveLength(5);
    for (const n of others) expect(asked(n).sort()).toEqual([...list].sort()); for (const n of ["Jordan Avery", p.name]) expect(asked(n)).toEqual([]);
  });
});

describe("demonstration: who receives a leaver's work", () => {
  it("only active company admins and process owners other than the leaver are offered, and anyone else is refused", async () => {
    appStore.set({ role: "admin" }); const p = plain(); const list = offboardReceivers(p.id);
    expect(list.length).toBeGreaterThan(1); expect(list.map((x) => memberRole(findPerson(x.id))).every((r) => ["Company Admin", "Process Owner"].includes(r))).toBe(true);
    expect(offboardReceivers(owen().id).map((x) => x.name)).not.toContain("Owen Hart");
    owen().suspended = { at: 1, reason: "Unusual sign-ins" }; expect(offboardReceivers(p.id).map((x) => x.name)).not.toContain("Owen Hart");
    const other = members().find((x) => x.id !== p.id && memberRole(x) === "Member")!;
    for (const to of [other.id, p.id, ""]) await expect(run(() => offboardPerson(p.id, to))).rejects.toThrow("Transfer owned items to an admin or owner (not the person being offboarded).");
    expect(findPerson(p.id)).toBeTruthy();
  });
});
