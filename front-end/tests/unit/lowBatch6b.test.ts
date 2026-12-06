import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, queryOf, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { changeApprover, whyCannotChangeApprover } from "@/features/policies/services/policies";
import { revokeAuditorAccess } from "@/services/audits";

/* Low batch 6b: GAP-020 a Company Admin names another approver for an Approved policy version waiting to be published, with a reason (never
   themselves, an author or last editor, the owner or the submitter), so a version whose approver left or lost the role can still be published;
   GAP-024 management revokes an external auditor's access now, with a reason, without completing the engagement. Through `handle`, as /api
   runs it, against the in-memory stand-ins; the demonstration's services after. Synthetic people only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, query?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, query: queryOf(query === undefined ? undefined : `?${query}`),
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
type Who = { id: string; email: string; cookie: string };
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, email, cookie: await signIn(email) };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error: string }).error;
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const taylor = await member("taylor@acme.example", "owner", "Taylor Reed");
  const ana = await member("ana@acme.example", "analyst", "Ana Silva");
  return { jordan, casey, owen, taylor, ana };
}

describe("GAP-020: a Company Admin names another approver for an approved version", () => {
  type V = { ver: string; status: string; approver?: string; approverId?: string; approvedBy?: string; publishedBy?: string };
  type P = { id: string; versions: V[]; changeLog: { action: string; reason: string; by: string }[] };
  const pol = async (cookie: string, id: string) => body<{ policies: P[] }>(await call("GET", "ws/data/policies", {}, cookie)).policies.find((p) => p.id === id)!;
  /** Jordan (admin) writes and owns the policy and names Owen, who approves it: v1.0 is Approved, waiting for Owen to publish it. */
  async function approved(t: Awaited<ReturnType<typeof team>>) {
    const id = body<{ id: string }>(await call("POST", "ws/policies", { name: "Acceptable use", body: "Use company systems for work.", cycle: 12 }, t.jordan.cookie)).id;
    expect((await call("POST", `ws/policies/${id}/submit`, { approverId: t.owen.id }, t.jordan.cookie)).status).toBe(200);
    const r = body<{ hash: string }>(await call("POST", `ws/policies/${id}/review`, {}, t.owen.cookie));
    expect((await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: r.hash }, t.owen.cookie)).status).toBe(200);
    return id;
  }

  it("Casey names Taylor with a reason: the approval stays Owen's, Taylor publishes it, Owen no longer can, and it is audited and told", async () => {
    const t = await team(); const id = await approved(t);
    const res = await call("POST", `ws/policies/${id}/approver-change`, { approverId: t.taylor.id, reason: "Owen is on extended leave until March" }, t.casey.cookie);
    expect(res.status).toBe(200); expect(body<{ approver: string }>(res).approver).toBe("Taylor Reed");
    const p = await pol(t.jordan.cookie, id); const w = p.versions.find((v) => v.status === "Approved")!;
    expect(w).toMatchObject({ approver: "Taylor Reed", approverId: t.taylor.id, approvedBy: "Owen Hart" });
    expect(p.changeLog.at(-1)).toMatchObject({ action: "Approver changed", reason: "Owen Hart → Taylor Reed: Owen is on extended leave until March", by: "Casey Morgan" });
    expect(log("policy.approver.changed").map((e) => [e.actor, e.target])).toEqual([["Casey Morgan", `${id} v1.0, approved by Owen Hart: Owen Hart → Taylor Reed; reason: Owen is on extended leave until March`]]);
    expect(store.notices.filter((n) => n.userId === t.taylor.id && n.text.includes("named you the approver")).map((n) => n.text))
      .toEqual([`Casey Morgan named you the approver of policy ${id} Acceptable use v1.0, approved and waiting to be published.`]);
    expect(store.notices.filter((n) => n.userId === t.owen.id && n.text.includes("in your place")).map((n) => n.text))
      .toEqual([`Casey Morgan named Taylor Reed the approver of policy ${id} v1.0 in your place: Owen is on extended leave until March`]);
    // Owen, no longer the approver, cannot publish; Taylor reads it and publishes the version Owen approved
    const o = body<{ hash: string }>(await call("POST", `ws/policies/${id}/review`, {}, t.owen.cookie));
    expect((await call("POST", `ws/policies/${id}/publish`, { hash: o.hash }, t.owen.cookie)).status).toBe(403);
    const r = body<{ hash: string }>(await call("POST", `ws/policies/${id}/review`, {}, t.taylor.cookie));
    expect((await call("POST", `ws/policies/${id}/publish`, { hash: r.hash }, t.taylor.cookie)).status).toBe(200);
    expect((await pol(t.jordan.cookie, id)).versions.find((v) => v.ver === "1.0")).toMatchObject({ status: "Published", approvedBy: "Owen Hart", publishedBy: "Taylor Reed" });
  });

  it("refused: not a Company Admin, no reason, naming oneself, the author or owner, the approver again, or a version not yet approved", async () => {
    const t = await team(); const id = await approved(t);
    const go = (who: Who, x: Record<string, unknown>) => call("POST", `ws/policies/${id}/approver-change`, x, who.cookie);
    const why = "The approver has left the company";
    let r = await go(t.taylor, { approverId: t.casey.id, reason: why }); // an owner (not an admin)
    expect(r.status).toBe(403); expect(err(r)).toBe("Not permitted: changing the approver of an approved version requires admin.");
    r = await go(t.casey, { approverId: t.taylor.id, reason: "short" }); expect(r.status).toBe(400); expect(err(r)).toBe("A reason of at least 10 characters is required.");
    r = await go(t.casey, { approverId: t.casey.id, reason: why }); expect(r.status).toBe(403); expect(err(r)).toBe("Segregation of duties: you cannot name yourself as the approver.");
    r = await go(t.casey, { approverId: t.jordan.id, reason: why }); expect(r.status).toBe(403); expect(err(r)).toBe("Segregation of duties: the approver cannot be the author or a last editor.");
    r = await go(t.casey, { approverId: t.owen.id, reason: why }); expect(r.status).toBe(400); expect(err(r)).toBe("Owen Hart is already the approver.");
    r = await go(t.casey, { approverId: t.ana.id, reason: why }); expect(r.status).toBe(400); expect(err(r)).toBe("Choose an approver with the admin or owner role.");
    expect(log("policy.approver.changed")).toHaveLength(0);
    // a version in review: its owner names the approver; this route is only for an approved version
    const id2 = body<{ id: string }>(await call("POST", "ws/policies", { name: "Clean desk", body: "Clear your desk.", cycle: 12 }, t.jordan.cookie)).id;
    expect((await call("POST", `ws/policies/${id2}/submit`, { approverId: t.owen.id }, t.jordan.cookie)).status).toBe(200);
    r = await call("POST", `ws/policies/${id2}/approver-change`, { approverId: t.taylor.id, reason: why }, t.casey.cookie);
    expect(r.status).toBe(400); expect(err(r)).toMatch(/^Only an approved version waiting to be published has its approver changed here\./);
  });
});

describe("GAP-024: revoke auditor access without completing the engagement", () => {
  type A = { id: string; stage: string; auditorAccess: string; access: { status: string; revokeReason?: string; endedBy?: string }; findings: { id: string; status: string }[]; irs: { id: string; status: string }[] };
  const until = () => new Date(clock + 20 * 86400_000).toISOString().slice(0, 10);
  const list = async (cookie: string) => body<{ audits: A[] }>(await call("GET", "ws/data/audits", {}, cookie)).audits;

  it("a reason, management only, immediate: the engagement keeps its stage, the auditor's drafts stay, and access can be granted again", async () => {
    const t = await team(); const mo = await member("mo@audit.example", "auditor", "Mo Reyes");
    const { id } = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance" }, t.jordan.cookie));
    expect((await call("POST", `ws/audits/${id}/auditor-access`, { auditorId: mo.id, until: until() }, t.jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/audits/${id}/information-requests`, { item: "Access review records for Q3" }, mo.cookie)).status).toBe(200);
    expect((await call("POST", `ws/audits/${id}/findings`, { title: "Leavers keep access for weeks", sev: "Medium" }, mo.cookie)).status).toBe(200);
    // complete & end is refused while the auditor's draft and request are open (the reason GAP-024 was raised)
    expect((await call("POST", `ws/audits/${id}/auditor-access/end`, { reason: "Ending the engagement early" }, t.jordan.cookie)).status).toBe(400);
    let r = await call("POST", `ws/audits/${id}/auditor-access/revoke`, { reason: "Conflict of interest found" }, t.ana.cookie);
    expect(r.status).toBe(403);
    r = await call("POST", `ws/audits/${id}/auditor-access/revoke`, { reason: "short" }, t.casey.cookie);
    expect(r.status).toBe(400); expect(err(r)).toBe("A reason for revoking auditor access of at least 10 characters is required.");
    r = await call("POST", `ws/audits/${id}/auditor-access/revoke`, { reason: "Conflict of interest found at the audit firm" }, t.casey.cookie);
    expect(r.status).toBe(200); expect(body<{ stage: string }>(r).stage).toBe("Fieldwork");
    const a = (await list(t.jordan.cookie)).find((x) => x.id === id)!;
    expect(a).toMatchObject({ stage: "Fieldwork", auditorAccess: "ended", access: { status: "ended", endedBy: "Casey Morgan", revokeReason: "Conflict of interest found at the audit firm" } });
    expect(a.findings.map((f) => f.status)).toEqual(["Draft"]); expect(a.irs.map((x) => x.status)).toEqual(["Open"]);
    expect(log("audit.auditor.access.revoked").map((e) => [e.actor, e.target]))
      .toEqual([["Casey Morgan", `${id} ISO 27001 surveillance: Mo Reyes (granted until ${until()}) by Casey Morgan; the engagement stays at Fieldwork; reason: Conflict of interest found at the audit firm`]]);
    expect(store.notices.filter((n) => n.userId === mo.id && n.text.includes("ended your auditor access")).map((n) => n.text)).toEqual(["Casey Morgan ended your auditor access to ISO 27001 surveillance."]);
    // at once: the auditor no longer sees the engagement or acts on it
    expect(await list(mo.cookie)).toEqual([]);
    r = await call("POST", `ws/audits/${id}/information-requests`, { item: "One more population please" }, mo.cookie);
    expect(r.status).toBe(403); expect(err(r)).toBe("Auditor access for this engagement has ended.");
    // revoking again is refused; access can be granted again (here to the same auditor), and the engagement was never completed
    expect(err(await call("POST", `ws/audits/${id}/auditor-access/revoke`, { reason: "Conflict of interest found" }, t.casey.cookie))).toBe("Auditor access is not granted.");
    expect((await call("POST", `ws/audits/${id}/auditor-access`, { auditorId: mo.id, until: until() }, t.jordan.cookie)).status).toBe(200);
    expect((await list(mo.cookie)).map((x) => x.id)).toEqual([id]);
    expect(log("audit.auditor.access.ended")).toHaveLength(0);
  });
});

describe("the demonstration follows the same rules", () => {
  beforeEach(() => { appStore.set({ role: "admin" }); }); // Jordan Avery, Company Admin
  it("GAP-020: a Company Admin names another approver for an approved version, never themselves or the author", async () => {
    DATA.policies.push({ id: "POL-D20", name: "Demo retention", status: "Approved", ver: "1.0", owner: "Casey Morgan", creator: "Casey Morgan", review: "", body: "Keep records for seven years.",
      versions: [{ ver: "1.0", name: "Demo retention", status: "Approved", body: "Keep records for seven years.", note: "First version", cycle: 12, author: "Casey Morgan", editors: ["Casey Morgan"], lastEditor: "Casey Morgan", createdAt: "2026-01-01",
        approver: "Owen Hart", approverRole: "Control, Policy and Risk Owner", approvedBy: "Owen Hart", approvedAt: "2026-01-02", effective: "2026-01-02" }],
      changeLog: [], exceptions: [], mappedControls: [], acceptance: { required: 0, done: 0 } });
    const p = DATA.policies.find((x: { id: string }) => x.id === "POL-D20");
    expect(whyCannotChangeApprover(p)).toBeNull();
    await expect(changeApprover("POL-D20", "Jordan Avery", "The approver has left the company")).rejects.toThrow("Segregation of duties: you cannot name yourself as the approver.");
    await expect(changeApprover("POL-D20", "Casey Morgan", "The approver has left the company")).rejects.toThrow("Segregation of duties: the approver cannot be the author or a last editor.");
    await expect(changeApprover("POL-D20", "Taylor Reed", "short")).rejects.toThrow("A reason of at least 10 characters is required.");
    expect(await changeApprover("POL-D20", "Taylor Reed", "The approver has left the company")).toEqual({ approver: "Taylor Reed" });
    expect(p.versions[0]).toMatchObject({ approver: "Taylor Reed", approvedBy: "Owen Hart", status: "Approved" });
    appStore.set({ role: "owner" });
    expect(whyCannotChangeApprover(p)).toBe("Not permitted: changing the approver of an approved version requires admin.");
  });
  it("GAP-024: revoking ends access without completing the engagement", async () => {
    DATA.audits.push({ id: "AUD-D24", name: "Demo surveillance", fw: "ISO 27001", auditor: "Demo firm", lead: "External", stage: "Fieldwork", scope: "x", period: "x", progress: 40, opened: "2026-01-01",
      pbc: [], tests: [], findings: [{ id: "F-D1", title: "A drafted finding", sev: "Low", status: "Draft", rec: "", issue: "" }], irs: [], auditorAccess: "granted" });
    const a = DATA.audits.find((x: { id: string }) => x.id === "AUD-D24");
    await expect(revokeAuditorAccess("AUD-D24", "short")).rejects.toThrow("A reason for revoking auditor access of at least 10 characters is required.");
    expect(await revokeAuditorAccess("AUD-D24", "Conflict of interest found")).toBe(true);
    expect(a).toMatchObject({ auditorAccess: "ended", stage: "Fieldwork", access: { revokeReason: "Conflict of interest found" } });
    await expect(revokeAuditorAccess("AUD-D24", "Conflict of interest found")).rejects.toThrow("Auditor access is not granted.");
  });
});
