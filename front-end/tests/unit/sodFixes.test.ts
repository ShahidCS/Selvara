import { afterEach, describe, expect, it, vi } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { approvals } from "@/lib/approvals";
import { memberRole } from "@/lib/teamRoles";
import { changeMemberRole } from "@/services/team";
import { evInit, removeAttachment, requestDelete, whyCannotRemoveFile } from "@/features/evidence/services/evidence";
import { placeHold } from "@/features/team/services/governance";
import { assignOwner, confirmEu, saveEuDraft, toggleReview } from "@/features/ai/services/ai";
import { aiFind } from "@/features/ai/lib/ai";
import { setIssueStatus, updateIssue } from "@/features/issues/services/issues";
import { createPolicy, decideException, emergencyPublish, lapseEmergencies, liveVersion, openException, polInit, savePolicy } from "@/features/policies/services/policies";
import { externalRecipients } from "@/features/reports/services/reports";
import { reviewHasPrivileged } from "@/services/access";
import { API, createKey, KEY_REVEAL_MIN, revealKey } from "@/features/api/services/api";
import { decideApproval } from "@/lib/approvalKit";
import { WS_AUDIT } from "@/lib/audit";
import "./demoConfirm";

/* The demonstration build follows the same two rules as the server (tests/unit/server.test.ts and ws-group1.test.ts): taking away admin or
   owner needs a second admin, and accepted evidence keeps its files, with a legal hold stopping every deletion of evidence. Synthetic data. */
afterEach(() => { approvals.set({ list: [] }); appStore.set({ role: "admin" }); });

describe("demonstration: role changes", () => {
  it("demoting a Company Admin is a request for a second admin, not an immediate change", async () => {
    appStore.set({ role: "admin" });
    const other = DATA.people.find((p) => memberRole(p) === "Company Admin" && p.name !== "Jordan Avery")!;
    expect(other).toBeTruthy();
    const r = await changeMemberRole(other.id, "Member");
    expect(r.pending).toBe(true);
    expect(memberRole(other)).toBe("Company Admin");
    expect(approvals.get().list.find((a) => a.kind === "team-role")!.title).toBe(`Change ${other.name} from Company Admin to Member`);
  });
});

describe("demonstration: accepted evidence and legal holds", () => {
  // WS10 (phase 3b): removing a file destroys nothing (a new version, the file kept in the version history, back to review), so it is
  // allowed on accepted evidence and under a legal hold; deleting evidence is not.
  it("removing a file from accepted evidence makes a new version that goes back to review; nothing of evidence is deleted under a legal hold", async () => {
    appStore.set({ role: "admin" });
    const e = evInit(DATA.evidence[0]); const ver = e.ver; const name = e.attachments[0].name;
    e.review = { status: "Accepted", by: "Casey Morgan", at: "2026-01-01" };
    expect(whyCannotRemoveFile(e)).toBeNull();
    await expect(removeAttachment(e.id, 0, "short")).rejects.toThrow(/at least 10 characters/);
    placeHold("evidence", "Regulator inquiry REF-1234 opened");
    await removeAttachment(e.id, 0, "Superseded by the signed copy");
    expect(e.attachments).toHaveLength(0); expect(e.ver).toBe(ver + 1); expect(e.review.status).toBe("Pending review");
    expect(e.retained.map((f: { name: string; ver: number }) => [f.name, f.ver])).toEqual([[name, ver]]);
    await expect(requestDelete(e.id, "Superseded by a newer screenshot")).rejects.toThrow(/^Control evidence is under a legal hold/);
  });
});

/* The segregation-of-duties batch (docs/rbac-gap-report.md): the demonstration follows the server (tests/unit/ws-sod-batch.test.ts). */
describe("demonstration: segregation-of-duties batch", () => {
  it("GAP-043: an AI system owner who hands ownership away cannot confirm the open draft or complete the review", async () => {
    const a = aiFind("AI-02"); a.status = "In review";
    appStore.set({ role: "admin2" }); expect(await assignOwner("AI-02", "Jordan Avery")).toMatchObject({ ok: true });
    await saveEuDraft("AI-02", { prohibited: false, high: false, transparency: true, area: "", role: "Deployer" }); // drafted by Casey Morgan
    appStore.set({ role: "admin" }); expect(await assignOwner("AI-02", "Owen Hart")).toMatchObject({ ok: true });
    await expect(confirmEu("AI-02")).rejects.toThrow(/you owned this AI system while this classification was a draft/);
    await expect(toggleReview("AI-02")).rejects.toThrow(/you owned this AI system during this review/);
    appStore.set({ role: "owner2" }); expect(await confirmEu("AI-02")).toMatchObject({ ok: true });
  });
  it("GAP-027: a closed High issue keeps its severity, and reopening it moves the verification to its closure history", async () => {
    appStore.set({ role: "admin" });
    const i = DATA.issues.find((x) => x.id === "R-014")!; i.status = "Closed"; i.verification = { by: "Casey Morgan", at: "2026-01-01", note: "Port closed", approvalId: "A-1", proposedBy: "Jordan Avery" };
    await expect(updateIssue("R-014", { title: i.title, sev: "Low", owner: i.owner, due: i.due })).rejects.toThrow(/keeps its severity, open or closed/);
    await expect(setIssueStatus("R-014", "Open")).rejects.toThrow(/reason of at least 10 characters for reopening/); // BP-001
    await setIssueStatus("R-014", "Open", "The port is open again");
    expect(i.verification).toBeUndefined();
    expect(i.closures).toMatchObject([{ verification: { by: "Casey Morgan", note: "Port closed" }, reopenedBy: "Jordan Avery", reason: "The port is open again" }]);
  });
  it("GAP-017: a rejected emergency change gives the live version back; one not approved in time goes back to draft", async () => {
    appStore.set({ role: "admin" });
    const p = polInit(DATA.policies.find((x) => x.id === "P-001")!); const base = liveVersion(p)!;
    await savePolicy("P-001", { name: p.name, body: "Emergency text.", cycle: 12, note: "Contain the incident" });
    await emergencyPublish("P-001", "Active ransomware incident, contain now");
    expect(liveVersion(p)!.ver).not.toBe(base.ver);
    appStore.set({ role: "admin2" }); await decideException("P-001", "PX-1", "reject", "No incident record supports this", (await openException("P-001", "PX-1")).hash); // WS6: read first
    expect(liveVersion(p)!.ver).toBe(base.ver);
    expect(p.versions.at(-1)).toMatchObject({ status: "Superseded", withdrawn: "rejected" });
    appStore.set({ role: "admin" });
    const { id } = await createPolicy({ name: "Remote work policy", body: "Work remotely.", cycle: 12 }) as { id: string };
    await emergencyPublish(id, "Office closed by a flood, work remotely");
    const q = DATA.policies.find((x) => x.id === id)!; q.exceptions[0].dueBy = "2000-01-03";
    lapseEmergencies();
    expect(q.exceptions[0].status).toBe("Expired");
    expect(q.versions.map((v: { status: string }) => v.status)).toEqual(["Draft"]);
  });
  it("GAP-003: an auditor's domain is outside the company; GAP-089: privileged systems make a review privileged at any level", () => {
    appStore.set({ role: "admin" });
    expect(externalRecipients("partner@audit.example, jordan@northwind.example, Board")).toEqual(["partner@audit.example"]);
    expect(reviewHasPrivileged({ accounts: [{ level: "Read", system: "Production database" }] })).toBe(true);
    expect(reviewHasPrivileged({ accounts: [{ level: "Read", system: "HR System" }] })).toBe(false);
  });
});

describe("demonstration: what time ends", () => {
  it("an approved key whose reveal window ran out is revoked by System, whoever opens it", async () => {
    appStore.set({ role: "admin" }); const { id } = await createKey({ label: "Nightly sync", scope: "Read/Write" }) as { id: string };
    appStore.set({ role: "admin2" }); await decideApproval(API.keys.find((k) => k.id === id)!.approvalId!, "approve", "Needed for the nightly sync"); appStore.set({ role: "admin" });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + (KEY_REVEAL_MIN + 1) * 60_000);
    try { await expect(Promise.resolve().then(() => revealKey(id))).rejects.toThrow("The reveal window has expired"); } finally { vi.restoreAllMocks(); }
    expect(WS_AUDIT.filter((e) => e.action === "api.key.expired_unrevealed").map((e) => [e.actor, e.target])).toEqual([["System", "Nightly sync"]]);
  });
});
