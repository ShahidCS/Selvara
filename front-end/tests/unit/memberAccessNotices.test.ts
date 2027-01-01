import { beforeEach, describe, expect, it } from "vitest";
import { NO_COMPANY } from "@/server/core";
import { resumedText, roleChangedText } from "@/lib/memberNotices";
import { accessSuspended } from "@/lib/suspension";
import { body, error, PW, world, type Who, type World } from "./identityHarness";

/* A suspended person reads that their access is suspended only after a correct password, and never why; a request to join does not end a
   suspension and says so by email. A member reads in the app that their role changed or their access was resumed; nobody is emailed about a
   suspension or a removal (owner decision 2026-12-29). Synthetic people and companies only. */
let x: World; let casey: Who, alex: Who, dana: Who;
const REASON = "Account under review by the security team";
beforeEach(async () => {
  x = world();
  casey = await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]); alex = await x.member("alex@northwind.example", "Alex Chen", [x.NORTH, "admin"]);
  dana = await x.member("dana@northwind.example", "Dana Whitfield", [x.NORTH, "employee"]); x.outbox.length = 0; x.store.notices.length = 0;
});
const signIn = (email: string, password = PW) => x.call("POST", "auth/sign-in", { email, password });
const suspend = async (who = dana) => { expect((await x.call("POST", `ws/members/${who.id}/suspend`, { reason: REASON }, casey.cookie)).status).toBe(200); };
const join = (email: string) => x.call("POST", "auth/join-requests", { email, name: "Dana Whitfield", password: PW, company: "northwind" });
const approve = async (id: string, who = alex) => { expect((await x.call("POST", `team/approvals/${id}/approve`, { reason: "Agreed with the team lead" }, who.cookie)).status).toBe(200); };
const mine = (who: Who) => x.store.notices.filter((n) => n.userId === who.id).map((n) => n.text);

describe("a suspended person", () => {
  it("reads that their access is suspended after a correct password, never why, and nothing with a wrong one", async () => {
    await suspend(); const r = await signIn(dana.email);
    expect(r.status).toBe(409); expect(error(r)).toBe(accessSuspended(["Northwind Test"])); expect(error(r)).toBe("Your access to Northwind Test is suspended. Ask a company admin to resume it."); expect(JSON.stringify(r.body)).not.toContain("review");
    const wrong = await signIn(dana.email, "Not-the-password-9"); expect(wrong.status).toBe(401); expect(error(wrong)).toBe("Email or password is incorrect.");
  });
  it("reads the same when it happens between the password and the second step", async () => {
    const st = body<{ ticket: string }>(await signIn(dana.email)); await suspend();
    const r = await x.call("POST", "auth/sign-in/verify", { ticket: st.ticket, code: await x.code(dana.email) }); expect(r.status).toBe(409); expect(error(r)).toBe(accessSuspended(["Northwind Test"]));
  });
  it("still works in another company, and someone who was removed or never joined reads the usual text", async () => {
    x.dir.addMember(x.CONTOSO, dana.id, "employee"); await suspend(); expect((await signIn(dana.email)).status).toBe(200);
    for (const m of x.dir.memberships.filter((m) => m.userId === dana.id)) m.status = "Removed";
    expect(error(await signIn(dana.email))).toBe(NO_COMPANY);
  });
  it("asks to join: the answer stays the same, no request is made, and an email says what ends the suspension, without the reason", async () => {
    await suspend(); x.outbox.length = 0; const r = await join(dana.email); expect(r.status).toBe(202); expect(r.body).toEqual((await join("noah@northwind.example")).body);
    const sent = x.outbox.filter((m) => m.to === dana.email); expect(sent).toHaveLength(1); expect(sent[0].subject).toBe("Your access to Northwind Test is suspended");
    expect(sent[0].text).toContain("Ask a company admin to resume your access"); expect(sent[0].text).not.toMatch(/review|Casey/);
    expect(x.dir.memberships.find((m) => m.userId === dana.id)!.status).toBe("Suspended");
  });
});

describe("the person a change of access is about", () => {
  it("reads their new role in the app, once, when one admin or two decide it", async () => {
    expect((await x.call("POST", `team/members/${dana.id}/role`, { role: "analyst" }, casey.cookie)).status).toBe(200);
    expect(mine(dana)).toEqual([roleChangedText("Northwind Test", "employee", "analyst")]); expect(mine(dana)[0]).toContain("from Member to Risk Analyst");
    const r = await x.call("POST", `team/members/${dana.id}/role`, { role: "owner" }, casey.cookie); expect(r.status).toBe(202); expect(mine(dana)).toHaveLength(1);
    await approve(body<{ id: string }>(r).id); expect(mine(dana)).toHaveLength(2); expect(mine(dana)[1]).toBe(roleChangedText("Northwind Test", "analyst", "owner"));
    expect(mine(dana).join(" ")).not.toMatch(/Casey|Alex|Agreed/); expect(x.outbox.filter((m) => m.to === dana.email)).toEqual([]);
  });
  it("reads that their access was resumed, and gets nothing about the suspension", async () => {
    await suspend(); expect(mine(dana)).toEqual([]); expect(x.outbox.filter((m) => m.to === dana.email)).toEqual([]);
    expect((await x.call("POST", `ws/members/${dana.id}/resume`, { reason: "The review found nothing" }, casey.cookie)).status).toBe(200);
    expect(mine(dana)).toEqual([resumedText("Northwind Test")]); expect(x.outbox.filter((m) => m.to === dana.email)).toEqual([]);
  });
  it("reads it too when a second admin approved the resumption, once", async () => {
    const robin = await x.member("robin@northwind.example", "Robin Vale", [x.NORTH, "owner"]); x.store.notices.length = 0; await suspend(robin);
    const r = await x.call("POST", `ws/members/${robin.id}/resume`, { reason: "The review found nothing" }, casey.cookie); expect(r.status).toBe(202); expect(mine(robin)).toEqual([]);
    await approve(body<{ id: string }>(r).id); expect(mine(robin)).toEqual([resumedText("Northwind Test")]);
  });
});
