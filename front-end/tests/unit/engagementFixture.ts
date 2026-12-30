import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* One synthetic company on the in-memory stand-ins, through `handle` as /api runs it: management (Jordan Avery, admin; Owen Hart, owner), staff
   (Priya Nair) and three members of an audit firm (Morgan Blake, Kim Park, Lee Ward), with an ISO 27001 engagement. Used by the tests of the
   engagement's rules. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const DAY = 86_400_000;
export interface Who { id: string; name: string; email: string; cookie: string }
export const body = <T,>(r: Res) => r.body as T;
export const err = (r: Res) => [r.status, (r.body as { error?: string } | undefined)?.error];
export class Company {
  clock = 1_800_000_000_000; auth = new MemoryAuth(() => this.clock); store = new MemoryStore(() => this.clock); dir = new MemoryDirectory(this.store);
  plat = new MemoryPlatform(this.store, this.dir); ws = new MemoryWsStore(this.store); id = this.dir.addCompany("acme-eu", "Acme Test Co"); private used = new Map<string, number>();
  d: Deps = { auth: this.auth, store: this.store, dir: this.dir, plat: this.plat, sup: new MemorySupport(this.store, this.dir, this.plat), ws: this.ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => this.clock };
  call = async (method: string, path: string, b: Record<string, unknown> = {}, cookie = "", raw?: Uint8Array): Promise<Res> => {
    const r: Req = { method, path: path.split("/").filter(Boolean), body: b, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, raw,
      headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
    return handle(this.d, r);
  };
  async signIn(u: { email: string }) {
    const st = await this.call("POST", "auth/sign-in", { email: u.email, password: PW });
    const step = Math.floor(this.clock / 30_000); if ((this.used.get(u.email) ?? -1) >= step) this.clock = (step + 1) * 30_000 + 1_000;
    this.used.set(u.email, Math.floor(this.clock / 30_000));
    const v = await this.call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await totpAt(this.auth.secretOf(u.email)!, this.clock) });
    return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
  }
  async member(email: string, role: string, name: string): Promise<Who> {
    const id = await this.auth.createUser(email, PW, name); await this.auth.confirmUser(id);
    await this.store.insertProfile({ id, email, person: name, status: "Active", requestedAt: this.clock }); this.dir.addMember(this.id, id, role);
    return { id, name, email, cookie: await this.signIn({ email }) };
  }
  /** Runs a request that must succeed and returns its body. */
  ok = async <T = Record<string, unknown>,>(u: Who, method: string, path: string, b: Record<string, unknown> = {}, raw?: Uint8Array): Promise<T> => {
    const r = await this.call(method, `ws/${path}`, b, u.cookie, raw); if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`); return body<T>(r);
  };
  post = <T = Record<string, unknown>,>(u: Who, path: string, b: Record<string, unknown> = {}) => this.ok<T>(u, "POST", path, b);
  get = <T = Record<string, unknown>,>(u: Who, path: string) => this.ok<T>(u, "GET", path);
  try = async (u: Who, path: string, b: Record<string, unknown> = {}, method = "POST") => err(await this.call(method, `ws/${path}`, b, u.cookie));
  day = (n: number) => new Date(this.clock + n * DAY).toISOString().slice(0, 10);
  log = (action: string) => this.store.auditLog.filter((x) => x.action === action);
  told = (u: Who) => this.store.notices.filter((n) => n.userId === u.id).map((n) => n.text);
  /** A later day: every person given signs in again. */
  async later(days: number, ...people: Who[]) { this.clock += days * DAY; for (const p of people) p.cookie = await this.signIn(p); }
}
/** The company with its people and the engagement, GOV-1 shared with it. No auditor has access yet. */
export async function engagement() {
  const co = new Company();
  const jordan = await co.member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await co.member("casey@acme.example", "admin", "Casey Morgan"); const owen = await co.member("owen@acme.example", "owner", "Owen Hart");
  const priya = await co.member("priya@acme.example", "employee", "Priya Nair"); const morgan = await co.member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  const kim = await co.member("kim@auditfirm.example", "auditor", "Kim Park"); const lee = await co.member("lee@auditfirm.example", "auditor", "Lee Ward");
  await co.post(jordan, "controls/adopt", { ids: ["GOV-1", "IAM-1"], ownerId: owen.id });
  const { id: aud } = await co.post<{ id: string }>(jordan, "audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" });
  await co.post(jordan, `audits/${aud}/shared`, { kind: "controls", id: "GOV-1", on: true });
  const grant = (to: Who, x: Record<string, unknown> = {}) => co.post(jordan, `audits/${aud}/auditor-access`, { auditorId: to.id, until: co.day(30), ...x });
  const revoke = () => co.post(jordan, `audits/${aud}/auditor-access/revoke`, { reason: "The audit firm changed its people" });
  return { co, jordan, casey, owen, priya, morgan, kim, lee, aud, grant, revoke };
}
