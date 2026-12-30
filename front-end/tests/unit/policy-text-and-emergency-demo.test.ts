import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { WS_AUDIT } from "@/lib/audit";
import { approvals } from "@/lib/approvals";
import { NO_TEXT_APPROVE, NO_TEXT_APPROVER, NO_TEXT_EMERGENCY, NO_TEXT_PUBLISH, NO_TEXT_SUBMIT } from "@/lib/policyText";
import {
  approveVersion, createPolicy, decideException, emergencyPublish, findPolicy, openException, openForReview, publishVersion, returnToDraft, savePolicy, setApprover, submitForReview, whyCannotEmergency, whyCannotSubmit,
} from "@/features/policies/services/policies";

/* The demonstration build follows the server's rules (policy-text-and-emergency.test.ts). Synthetic personas only: Jordan Avery and Casey Morgan
   (admins), Owen Hart (owner). */
const as = (role: string) => appStore.set({ role });
afterEach(() => as("admin"));
const REASON = "Active incident on the estate, act now"; const OK = "Reviewed with the security team";
const create = async (name: string, body: string) => { as("admin"); return (await createPolicy({ name, body, cycle: 12 }) as { id: string }).id; };
async function normal(id: string) {
  as("admin"); await submitForReview(id, "Owen Hart"); as("owner"); const { hash } = await openForReview(id);
  await approveVersion(id, { reason: OK, hash }); await publishVersion(id, hash); as("admin");
}
async function reject(id: string, ex: string) { as("admin2"); const r = await openException(id, ex); await decideException(id, ex, "reject", "Checked against the incident record", r.hash); as("admin"); }

describe("demonstration: another emergency change after a rejected one", () => {
  it("is refused, on the button and in the service, until a version is approved and published the normal way", async () => {
    const name = "Rule policy A"; const id = await create(name, "Approved text."); await normal(id);
    const save = (body: string) => savePolicy(id, { name, body, cycle: 12, note: "Urgent wording" });
    await save("First emergency text."); await emergencyPublish(id, REASON); await reject(id, "PX-1"); await save("First emergency text.");
    expect(whyCannotEmergency(findPolicy(id))).toMatch(/^Emergency change PX-1 \(v1\.1\) of this policy was rejected\. This version needs the normal approval\./);
    for (const r of ["admin", "admin2"]) { as(r); await expect(emergencyPublish(id, REASON)).rejects.toThrow(/PX-1 .* was rejected/); }
    await normal(id); await save("Later emergency text."); await emergencyPublish(id, REASON); expect(findPolicy(id).exceptions).toHaveLength(2);
  });
});
describe("demonstration: another emergency change while one waits for its retrospective approval", () => {
  it("is refused, on the button and in the service, until that one is decided", async () => {
    const name = "Rule policy E"; const id = await create(name, "Approved text."); await normal(id);
    const save = (body: string) => savePolicy(id, { name, body, cycle: 12, note: "Urgent wording" });
    await save("First emergency text."); const { dueBy } = await emergencyPublish(id, REASON) as { dueBy: string };
    const waits = `Emergency change PX-1 (v1.1) of this policy still waits for its retrospective approval, due by ${dueBy}. Only one waits at a time. An admin or owner who did not write, edit or publish it decides`;
    expect(whyCannotEmergency(findPolicy(id))).toContain(waits); await save("Second emergency text."); // with or without a draft to publish
    for (const r of ["admin", "admin2"]) { as(r); expect(whyCannotEmergency(findPolicy(id))).toContain(waits); await expect(emergencyPublish(id, REASON)).rejects.toThrow(waits); }
    as("owner"); expect(whyCannotEmergency(findPolicy(id))).toMatch(/^Not permitted/); expect(findPolicy(id).exceptions).toHaveLength(1);
    as("admin2"); const r = await openException(id, "PX-1"); await decideException(id, "PX-1", "approve", "Checked against the incident record", r.hash); as("admin");
    expect(whyCannotEmergency(findPolicy(id))).toBeNull(); await emergencyPublish(id, REASON); expect(findPolicy(id).exceptions).toHaveLength(2);
  });
  it("a corrected version approved the normal way replaces the waiting one, which is still decided", async () => {
    const name = "Rule policy F"; const id = await create(name, "Approved text."); await normal(id);
    const save = (body: string) => savePolicy(id, { name, body, cycle: 12, note: "Urgent wording" });
    await save("Wrong text."); await emergencyPublish(id, REASON); await save("Corrected text."); await normal(id); expect(findPolicy(id).body).toBe("Corrected text.");
    await save("Later text."); await expect(emergencyPublish(id, REASON)).rejects.toThrow(/PX-1 .* still waits/); await reject(id, "PX-1");
    expect(findPolicy(id).body).toBe("Corrected text."); await emergencyPublish(id, REASON); expect(findPolicy(id).exceptions).toHaveLength(2);
  });
});
describe("demonstration: another emergency change after one that ran out", () => {
  it("is refused although nobody opened the policy since the deadline", async () => {
    const name = "Rule policy D"; const id = await create(name, "Approved text."); await normal(id); const save = (body: string) => savePolicy(id, { name, body, cycle: 12, note: "Urgent wording" });
    await save("First emergency text."); await emergencyPublish(id, REASON); await save("Second emergency text.");
    const x = findPolicy(id).exceptions[0]; approvals.get().list.find((a) => a.id === x.approvalId)!.expiresAt = Date.now() - 1; x.dueBy = "2026-01-05";
    await expect(emergencyPublish(id, REASON)).rejects.toThrow(/PX-1 .* was not approved in time/); expect(findPolicy(id).exceptions).toHaveLength(1);
  });
});
describe("demonstration: a policy without written text", () => {
  it("is saved as a draft, and not submitted or published as an emergency change", async () => {
    for (const text of ["", "https://files.example.test/policy.pdf"]) {
      const id = await create("Rule policy B", text); expect(whyCannotSubmit(findPolicy(id))).toBe(NO_TEXT_SUBMIT); expect(whyCannotEmergency(findPolicy(id))).toBe(NO_TEXT_EMERGENCY);
      await expect(submitForReview(id, "Owen Hart")).rejects.toThrow(NO_TEXT_SUBMIT); await expect(emergencyPublish(id, REASON)).rejects.toThrow(NO_TEXT_EMERGENCY);
      expect(findPolicy(id).versions[0].status).toBe("Draft");
    }
  });
  it("already in review it is sent back, and already approved it returns to draft when it is published", async () => {
    const id = await create("Rule policy C", "Lock your screen."); await submitForReview(id, "Owen Hart"); findPolicy(id).versions[0].body = "";
    await expect(setApprover(id, "Casey Morgan")).rejects.toThrow(NO_TEXT_APPROVER);
    as("owner"); let { hash } = await openForReview(id); await expect(approveVersion(id, { reason: OK, hash })).rejects.toThrow(NO_TEXT_APPROVE);
    await returnToDraft(id, "Write the policy text first", hash); as("admin"); await savePolicy(id, { name: "Rule policy C", body: "Lock your screen.", cycle: 12, note: "" });
    await submitForReview(id, "Owen Hart"); as("owner"); ({ hash } = await openForReview(id)); await approveVersion(id, { reason: OK, hash });
    const v = findPolicy(id).versions[0]; v.body = ""; delete v.approvedHash; ({ hash } = await openForReview(id));
    await expect(publishVersion(id, hash)).rejects.toThrow(NO_TEXT_PUBLISH); expect(v).toMatchObject({ ver: "1.0", status: "Draft" }); expect(v.approvedBy).toBeUndefined();
    expect(WS_AUDIT.filter((e) => e.action === "policy.approval.invalidated").at(-1)!.target).toBe(`${id} v1.0: no written text; back in draft`);
  });
});
