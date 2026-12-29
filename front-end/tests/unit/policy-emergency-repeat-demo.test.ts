import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { WS_AUDIT } from "@/lib/audit";
import { ackOf, recordAck } from "@/lib/me";
import { actionableFor } from "@/lib/approvalsWaiting";
import { NOTHING_UNAPPROVED } from "@/lib/policyEmergency";
import {
  approveVersion, createPolicy, decideException, emergencyPublish, findPolicy, lapseEmergencies, liveVersion, openException, openForReview, publishVersion, restoreApprovedVersion, savePolicy,
  rejectVersion, returnToDraft, setApprover, startNormalApproval, submitForReview, unapprovedOf, whyCannotRestore, whyCannotStartApproval, type PolicyVersion,
} from "@/features/policies/services/policies";

/* The demonstration build follows the server's rules (policy-emergency-repeat.test.ts): an emergency change belongs to the version that names its
   exception, a version number is used once, and an emergency change in force without an approval is the company admins' decision.
   Synthetic personas only: Jordan Avery and Casey Morgan (admins), Owen Hart (owner), Priya Nair (member). */
const as = (role: string) => appStore.set({ role });
afterEach(() => as("admin"));
const states = (id: string) => findPolicy(id).versions.map((v: PolicyVersion) => `${v.ver}:${v.status}${v.withdrawn ? `:${v.withdrawn}` : ""}`);
const tasks = (role: string, id: string, kind = "policy-unapproved") => { as(role); return actionableFor(role).tasks.filter((t) => t.id === `${kind}:${id}`); };
async function published(name: string) {
  as("admin"); const { id } = await createPolicy({ name, body: "Approved text.", cycle: 12 }) as { id: string }; await submitForReview(id, "Owen Hart");
  as("owner"); const { hash } = await openForReview(id);
  await approveVersion(id, { reason: "Reviewed with the security team", hash }); await publishVersion(id, hash); return id;
}
/** The records of these tests hold several emergency changes, as older records do: that the next one waits for a normal approval
 *  (policy-text-and-emergency-demo.test.ts) is set aside while they are made. */
async function emergency(id: string, name: string, body: string) {
  as("admin"); await savePolicy(id, { name, body, cycle: 12, note: "Urgent wording" }); const xs = findPolicy(id).exceptions; for (const x of xs) x.normallyApproved = "1.0";
  const { exId } = await emergencyPublish(id, "Active incident on the estate, act now") as { exId: string }; for (const x of xs) delete x.normallyApproved; return exId;
}
async function decide(id: string, ex: string, how: "approve" | "reject") {
  as("admin2"); const r = await openException(id, ex); await decideException(id, ex, how, "Checked against the incident record", r.hash); return r;
}
async function second(name: string) {
  const id = await published(name); await decide(id, await emergency(id, name, "First emergency text."), "reject"); await emergency(id, name, "Second emergency text."); return id;
}
/** Both changes numbered 1.1, both decided, the second in force. */
async function unapproved(name: string) {
  const id = await second(name); const p = findPolicy(id); p.versions[2].ver = p.exceptions[1].ver = "1.1"; p.exceptions[1].status = "Rejected"; p.exceptions[1].decidedBy = "Casey Morgan"; return id;
}

describe("demonstration: a second emergency change after a rejected one", () => {
  it("is numbered, read, approved and rejected on its own", async () => {
    const id = await second("Repeat policy A");
    expect(states(id)).toEqual(["1.0:Superseded", "1.1:Superseded:rejected", "1.2:Published"]);
    expect(await decide(id, "PX-2", "approve")).toMatchObject({ ver: "1.2", body: "Second emergency text.", previous: { ver: "1.0" } });
    expect(liveVersion(findPolicy(id))).toMatchObject({ ver: "1.2", body: "Second emergency text." });
    const b = await second("Repeat policy B"); await decide(b, "PX-2", "reject");
    expect(states(b)).toEqual(["1.0:Published", "1.1:Superseded:rejected", "1.2:Superseded:rejected"]); expect(findPolicy(b).body).toBe("Approved text.");
    expect(WS_AUDIT.filter((e) => e.action === "policy.exception.rejected").at(-1)!.target).toMatch(/v1\.0 is the live version again$/);
  });
  it("lapses on its own", async () => {
    const id = await second("Repeat policy C"); findPolicy(id).exceptions[1].dueBy = "2000-01-03"; lapseEmergencies();
    expect(WS_AUDIT.filter((e) => e.action === "policy.exception.expired").at(-1)!.actor).toBe("System");
    expect(states(id)).toEqual(["1.0:Published", "1.1:Superseded:rejected", "1.2:Superseded:lapsed"]);
  });
});

describe("demonstration: an emergency change in force without an approval", () => {
  it("is listed for the company admins only, and one of them puts the last approved version back", async () => {
    const id = await unapproved("Repeat policy D");
    for (const r of ["admin", "admin2"]) expect(tasks(r, id)).toMatchObject([{ kind: "policy-unapproved", path: `/ws/policies/${id}`, decision: true }]);
    for (const r of ["owner", "employee"]) expect(tasks(r, id)).toEqual([]);
    as("owner"); expect(whyCannotRestore(findPolicy(id))).toMatch(/requires admin/); await expect(restoreApprovedVersion(id, "The approved text applies")).rejects.toThrow(/requires admin/);
    as("admin"); await expect(restoreApprovedVersion(id, "short")).rejects.toThrow(/at least 10 characters/);
    await restoreApprovedVersion(id, "The approved text applies");
    expect(states(id)).toEqual(["1.0:Published", "1.1:Superseded:rejected", "1.1:Superseded:rejected"]); expect(findPolicy(id)).toMatchObject({ ver: "1.0", body: "Approved text." });
    expect(WS_AUDIT.filter((e) => e.action === "policy.approved.restored")).toHaveLength(1); expect(tasks("admin2", id)).toEqual([]);
    as("admin"); await expect(restoreApprovedVersion(id, "The approved text applies")).rejects.toThrow(NOTHING_UNAPPROVED);
  });
  it("or a normal approval of its text is started, which its author never approves", async () => {
    const id = await unapproved("Repeat policy E"); as("admin2"); await startNormalApproval(id, "The change is still needed");
    const p = findPolicy(id); expect(p.versions[3]).toMatchObject({ ver: "1.2", status: "Draft", body: "Second emergency text.", author: "Jordan Avery", editors: ["Jordan Avery"] });
    expect(liveVersion(p)!.body).toBe("Second emergency text."); expect(unapprovedOf(p)).toMatchObject({ underWay: true }); expect(tasks("admin2", id)).toEqual([]);
    expect(whyCannotStartApproval(p)).toMatch(/v1\.2 is already in progress/);
    as("admin"); await expect(submitForReview(id, "Jordan Avery")).rejects.toThrow(/author or a last editor/);
  });
  it("the approval that was started is the owner's to submit, and the admins' decision again once it went back or its text changed", async () => {
    const name = "Repeat policy F"; const id = await unapproved(name); as("admin2"); await startNormalApproval(id, "The change is still needed");
    const counts = () => [tasks("admin", id).length, tasks("admin2", id).length, tasks("admin", id, "policy-submit").length, tasks("owner", id, "policy-submit").length];
    expect(counts()).toEqual([0, 0, 1, 0]);
    for (const how of ["reject", "return"] as const) {
      as("admin"); await submitForReview(id, "Owen Hart"); expect(counts()).toEqual([0, 0, 0, 0]);
      as("owner"); const { hash } = await openForReview(id);
      if (how === "reject") await rejectVersion(id, { reason: "The incident record does not support it", hash }); else await returnToDraft(id, "Name the systems it covers", hash);
      expect(counts(), how).toEqual([1, 1, 1, 0]);
    }
    const g = await unapproved("Repeat policy G"); as("admin2"); await startNormalApproval(g, "The change is still needed");
    as("admin"); await savePolicy(g, { name: "Repeat policy G", body: "Unrelated text.", cycle: 12, note: "Rewritten" }); expect(tasks("admin2", g)).toHaveLength(1);
  });
  it("the person who published the emergency change never approves its text", async () => {
    const name = "Repeat policy H"; as("owner"); const { id } = await createPolicy({ name, body: "Approved text.", cycle: 12 }) as { id: string }; await submitForReview(id, "Casey Morgan");
    as("admin2"); const { hash } = await openForReview(id); await approveVersion(id, { reason: "Reviewed with the security team", hash }); await publishVersion(id, hash);
    as("owner"); await savePolicy(id, { name, body: "Emergency text.", cycle: 12, note: "Urgent wording" });
    as("admin"); await emergencyPublish(id, "Active incident on the estate, act now"); findPolicy(id).exceptions[0].status = "Rejected"; await startNormalApproval(id, "The change is still needed");
    as("owner"); await expect(submitForReview(id, "Jordan Avery")).rejects.toThrow(/published this text as an emergency change cannot approve/);
    await submitForReview(id, "Casey Morgan"); await expect(setApprover(id, "Jordan Avery")).rejects.toThrow(/published this text as an emergency change cannot approve/);
  });
});

describe("demonstration: a first version published as an emergency change and rejected", () => {
  it("goes back to draft under a new number; an acknowledgement counts only for its own text", async () => {
    const name = "Repeat policy I"; as("admin"); const { id } = await createPolicy({ name, body: "Text A.", cycle: 12 }) as { id: string }; const ex = (await emergencyPublish(id, "Active incident on the estate, act now") as { exId: string }).exId;
    recordAck("Priya Nair", id, "a".repeat(64)); expect(ackOf("Priya Nair", id)).toMatchObject({ ver: "1.0" });
    await decide(id, ex, "reject"); expect(states(id)).toEqual(["1.1:Draft"]); expect(ackOf("Priya Nair", id)).toBeNull();
    as("admin"); await savePolicy(id, { name, body: "Text B.", cycle: 12, note: "Rewritten" }); await submitForReview(id, "Owen Hart");
    as("owner"); const { hash } = await openForReview(id); await approveVersion(id, { reason: "Reviewed with the security team", hash }); await publishVersion(id, hash);
    expect(states(id)).toEqual(["1.1:Published"]); expect(ackOf("Priya Nair", id)).toBeNull();
    const p = findPolicy(id); p.ver = p.versions[0].ver = "1.0"; expect(ackOf("Priya Nair", id)).toBeNull(); // the same number with another text
    recordAck("Priya Nair", id, hash); expect(ackOf("Priya Nair", id)).toMatchObject({ hash });
  });
});
