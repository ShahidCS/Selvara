import { beforeEach, describe, expect, it } from "vitest";
import { invitationLabel, LINK_NOT_SENT, type InvitationItem } from "@/services/team";
import { body, world, type Who, type World } from "./identityHarness";

/* A decided Team request (SOD_MATRIX section 3; owner decision 2026-12-29): the person who asked is told the outcome, and an approved
   invitation is emailed at once. Synthetic people and companies only. */
let x: World; let casey: Who; let jordan: Who;
beforeEach(async () => { x = world(); casey = await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]); jordan = await x.member("jordan@northwind.example", "Jordan Avery", [x.NORTH, "admin"]); x.outbox.length = 0; });
const NEW = "robin@northwind.example";
const ask = async (email = NEW) => body<{ id: string }>(await x.call("POST", "team/invitations", { email, role: "admin" }, casey.cookie)).id;
const decide = (id: string, how: "approve" | "reject", who = jordan) => x.call("POST", `team/approvals/${id}/${how}`, { reason: "They run the compliance team" }, who.cookie);
const row = async () => body<InvitationItem[]>(await x.call("GET", "team/invitations", {}, casey.cookie)).find((i) => i.email === NEW)!;

describe("an approved invitation", () => {
  it("is emailed by the server, once, and its requester is told; the approver never sees the link", async () => {
    const id = await ask(); const r = await decide(id, "approve"); expect(r.status, JSON.stringify(r.body)).toBe(200); expect(JSON.stringify(r.body)).not.toContain("invite=");
    const sent = x.outbox.filter((m) => m.to === NEW); expect(sent).toHaveLength(1); const token = sent[0].text.match(/invite=([\w-]+)/)![1];
    expect((await x.call("POST", "auth/invitation", { token })).status).toBeLessThan(500);
    expect(x.told(casey.id, /^Jordan Avery approved your request: Invite robin@northwind\.example as admin\. The invitation was emailed\. Reason: They run/)).toEqual([expect.objectContaining({ tenantId: x.NORTH, link: "/ws/team/invitations" })]);
    expect(x.told(jordan.id, /your request/)).toEqual([]);
    expect(x.log("member.invitation.link_created")).toEqual([expect.objectContaining({ actor: "System", tenantId: x.NORTH })]);
    expect((await decide(id, "approve")).status).toBe(409); expect(x.outbox.filter((m) => m.to === NEW)).toHaveLength(1); expect(invitationLabel(await row())).toBe("Pending");
  });
  it("without email set up says so to the requester and shows that no link was sent", async () => {
    const id = await ask(); x.d.mail = null; expect((await decide(id, "approve")).status).toBe(200);
    expect(x.told(casey.id, /not sent, because email is not set up/)).toHaveLength(1); expect(invitationLabel(await row())).toBe(LINK_NOT_SENT);
  });
  it("whose email is refused tells the requester to send it again", async () => {
    const id = await ask(); x.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async () => { throw new Error("refused"); } };
    expect((await decide(id, "approve")).status).toBe(200); expect(x.told(casey.id, /Its email was not sent \(the email service refused it\)\. Open Team & Rules, Invitations, and choose Send again\./)).toHaveLength(1);
  });
});
describe("a rejected request", () => {
  it("tells the requester who rejected it and why, and sends nothing to the invited address", async () => {
    expect((await decide(await ask(), "reject")).status).toBe(200); expect(x.outbox.filter((m) => m.to === NEW)).toEqual([]);
    expect(x.told(casey.id, /^Jordan Avery rejected your request: Invite .* Reason: They run/)).toEqual([expect.objectContaining({ link: "/ws/team/requests" })]);
  });
});
describe("a request Selvara decides", () => {
  it("sends the approved invitation and tells the company's requester", async () => {
    const sky = await x.member("sky@contoso.example", "Sky Tan", [x.CONTOSO, "admin"]); const ravi = await x.staff("ravi@platform.example", "Ravi Shah", "super"); x.outbox.length = 0;
    const id = body<{ id: string }>(await x.call("POST", "team/invitations", { email: "lee@contoso.example", role: "admin" }, sky.cookie)).id;
    expect((await x.call("POST", `admin/assisted-requests/${id}/approve`, { reason: "Called the company back" }, ravi.cookie)).status).toBe(200);
    expect(x.outbox.filter((m) => m.to === "lee@contoso.example")).toHaveLength(1);
    expect(x.told(sky.id, /^Selvara platform staff approved your request: Invite .* The invitation was emailed\./)).toEqual([expect.objectContaining({ tenantId: x.CONTOSO })]);
  });
});
