import { describe, expect, it } from "vitest";
import { world } from "./identityHarness";
import { sendMail } from "@/server/mail";
import { companyOfLink, linkFor, linkParts } from "@/lib/companyLink";

/* A link to a workspace page in an email names the company it belongs to, for an active member of that company only. The evidence request email
   names the company in words too: the title, the due date, the company and the link, nothing else (lib/companyLink.ts, server/mail.ts).
   Synthetic people and companies only. */
const both = [{ ref: "northwind", name: "Northwind Payments", role: "auditor" }, { ref: "contoso", name: "Contoso Ltd", role: "auditor" }];

describe("links that name their company", () => {
  it("the evidence request email names the company and its link carries the company's code", async () => {
    const x = await world(); const casey = await x.member("casey@example.test", "Casey Morgan", [x.NORTH, "admin"]); const dana = await x.member("dana@example.test", "Dana Reyes", [x.NORTH, "employee"], [x.CONTOSO, "employee"]);
    const cid = ((await x.call("POST", "ws/controls", { title: "Backup restore test", domain: "Operations" }, casey.cookie)).body as { id: string }).id;
    const due = new Date(x.w.clock + 9 * 86_400_000).toISOString().slice(0, 10); x.outbox.length = 0;
    const made = await x.call("POST", "ws/evidence-requests", { controlId: cid, title: "Restore log", assigneeId: dana.id, due, instructions: "Private note for the reader only" }, casey.cookie); expect(made.status).toBe(201);
    const m = x.outbox.find((k) => /Evidence requested/.test(k.subject))!; const id = (made.body as { id: string }).id;
    expect(m.text).toContain("Company: Northwind Test."); expect(m.text).toContain(`/ws/work/${id}?company=northwind`); expect(m.text).toContain(`Due ${due}.`); expect(m.text).not.toMatch(/Private note|Casey|Contoso/i);
  });
  it("only an active member's link names the company; pages outside a company never do", async () => {
    const x = await world(); const dana = await x.member("dana@example.test", "Dana Reyes", [x.NORTH, "employee"]); const log = { tenantId: x.NORTH, actor: "System", ip: "system" }; const o = x.d.site.origin;
    const linkOf = async (to: string, path: string) => { x.outbox.length = 0; await sendMail(x.d, to, { t: "delegation", event: "created", from: "Jordan Avery", to: "Casey Morgan", until: "2027-02-01", link: `${o}${path}` }, log); return x.outbox[0].text.match(/https?:\S+/)![0]; };
    expect(await linkOf(dana.email, "/auth/delegation")).toBe(`${o}/auth/delegation?company=northwind`); expect(await linkOf(dana.email, "/help/questions?q=1")).toBe(`${o}/help/questions?q=1&company=northwind`);
    expect(await linkOf("someone@example.test", "/ws/work")).toBe(`${o}/ws/work`); expect(await linkOf(dana.email, "/auth/security")).toBe(`${o}/auth/security`); expect(await linkOf(dana.email, "/login")).toBe(`${o}/login`);
    x.dir.memberships.find((m) => m.userId === dana.id)!.status = "Suspended"; expect(await linkOf(dana.email, "/ws/work")).toBe(`${o}/ws/work`);
  });
  it("the page offers the switch to an active member only, and says the same for every other code", () => {
    expect(companyOfLink("/ws/work/ER-1", "contoso", both)).toBeNull(); expect(companyOfLink("/ws/work/ER-1?company=contoso", "contoso", both)).toBeNull(); expect(companyOfLink("/ws/work/ER-1?company=Contoso", "contoso", both)).toBeNull();
    expect(companyOfLink("/ws/work/ER-1?company=northwind#x", "contoso", both)).toEqual({ company: both[0], path: "/ws/work/ER-1#x" });
    for (const code of ["globex", "nobody", "%E0%A4", "", "a".repeat(99)]) expect(companyOfLink(`/ws/work/ER-1?company=${code}`, "contoso", both)).toEqual({ company: null, path: "/ws/work/ER-1" });
    expect(companyOfLink("/ws/x?company=northwind", null, [])).toBeNull(); // no company of their own: the platform's pages have their own rules
    expect(linkParts("/help/questions?q=1&company=northwind")).toEqual({ code: "northwind", path: "/help/questions?q=1" }); expect(linkFor("/ws/work?a=1#b", "north wind")).toBe("/ws/work?a=1&company=north%20wind#b");
  });
});
