import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { isoDayOf } from "@/lib/rulesWs";
import type { Audit } from "@/server/ws/audits";

/* Gap G4 (review section 13.2): a governance setting changed during the period an audit engagement covers is flagged on the engagement and
   told to its auditors with live access. Server through `handle` against the in-memory stand-ins. Synthetic people only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear();
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock };
});
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> => handle(d, { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7",
  cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } } as Req);
async function member(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000; used.set(email, Math.floor(clock / 30_000));
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(secret, clock) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const DAY = 86_400_000;
async function engagement(id: string, from: string, to: string, auditorId: string) {
  const a = { id, name: `Engagement ${id}`, fw: "ISO 27001", auditor: "Sam Auditor", lead: "Jordan Lee", stage: "Fieldwork", scope: "Whole company", period: "Planning", progress: 0, opened: from,
    type: "Type II", periodFrom: from, periodTo: to, pbc: [], tests: [], findings: [], irs: [], populationsFrozen: false, createdBy: "Jordan Lee", createdById: "",
    access: { status: "granted", auditorId, auditor: "Sam Auditor", from, until: to } } as unknown as Audit;
  await d.ws.tx({ id: "", name: "System", role: "system", tenantId: ACME, ip: "system" }, clock, (t) => t.insert("audit", id, a));
}
const read = async (id: string) => d.ws.tx({ id: "", name: "System", role: "system", tenantId: ACME, ip: "system" }, clock, async (t) => (await t.get<Audit>("audit", id))!.data);

describe("governance changes during an engagement's covered period (gap G4)", () => {
  it("a tightening is flagged on the engagements whose period includes today, and their auditors are told", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Lee");
    const sam = await member("sam@auditfirm.example", "auditor", "Sam Auditor");
    const today = isoDayOf(clock); const day = (n: number) => isoDayOf(clock + n * DAY);
    await engagement("AUD-1", day(-30), day(30), sam.id); // covers today
    await engagement("AUD-2", day(-90), day(-31), sam.id); // over
    const r = await call("POST", "team/governance/evidence.validityMonths", { value: 6, reason: "" }, jordan.cookie);
    expect(r.status).toBe(200);
    expect((await read("AUD-1")).governanceChanges).toEqual([{ at: expect.stringMatching(new RegExp(`^${today}T`)), text: "Evidence validity: 12 months → 6 months (tightened)" }]);
    expect((await read("AUD-2")).governanceChanges).toBeUndefined();
    expect(store.auditLog.filter((x) => x.action === "audit.governance.flagged").map((x) => x.target)).toEqual([expect.stringMatching(/^AUD-1 Engagement AUD-1: governance changed/)]);
    expect(store.notices.filter((n) => n.userId === sam.id && /changed a governance setting/.test(n.text))).toHaveLength(1);
  });
});
