import { expect } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import type { Mailer, MailMessage } from "@/server/mail";
import { VCOOKIE } from "@/server/visitor";
import { body, Company, type Who } from "./companyFixture";
import { handle } from "./confirmedHandle";
import { onePagePdf } from "./pdfFixture";

/* One synthetic company with an admin and an owner, email, and a public Trust Center; visitors confirm an address as on the public page. */
export const WHO = { name: "Bea Buyer", company: "Customer Test Ltd", relationship: "customer" };
export const REASON = "Contract ended last week";
export type Doc = { id: string; name: string; access: string; file: boolean; open: boolean; type?: string; can?: { view: boolean; download: boolean } };
export type PublicView = { documents?: Doc[]; ndaCount?: number; updates?: { title: string }[]; visitor: { email: string; account: { nda: string; access: string[] } | null; requests: { status: string }[]; subscribed: boolean } | null };
export type AdminView = { resources: { id: string; name: string; access: string; file?: { name: string } }[]; approvals: { id: string; kind: string; status: string }[]; requests: { id: string }[]; accounts: { id: string; status: string; people: { key: string; email: string }[] }[]; public: PublicView & { documents: Doc[] } };

export class TrustCompany extends Company {
  sent: MailMessage[] = []; jordan!: Who; casey!: Who;
  constructor() { super(); this.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { this.sent.push(m); } } satisfies Mailer; }
  static async start() { const c = new TrustCompany(); c.jordan = await c.member("Jordan", "admin", "Avery"); c.casey = await c.member("Casey", "owner", "Morgan"); return c; }
  data = (who: Who = this.jordan) => this.ok<AdminView>("GET", "ws/data/trust", {}, who);
  async approve(kind: string) {
    const a = (await this.data()).approvals.find((x) => x.kind === kind && x.status === "Pending")!;
    return this.call("POST", `ws/four-eyes/${a.id}/approve`, { reason: "Checked and agreed with the team" }, this.casey);
  }
  async pageOn() { await this.ok("POST", "ws/trust/public-page", { enabled: true }, this.jordan); expect((await this.approve("trust.public-page")).status).toBe(200); }
  attach(id: string, name = "file.pdf", bytes: Uint8Array = onePagePdf(), who = this.jordan) {
    const r: Req = { method: "POST", path: ["ws", "trust", "resources", id, "file"], body: { name }, raw: bytes, ip: "198.51.100.7", cookies: { [COOKIE]: who.cookie }, headers: { origin: "https://app.example.test", "content-type": "application/octet-stream", "user-agent": "Mozilla/5.0 Chrome/140" } };
    return handle(this.d, r);
  }
  /** A document with a file, under NDA. */
  async doc(name: string, file = "file.pdf", bytes?: Uint8Array) { const { id } = await this.ok<{ id: string }>("POST", "ws/trust/resources", { name }, this.jordan); expect((await this.attach(id, file, bytes)).status).toBe(200); return id; }
  async makePublic(id: string) { await this.ok("POST", `ws/trust/resources/${id}/visibility`, {}, this.jordan); expect((await this.approve("trust.publish")).status).toBe(200); }
  visitor(method: string, path: string, data: Record<string, unknown> = {}, cookie = ""): Promise<Res> {
    return handle(this.d, { method, path: ["trust-public", "northwind", ...path.split("/").filter(Boolean)], body: data, ip: "198.51.100.9", cookies: cookie ? { [VCOOKIE]: cookie } : {}, headers: { origin: "https://app.example.test", "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } });
  }
  page = async (cookie = "") => body<PublicView>(await this.visitor("GET", "", {}, cookie));
  async visit(email: string) {
    await this.visitor("POST", "code", { email }); const code = /is (\d{6})/.exec(this.sent[this.sent.length - 1].text)![1];
    const v = await this.visitor("POST", "verify", { email, code }); return v.cookies![0].match(new RegExp(`${VCOOKIE}=([^;]*)`))![1];
  }
  mails = (to: string, re: RegExp) => this.sent.filter((m) => m.to === to && re.test(m.subject));
  /** The visitor asks and is granted these documents. */
  async granted(email: string, ids: string[]) {
    const c = await this.visit(email); expect(body<{ queued: boolean }>(await this.visitor("POST", "requests", { reason: "Vendor due diligence", ...WHO }, c)).queued).toBe(true);
    await this.grantNewest(ids); return c;
  }
  async grantNewest(ids: string[]) { const q = (await this.data()).requests[0]; await this.ok("POST", `ws/trust/requests/${q.id}/approve`, { resourceIds: ids }, this.casey); }
}
