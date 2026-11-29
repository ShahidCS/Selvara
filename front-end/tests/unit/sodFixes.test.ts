import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { approvals } from "@/lib/approvals";
import { memberRole } from "@/lib/teamRoles";
import { changeMemberRole } from "@/services/team";
import { evInit, removeAttachment, requestDelete, whyCannotRemoveFile } from "@/features/evidence/services/evidence";
import { placeHold } from "@/features/team/services/governance";

/* The demonstration build follows the same two rules as the server (tests/unit/server.test.ts and ws-group1.test.ts): taking away admin or
   owner needs a second admin, and accepted evidence keeps its files, with a legal hold stopping every deletion of evidence. Synthetic data. */
afterEach(() => { approvals.set({ list: [] }); appStore.set({ role: "admin" }); });

describe("demonstration: role changes", () => {
  it("demoting a Company Admin is a request for a second admin, not an immediate change", async () => {
    appStore.set({ role: "admin" });
    const other = DATA.people.find((p) => memberRole(p) === "Company Admin" && p.name !== "Jordan Avery")!;
    expect(other).toBeTruthy();
    const r = await changeMemberRole(other.id, "Employee");
    expect(r.pending).toBe(true);
    expect(memberRole(other)).toBe("Company Admin");
    expect(approvals.get().list.find((a) => a.kind === "team-role")!.title).toBe(`Change ${other.name} from Company Admin to Employee`);
  });
});

describe("demonstration: accepted evidence and legal holds", () => {
  it("a file cannot be removed from accepted evidence, and nothing of evidence is deleted under a legal hold", async () => {
    appStore.set({ role: "admin" });
    const e = evInit(DATA.evidence[0]);
    e.review = { status: "Accepted", by: "Casey Morgan", at: "2026-01-01" };
    expect(whyCannotRemoveFile(e)).toMatch(/^Accepted evidence keeps its files/);
    await expect(removeAttachment(e.id, 0)).rejects.toThrow(/^Accepted evidence keeps its files/);
    expect(e.attachments).toHaveLength(1);
    e.review = { status: "Pending review" };
    placeHold("evidence", "Regulator inquiry REF-1234 opened");
    await expect(removeAttachment(e.id, 0)).rejects.toThrow(/^Control evidence is under a legal hold/);
    await expect(requestDelete(e.id, "Superseded by a newer screenshot")).rejects.toThrow(/^Control evidence is under a legal hold/);
    expect(e.attachments).toHaveLength(1);
  });
});
