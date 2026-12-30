import { expect } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { MemoryDirectory } from "@/server/directory";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import type { Deps } from "@/server/types";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryWsStore } from "@/server/ws/store";
import { totpAt } from "@/lib/totp";
import { handle } from "./confirmedHandle";

/* One synthetic company on the in-memory stand-ins, called through `handle` as /api runs it. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
export interface Who { id: string; email: string; person: string; cookie: string }
export const body = <T,>(r: Res) => r.body as T;
export const errorOf = (r: Res) => (r.body as { error?: string } | undefined)?.error;

export class Company {
  clock = 1_800_000_000_000;
  auth = new MemoryAuth(() => this.clock); store = new MemoryStore(() => this.clock); dir = new MemoryDirectory(this.store);
  plat = new MemoryPlatform(this.store, this.dir); sup = new MemorySupport(this.store, this.dir, this.plat); ws = new MemoryWsStore(this.store);
  id = this.dir.addCompany("northwind", "Northwind Payments");
  d: Deps = { auth: this.auth, store: this.store, dir: this.dir, plat: this.plat, sup: this.sup, ws: this.ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => this.clock };
  private used = new Map<string, number>();
  call(method: string, path: string, data: Record<string, unknown> = {}, who?: Who | null, headers: Record<string, string> = {}): Promise<Res> {
    const r: Req = { method, path: path.split("?")[0].split("/").filter(Boolean), body: data, ip: "198.51.100.7", cookies: who ? { [COOKIE]: who.cookie } : {},
      headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140", ...headers } };
    return handle(this.d, r);
  }
  async ok<T = Record<string, unknown>>(method: string, path: string, data: Record<string, unknown> = {}, who?: Who | null): Promise<T> {
    const r = await this.call(method, path, data, who); expect([200, 201, 202, 204], `${path}: ${JSON.stringify(r.body)}`).toContain(r.status); return r.body as T;
  }
  async login(email: string): Promise<string> {
    const st = await this.call("POST", "auth/sign-in", { email, password: PW });
    const step = Math.floor(this.clock / 30_000); if ((this.used.get(email) ?? -1) >= step) this.clock = (step + 1) * 30_000 + 1_000;
    this.used.set(email, Math.floor(this.clock / 30_000));
    const v = await this.call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(this.auth.secretOf(email)!, this.clock) });
    return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
  }
  private async person(email: string, person: string) {
    const id = await this.auth.createUser(email, PW, person); await this.auth.confirmUser(id);
    await this.store.insertProfile({ id, email, person, status: "Active", requestedAt: this.clock }); return id;
  }
  async member(first: string, role: string, last = "Test"): Promise<Who> {
    const email = `${first.toLowerCase()}@northwind.example`; const person = `${first} ${last}`; const id = await this.person(email, person);
    this.dir.addMember(this.id, id, role); return { id, email, person, cookie: await this.login(email) };
  }
  async staff(first: string, role: "super" | "support"): Promise<Who> {
    const email = `${first.toLowerCase()}@platform.example`; const person = `${first} Staff`; const id = await this.person(email, person);
    this.dir.staff.set(id, role); return { id, email, person, cookie: await this.login(email) };
  }
  logged = (action: string) => this.store.auditLog.filter((x) => x.action === action);
  /** What a person was told. */
  told = (who: { id: string }) => this.store.notices.filter((n) => n.userId === who.id).map((n) => n.text);
}
