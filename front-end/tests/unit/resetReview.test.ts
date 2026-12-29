import { BY_CONTACT } from "./contactOnRecord";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ResetFacts } from "@/components/kit/ResetFacts";
import { resetReview, type ResetReview } from "@/lib/resetReview";
import { body, world } from "./identityHarness";

/* The approver of an MFA reset reads the ticket, the reason, the identity checks and the requester's notes before deciding; the reason goes to the
   audit log, the notes to no log (SOD_MATRIX sections 3 and 4). Synthetic people only. */
const NOTES = "Called back on the number on file; spoke for five minutes";
describe("what the approver of an MFA reset reads", () => {
  it("platform staff: on the request, with the reason in the platform log and in each company's, and the notes in none", async () => {
    const x = world(); const robin = await x.member("robin@north.example", "Robin Vale", [x.NORTH, "admin"]);
    const drew = await x.staff("drew@platform.example", "Drew Hale", "support"); const ravi = await x.staff("ravi@platform.example", "Ravi Shah", "super");
    const id = body<{ id: string }>(await x.call("POST", "admin/mfa/requests", { userId: robin.id, tenantId: x.NORTH, named: ravi.id, ...BY_CONTACT, reason: "Lost or replaced phone", details: NOTES, ticket: "SEC-77" }, drew.cookie)).id;
    const row = body<{ id: string; review: ResetReview }[]>(await x.call("GET", "admin/approvals", {}, ravi.cookie)).find((a) => a.id === id)!;
    expect(row.review).toMatchObject({ reason: "Lost or replaced phone", ticket: "SEC-77", notes: NOTES }); expect(row.review.checks).toHaveLength(3);
    expect(x.log("approval.mfa-reset-admin.requested").at(-1)!.target).toMatch(/reason: Lost or replaced phone/);
    expect((await x.call("POST", `admin/approvals/${id}/approve`, { reason: "Read the request and the checks" }, ravi.cookie)).status).toBe(200);
    const done = x.log("mfa.reset.approved"); expect(done.map((e) => e.tenantId).sort()).toEqual([null, x.NORTH].sort()); for (const e of done) expect(e.target).toMatch(/reason: Lost or replaced phone/);
    expect(x.store.auditLog.some((e) => e.target.includes("five minutes"))).toBe(false); expect(x.store.notices.some((n) => n.text.includes("five minutes"))).toBe(false);
  });
  it("a company's named approver: on the request, with the reason in the company's log, and the notes in none", async () => {
    const x = world(); const jordan = await x.member("jordan@north.example", "Jordan Reyes", [x.NORTH, "admin"]); const casey = await x.member("casey@north.example", "Casey Moss", [x.NORTH, "admin"]); const avery = await x.member("avery@north.example", "Avery Stone", [x.NORTH, "employee"]);
    const id = body<{ id: string }>(await x.call("POST", `ws/people/${avery.id}/mfa-reset`, { checks: [true, true, true], reason: "Lost authenticator device", reasonText: NOTES, ticket: "SEC-12", approverId: casey.id }, jordan.cookie)).id;
    const row = body<{ id: string; payload: Record<string, unknown> }[]>(await x.call("GET", "ws/data/people-approvals", {}, casey.cookie)).find((a) => a.id === id)!;
    expect(resetReview(row.payload)).toMatchObject({ reason: "Lost authenticator device", ticket: "SEC-12", notes: NOTES }); expect(resetReview(row.payload).checks).toHaveLength(3);
    expect(x.log("person.mfa.reset.requested").at(-1)!.target).toMatch(/reason: Lost authenticator device/);
    expect((await x.call("POST", `ws/approvals/${id}/approve`, { reason: "Read the request and the checks" }, casey.cookie)).status).toBe(200);
    expect(x.log("person.mfa.reset").at(-1)!.target).toMatch(/reason: Lost authenticator device/); expect(x.store.auditLog.some((e) => e.target.includes("five minutes"))).toBe(false);
  });
  it("shows all four, and says when an older request did not keep one", () => {
    const html = (p: Record<string, unknown>, ticket?: string) => renderToStaticMarkup(createElement(ResetFacts, { r: resetReview(p, ticket) }));
    const demo = html({ reason: "New device enrolment", reasonText: NOTES, checks: { callback: true, sponsor: true, idCheck: true } }, "SEC-9");
    for (const t of ["SEC-9", "New device enrolment", "Called back on the phone number", "five minutes"]) expect(demo).toContain(t);
    expect(html({ reason: "Lost or replaced phone" }).match(/Not recorded/g)).toHaveLength(3);
  });
});
