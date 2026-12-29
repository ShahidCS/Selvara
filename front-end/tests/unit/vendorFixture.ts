import { expect } from "vitest";
import type { Req, Res } from "@/server/core";
import type { Mailer, MailMessage } from "@/server/mail";
import { VCOOKIE } from "@/server/visitor";
import { totpAt } from "@/lib/totp";
import { body, Company, type Who } from "./companyFixture";
import { handle } from "./confirmedHandle";
import { onePagePdf } from "./pdfFixture";

/* One synthetic company with email that sends the short questionnaire to a vendor contact, who signs in to the vendor portal. */
export const LEAD = "contact@vendor.example";
export type Item = { answer: string; comment: string; rev: number; file: { name: string } | null; noFile?: boolean };
export type View = { items: Record<string, Item>; questions: { id: string; critical: boolean }[]; readiness: { unanswered: number; noEvidence: number; clar: number; ready: boolean }; files: boolean; status: string; expiresAt: number };

export class VendorCompany extends Company {
  sent: MailMessage[] = []; jordan!: Who; vendorId = ""; qid = "";
  constructor() { super(); this.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { this.sent.push(m); } } satisfies Mailer; }
  static async start(tier = "Low") {
    const c = new VendorCompany(); c.jordan = await c.member("Jordan", "admin", "Avery");
    c.vendorId = (await c.ok<{ id: string }>("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier, data: false }, c.jordan)).id;
    c.qid = (await c.ok<{ id: string }>("POST", `ws/vendors/${c.vendorId}/questionnaire/email`, { email: LEAD }, c.jordan)).id; return c;
  }
  portal(method: string, path: string, data: Record<string, unknown> = {}, session = "", raw?: Uint8Array): Promise<Res> {
    const r: Req = { method, path: ["vendor-portal", ...path.split("/").filter(Boolean)], body: data, raw, ip: "198.51.100.9", cookies: session ? { [VCOOKIE]: session } : {},
      headers: { origin: "https://app.example.test", "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
    return handle(this.d, r);
  }
  private last = (re: RegExp) => re.exec([...this.sent].reverse().find((m) => m.to === LEAD && re.test(m.text))!.text)![1];
  token = () => this.last(/#t=([A-Za-z0-9_-]+)/);
  code = () => this.last(/code for .* is (\d{6})/);
  codes = () => this.sent.filter((m) => /code for/.test(m.text));
  private session = (r: Res) => r.cookies![0].match(new RegExp(`${VCOOKIE}=([^;]*)`))![1];
  private secret = "";
  async signIn(): Promise<string> {
    const token = this.token(); expect((await this.portal("POST", "verify-email", { token, email: LEAD })).status).toBe(200);
    const first = this.session(await this.portal("POST", "verify-code", { token, email: LEAD, code: this.code() })); this.clock += 31_000;
    const enroll = !this.secret; if (enroll) this.secret = body<{ secret: string }>(await this.portal("POST", "mfa/enroll", {}, first)).secret;
    const r = await this.portal("POST", enroll ? "mfa/confirm" : "mfa/verify", { code: await totpAt(this.secret, this.clock) }, first); expect(r.status).toBe(200); return this.session(r);
  }
  view = async (session: string) => body<View>(await this.portal("GET", "questionnaire", {}, session));
  file = (session: string, q: string, name = "report.pdf") => this.portal("POST", `files/${q}`, { name }, session, onePagePdf());
  /** Answers these questions the same way (every question when none is named). */
  async answer(session: string, answer: string, comment: string, ids?: string[]) {
    const v = await this.view(session); const items = Object.fromEntries((ids ?? v.questions.map((q) => q.id)).map((id) => [id, { answer, comment, rev: v.items[id].rev }]));
    const r = await this.portal("POST", "draft", { items }, session); expect(r.status, JSON.stringify(r.body)).toBe(200); return body<View>(r);
  }
  submit = (session: string) => this.portal("POST", "submit", {}, session);
  /** The questionnaire as the company sees it. */
  seen = async () => (await this.ok<{ questionnaires: { status: string; answers: string[]; portal: { items: Record<string, Item>; questions: { id: string; critical: boolean }[] } }[] }>("GET", "ws/data/vendors", {}, this.jordan)).questionnaires[0];
}
