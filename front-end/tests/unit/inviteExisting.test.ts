import { describe, expect, it } from "vitest";
import { INVITE } from "@/features/auth/authCopy";
import { body, PW, world } from "./identityHarness";

/* An invitation accepted by someone who already has an account (SOD_MATRIX section 21; CONTROLS AUTH-31): the answer on the page is the same for
   everybody; what happened is told to the person, by email or in Selvara. Synthetic people and companies only. */
async function ready() {
  const x = world(); const robin = await x.member("robin@contoso.example", "Robin Vale", [x.CONTOSO, "admin"]); const dana = await x.member("dana@north.example", "Dana Reyes", [x.NORTH, "employee"]);
  const invite = async (email: string) => { expect((await x.call("POST", "team/invitations", { email, role: "auditor" }, robin.cookie)).status).toBe(200); return x.outbox.at(-1)!.text.match(/#invite=([\w-]{43})/)![1]; };
  const accept = (token: string, email: string, password: string) => x.call("POST", "auth/join-requests", { invite: token, name: "Dana Reyes", email, password });
  const role = async (id: string) => (await x.dir.membership(x.CONTOSO, id))?.status ?? null;
  return { ...x, robin, dana, invite, accept, role };
}
describe("accepting an invitation with an existing account", () => {
  it("a password that is not accepted joins nothing, answers as always and tells the invited address by email", async () => {
    const x = await ready(); const token = await x.invite("dana@north.example"); const sent = x.outbox.length;
    const no = await x.accept(token, "dana@north.example", "Meadow-kettle-Prism-48"); expect(no.status).toBe(202); expect(no.body).toBeUndefined();
    expect(await x.role(x.dana.id)).toBeNull(); expect(x.outbox).toHaveLength(sent + 1);
    const m = x.outbox.at(-1)!; expect(m.to).toBe("dana@north.example"); expect(m.subject).toBe("Your invitation to Contoso Test is still open");
    expect(m.text).toMatch(/password was not accepted/); expect(m.text).toMatch(/You have not joined/); expect(m.text).not.toContain(token);
    expect((await x.accept(token, "dana@north.example", PW)).status).toBe(202); expect(await x.role(x.dana.id)).toBe("Active"); // the same link
  });
  it("tells them the same while the account is locked, and stops at the hourly limit of emails", async () => {
    const x = await ready(); const token = await x.invite("dana@north.example"); const before = x.outbox.length;
    for (let i = 0; i < 14; i++) { x.w.ip = `198.51.100.${20 + i}`; expect((await x.accept(token, "dana@north.example", `Wrong-lantern-${i}-kettle`)).status).toBe(202); }
    const mails = x.outbox.slice(before).filter((m) => m.to === "dana@north.example" && /still open/.test(m.subject)); expect(mails.length).toBeGreaterThan(5); expect(mails.length).toBeLessThanOrEqual(10);
    expect(new Set(mails.map((m) => m.text)).size).toBe(1);
  });
  it("once they joined, a notice names the company and says how to switch to it", async () => {
    const x = await ready(); await x.accept(await x.invite("dana@north.example"), "dana@north.example", PW);
    expect(x.told(x.dana.id, /You joined Contoso Test as External Auditor.*Switch company/)).toHaveLength(1);
    // someone whose only company is this one has nothing to switch
    const kim = await x.member("kim@north.example", "Kim Lee", [x.NORTH, "employee"]); x.dir.memberships.find((m) => m.userId === kim.id)!.status = "Removed";
    await x.accept(await x.invite("kim@north.example"), "kim@north.example", PW);
    expect(x.told(kim.id, /You joined Contoso Test/)).toHaveLength(1); expect(x.told(kim.id, /Switch company/)).toHaveLength(0);
  });
  it("a new person gets neither the email nor the notice", async () => {
    const x = await ready(); const token = await x.invite("sam@auditfirm.example"); const sent = x.outbox.length; await x.accept(token, "sam@auditfirm.example", PW);
    const sam = (await x.store.profileByEmail("sam@auditfirm.example"))!; expect(await x.role(sam.id)).toBe("Active"); expect(x.outbox).toHaveLength(sent); expect(x.told(sam.id, /You joined/)).toHaveLength(0);
  });
  it("the page's words fit a new and an existing account alike", () => {
    expect(INVITE.sentSub).toMatch(/If the invitation is valid/); expect(INVITE.sentSub).toMatch(/new to Selvara/i); expect(INVITE.sentSub).toMatch(/already have an account/i);
  });
});
