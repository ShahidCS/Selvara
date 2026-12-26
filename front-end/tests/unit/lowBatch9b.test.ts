import { afterEach, beforeEach, describe, expect, it } from "vitest";

/* Low findings, batch 9b (owner decision 13): an External Auditor reads the company audit log during their engagement (GAP-071), and the
   application security spec's permission matrix says who reads the log as the code does (GAP-074). A Company Admin shares one period of the
   log with an engagement (deny by default: nothing is shared by granting access); the engagement's assigned auditor reads the entries made in
   it, only while their access is live, never an entry that names another engagement and never a member id; sharing, stopping and every page
   read are recorded. Synthetic people and companies only. */
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle, mintStepUp } from "./confirmedHandle";
import { STEP_UP_AUDITLOG } from "@/lib/exportDatasets";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { LOG_READ_AUDITOR_ONLY, logPeriodBlock, namesOtherEngagement } from "@/lib/rulesWs";
import { logShareOf, readSharedLog, setLogShare, whyCannotReadSharedLog, whyCannotShareLog } from "@/services/audits";
import spec from "@/features/appsec/data/appsecSpec.json";

const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> => {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
};
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => [r.status, body<{ error: string }>(r).error];
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const DAY = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
async function code(email: string) {
  const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(auth.secretOf(email)!, clock);
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, cookie: await signIn(email) };
}
type Page = { period: { from: string; to: string }; entries: Record<string, unknown>[]; next: number | null };
/** A company (admin, owner, analyst, two External Auditors) with an engagement whose auditor, Morgan, has live access for 30 days. */
async function company() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const ana = await member("ana@acme.example", "analyst", "Ana Silva");
  const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  const pat = await member("pat@otherfirm.example", "auditor", "Pat Quinn");
  const aud = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.cookie)).id;
  expect((await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: dayOf(clock + 30 * DAY) }, jordan.cookie)).status).toBe(200);
  return { jordan, owen, ana, mo, pat, aud, day0: dayOf(clock) };
}
const share = (aud: string, from: string, to: string, cookie: string) => call("POST", `ws/audits/${aud}/log-share`, { from, to }, cookie);
const read = (aud: string, cookie: string, before?: number) => call("GET", `ws/audits/${aud}/log${before ? `/before/${before}` : ""}`, {}, cookie);

describe("GAP-071: a Company Admin shares one period of the audit log with an engagement", () => {
  it("the auditor reads only the entries made in it, newest first, with names and never ids; entries naming another engagement are left out", async () => {
    const { jordan, mo, aud, day0 } = await company();
    // three days later (written as the server would then): an entry about this engagement and one that names another engagement
    const day3 = dayOf(clock + 3 * DAY); const other = "AUD-02";
    await d.ws.tx({ id: jordan.id, name: "Jordan Avery", role: "admin", tenantId: ACME, ip: "198.51.100.7" }, clock + 3 * DAY, async (t) => {
      await t.audit("audit.created", `${other} SOC 2 Type II`, "Audit"); await t.audit("audit.pbc.added", `${aud}: Access review for Q4`, "Audit");
    });

    expect((await share(aud, day0, dayOf(Date.parse(day0) + DAY), jordan.cookie)).status).toBe(200);
    expect(log("audit.log.shared").map((x) => x.target)).toEqual([`${aud} ISO 27001 surveillance: audit log ${day0} to ${dayOf(Date.parse(day0) + DAY)} by Jordan Avery`]);
    const first = body<Page>(await read(aud, mo.cookie));
    expect(first.period).toEqual({ from: day0, to: dayOf(Date.parse(day0) + DAY) });
    expect(first.entries.length).toBeGreaterThan(0);
    expect(first.entries.every((e) => String(e.at).slice(0, 10) === day0)).toBe(true); // nothing from day 3
    expect(first.entries.map((e) => e.action)).toContain("audit.auditor.access.granted");
    const seqs = first.entries.map((e) => Number(e.seq)); expect(seqs).toEqual([...seqs].sort((a, b) => b - a)); // newest first
    expect(first.next).toBeNull();
    const text = JSON.stringify(first);
    for (const id of [jordan.id, mo.id]) expect(text).not.toContain(id);
    expect(Object.keys(first.entries[0]).sort()).toEqual(["action", "actor", "at", "atMs", "cat", "hash", "prev", "seq", "target", "v"].filter((k) => k in first.entries[0]).sort());
    expect(log("audit.log.read").map((x) => [x.actor, x.target])).toEqual([["Morgan Blake", `${aud} ISO 27001 surveillance: ${first.entries.length} entries of ${day0} to ${dayOf(Date.parse(day0) + DAY)} by Morgan Blake`]]);

    // a longer period, shared in place of the first: day 3's entries now, except the one that names the other engagement
    expect((await share(aud, day0, day3, jordan.cookie)).status).toBe(200);
    expect(log("audit.log.shared").at(-1)!.target).toBe(`${aud} ISO 27001 surveillance: audit log ${day0} to ${day3} by Jordan Avery (was ${day0} to ${dayOf(Date.parse(day0) + DAY)})`);
    const second = body<Page>(await read(aud, mo.cookie));
    expect(second.entries.map((e) => e.action)).toEqual(expect.arrayContaining(["audit.pbc.added", "audit.log.shared", "audit.log.read"]));
    expect(second.entries.some((e) => String(e.at).slice(0, 10) === day3)).toBe(true);
    expect(second.entries.some((e) => String(e.target).includes(other))).toBe(false);
    expect(store.auditLog.some((x) => x.action === "audit.created" && x.target.startsWith(other))).toBe(true); // it is in the log, not in what the auditor reads
    expect(store.notices.some((n) => n.userId === mo.id && n.text === `Jordan Avery shared the audit log from ${day0} to ${day3} with you on ISO 27001 surveillance.`)).toBe(true);
  });

  it("why a member was suspended or resumed is withheld from the auditor, the package and support; a company admin reads it", async () => {
    const { jordan, owen, ana, mo, aud, day0 } = await company(); const casey = await member("casey@acme.example", "admin", "Casey Morgan"); const robin = await member("robin@acme.example", "admin", "Robin Vale");
    const go = async (path: string, reason: string, cookie: string, status = 200) => { const r = await call("POST", path, { reason }, cookie); expect(r.status).toBe(status); return body<{ id?: string }>(r); };
    await go(`ws/members/${ana.id}/suspend`, "Synthetic secret one; requested by nobody", jordan.cookie); await go(`ws/members/${ana.id}/resume`, "Synthetic secret two", jordan.cookie);
    await go(`ws/members/${casey.id}/suspend`, "Synthetic secret three", jordan.cookie); const no = await go(`ws/members/${casey.id}/resume`, "Synthetic secret four", jordan.cookie, 202);
    await go(`team/approvals/${no.id}/reject`, "Synthetic secret five", robin.cookie); const yes = await go(`ws/members/${casey.id}/resume`, "Synthetic secret six", jordan.cookie, 202);
    await go(`team/approvals/${yes.id}/approve`, "Synthetic secret seven", robin.cookie);
    expect((await share(aud, day0, dayOf(clock), jordan.cookie)).status).toBe(200);
    const seen = body<Page>(await read(aud, mo.cookie)).entries; const about = seen.filter((e) => /^member\.(suspended|resumed)$|team-resume/.test(String(e.action)));
    expect(about.map((e) => e.action)).toEqual(expect.arrayContaining(["member.suspended", "member.resumed", "approval.team-resume.requested", "approval.team-resume.rejected", "approval.team-resume.approved"]));
    for (const e of about) expect(e.target).toMatch(/^[^;]+; reason withheld$/); expect(JSON.stringify(seen)).not.toContain("Synthetic secret");
    // the stored entries keep it, and so does the company admins' own view; nobody else opens that one
    expect(log("member.suspended")[0].target).toBe("Ana Silva; reason: Synthetic secret one; requested by nobody");
    expect(JSON.stringify((await call("GET", "ws/data/auditlog", {}, jordan.cookie)).body)).toContain("Synthetic secret one"); expect((await call("GET", "ws/data/auditlog", {}, owen.cookie)).status).toBe(403);
    const pack = await call("POST", "ws/auditlog/packages", { stepUp: await mintStepUp(d, jordan.cookie, `export:${STEP_UP_AUDITLOG}`) }, jordan.cookie); expect(pack.status).toBe(200); // made to be handed to an auditor
    const content = body<{ content: string }>(pack).content; expect(content).toContain("Ana Silva; reason withheld"); expect(content).not.toContain("Synthetic secret");
    const support = new MemorySupport(store, dir, d.plat as MemoryPlatform); support.session = async () => ({ company: { id: ACME } }) as Awaited<ReturnType<MemorySupport["session"]>>;
    const v = JSON.stringify(await support.view("sam", ACME, "audit", "198.51.100.9", clock)); expect(v).toContain("Ana Silva; reason withheld"); expect(v).not.toContain("Synthetic secret");
  });

  it("deny by default: nothing shared, another auditor, ended or expired access, and every other role read nothing", async () => {
    const { jordan, owen, ana, mo, pat, aud, day0 } = await company();
    expect(err(await read(aud, mo.cookie))).toEqual([404, "Shared audit log not found."]); // granting access shares none of the log
    expect((await share(aud, day0, day0, jordan.cookie)).status).toBe(200);
    expect(err(await read(aud, pat.cookie))).toEqual([404, "Audit not found."]); // another firm's auditor: the engagement does not exist for them
    expect(err(await read(aud, jordan.cookie))).toEqual([403, LOG_READ_AUDITOR_ONLY]); // admins read the whole log in Audit Logs
    expect(err(await read(aud, owen.cookie))).toEqual([403, LOG_READ_AUDITOR_ONLY]);
    expect(err(await read(aud, ana.cookie))).toEqual([403, "Not permitted."]); // no Audits module
    expect((await read(aud, mo.cookie)).status).toBe(200);
    expect(err(await call("GET", `ws/audits/${aud}/log/before/abc`, {}, mo.cookie))).toEqual([400, "Not a valid page."]);
    clock += 31 * DAY; // access runs out
    expect(err(await read(aud, await signIn("morgan@auditfirm.example")))).toEqual([404, "Audit not found."]);
    expect(log("audit.log.read")).toHaveLength(1); // refused reads record nothing
  });

  it("ending access (completing the engagement) ends the reads, and a completed engagement is locked", async () => {
    const { jordan, mo, aud, day0 } = await company();
    expect((await share(aud, day0, day0, jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/audits/${aud}/auditor-access/end`, { reason: "Fieldwork finished early" }, jordan.cookie)).status).toBe(200);
    expect(err(await read(aud, mo.cookie))).toEqual([404, "Audit not found."]);
    expect(err(await share(aud, day0, day0, jordan.cookie))).toEqual([400, "This engagement is complete and locked."]);
  });

  it("only a Company Admin shares; the period is checked; stopping is recorded and tells the auditor", async () => {
    const { jordan, owen, mo, aud, day0 } = await company();
    expect(err(await share(aud, day0, day0, owen.cookie))).toEqual([403, "Not permitted: sharing the audit log with an engagement requires admin."]);
    expect(err(await share(aud, day0, day0, mo.cookie))).toEqual([403, "Not permitted: sharing the audit log with an engagement requires admin."]);
    const tomorrow = dayOf(clock + DAY); const back = (n: number) => dayOf(clock - n * DAY);
    expect(err(await share(aud, tomorrow, tomorrow, jordan.cookie))).toEqual([400, "The period must start on or before today."]);
    expect(err(await share(aud, day0, back(1), jordan.cookie))).toEqual([400, "The period's first day must be on or before its last day."]);
    expect(err(await share(aud, back(1096), day0, jordan.cookie))).toEqual([400, "Choose a period of at most 3 years."]);
    expect(err(await share(aud, "2027-02-30", day0, jordan.cookie))).toEqual([400, "Choose the first and last day of the period."]);
    expect(log("audit.log.shared")).toHaveLength(0);
    expect((await share(aud, back(1095), day0, jordan.cookie)).status).toBe(200); // exactly 3 years (1,096 days) is allowed
    expect((await share(aud, back(1095), day0, jordan.cookie)).status).toBe(200); // the same period again changes nothing
    expect(log("audit.log.shared")).toHaveLength(1);

    expect(err(await call("POST", `ws/audits/${aud}/log-share`, { on: false }, owen.cookie))).toEqual([403, "Not permitted: sharing the audit log with an engagement requires admin."]);
    expect((await call("POST", `ws/audits/${aud}/log-share`, { on: false }, jordan.cookie)).status).toBe(200);
    expect(log("audit.log.unshared").map((x) => x.target)).toEqual([`${aud} ISO 27001 surveillance: audit log ${back(1095)} to ${day0} by Jordan Avery`]);
    expect(store.notices.some((n) => n.userId === mo.id && n.text === "Jordan Avery stopped sharing the audit log with you on ISO 27001 surveillance.")).toBe(true);
    expect(err(await read(aud, mo.cookie))).toEqual([404, "Shared audit log not found."]);
    const data = body<{ audits: { id: string; logShare?: unknown }[] }>(await call("GET", "ws/data/audits", {}, jordan.cookie));
    expect(data.audits.find((a) => a.id === aud)!.logShare).toBeUndefined();
  });

  it("the period is the sharer's own calendar days: from the start of the first to the end of the last, where they are", async () => {
    const { jordan, mo, aud } = await company();
    const r = (await handle(d, { method: "POST", path: ["ws", "audits", aud, "log-share"], body: { from: "2027-01-14", to: "2027-01-15" }, ip: "198.51.100.7", cookies: { [COOKIE]: jordan.cookie },
      headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140", "x-time-zone": "Asia/Karachi" } }));
    expect(r.status).toBe(200);
    const got = body<{ logShare: { fromAt: number; toAt: number } }>(r).logShare;
    expect([got.fromAt, got.toAt]).toEqual([Date.parse("2027-01-13T19:00:00Z"), Date.parse("2027-01-15T19:00:00Z")]); // UTC+5
    expect((await read(aud, mo.cookie)).status).toBe(200);
  });

  it("reads a page of 200 at a time, older pages by entry number, and records each page", async () => {
    const { jordan, mo, aud, day0 } = await company();
    await d.ws.tx({ id: jordan.id, name: "Jordan Avery", role: "admin", tenantId: ACME, ip: "198.51.100.7" }, clock, async (t) => {
      for (let i = 0; i < 230; i++) await t.audit("control.note.added", `GOV-1 note ${i}`, "Control");
    });
    expect((await share(aud, day0, day0, jordan.cookie)).status).toBe(200);
    const p1 = body<Page>(await read(aud, mo.cookie));
    expect(p1.entries).toHaveLength(200); expect(p1.next).toBe(Number(p1.entries[199].seq));
    const p2 = body<Page>(await read(aud, mo.cookie, p1.next!));
    expect(p2.entries.length).toBeGreaterThan(30); expect(p2.next).toBeNull();
    expect(p2.entries.every((e) => Number(e.seq) < p1.next!)).toBe(true);
    expect(new Set([...p1.entries, ...p2.entries].map((e) => e.seq)).size).toBe(p1.entries.length + p2.entries.length);
    expect(log("audit.log.read").map((x) => x.target)).toEqual([
      `${aud} ISO 27001 surveillance: 200 entries of ${day0} to ${day0} by Morgan Blake`,
      `${aud} ISO 27001 surveillance: ${p2.entries.length} entries of ${day0} to ${day0} before entry ${p1.next} by Morgan Blake`,
    ]);
  });
});

describe("GAP-071: the shared rules", () => {
  it("a period is real days, in order, started by today, at most 3 years", () => {
    expect(logPeriodBlock("2026-01-01", "2026-12-31", "2026-12-04")).toBeNull();
    expect(logPeriodBlock("2026-01-01", "2027-06-30", "2026-12-04")).toBeNull(); // it may run past today: entries are added as they are made
    expect(logPeriodBlock("", "2026-12-31", "2026-12-04")).toBe("Choose the first and last day of the period.");
    expect(logPeriodBlock("2026-02-29", "2026-03-01", "2026-12-04")).toBe("Choose the first and last day of the period.");
    expect(logPeriodBlock("2026-12-05", "2026-12-31", "2026-12-04")).toBe("The period must start on or before today.");
    expect(logPeriodBlock("2024-01-01", "2026-12-31", "2026-12-04")).toBeNull(); // 1,096 days
    expect(logPeriodBlock("2023-12-31", "2026-12-31", "2026-12-04")).toBe("Choose a period of at most 3 years.");
  });
  it("an entry names another engagement when its words carry another engagement id", () => {
    expect(namesOtherEngagement("audit.created AUD-02 SOC 2 Type II", "AUD-01")).toBe(true);
    expect(namesOtherEngagement("audit.pbc.added AUD-01: Access review", "AUD-01")).toBe(false);
    expect(namesOtherEngagement("evidence.request.created ER-3: Board minutes; for engagement AUD-12 Annual", "AUD-1")).toBe(true);
    expect(namesOtherEngagement("control.note.added GOV-1 note", "AUD-01")).toBe(false);
  });
});

describe("GAP-074: the permission matrix says who reads the company audit log as the code does", () => {
  it("platform staff in a support session, Company Admins, and the auditor for the shared period only", () => {
    expect(spec.matrixRoles).toEqual(["Super admin", "Company admin", "Policy owner", "Member", "Auditor"]);
    const row = spec.matrix.find((x) => x.action === "View company audit log")!;
    expect(row.cells[0]).toMatch(/support session/); expect(row.cells[1]).toBe("Yes"); expect(row.cells.slice(2, 4)).toEqual(["No", "No"]);
    expect(row.cells[4]).toBe("Period a Company Admin shares, while access is live");
  });
});

describe("GAP-071 in the demonstration: the same rules on the synthetic log", () => {
  const saved = JSON.stringify(DATA.audits); const savedLog = WS_AUDIT.length;
  afterEach(() => { DATA.audits = JSON.parse(saved); WS_AUDIT.length = savedLog; appStore.set({ role: "super" }); });
  it("a Company Admin shares October; the engagement's auditor reads it, recorded; an Owner may not share", async () => {
    const a = DATA.audits.find((x) => x.id === "AUD-01")! as Record<string, unknown>; a.auditorAccess = "granted"; // External, M. Blake
    appStore.set({ role: "owner" }); expect(whyCannotShareLog()).toBe("Not permitted: sharing the audit log with an engagement requires admin.");
    await expect(setLogShare("AUD-01", { from: "2026-10-01", to: "2026-10-31" })).rejects.toThrow("Not permitted: sharing the audit log with an engagement requires admin.");
    appStore.set({ role: "auditor" }); expect(whyCannotReadSharedLog(a)).toBe("No part of the audit log is shared with this engagement.");
    appStore.set({ role: "admin" }); expect(whyCannotReadSharedLog(a)).toBe(LOG_READ_AUDITOR_ONLY);
    await setLogShare("AUD-01", { from: "2026-10-01", to: "2026-10-31" });
    expect(logShareOf(a)).toMatchObject({ from: "2026-10-01", to: "2026-10-31", by: "Jordan Avery" });
    expect(WS_AUDIT.at(-1)).toMatchObject({ action: "audit.log.shared", target: `AUD-01 ${a.name}: audit log 2026-10-01 to 2026-10-31 by Jordan Avery` });
    appStore.set({ role: "auditor" }); expect(whyCannotReadSharedLog(a)).toBeNull();
    const pg = await readSharedLog("AUD-01");
    expect(pg.entries.length).toBeGreaterThan(0);
    expect(pg.entries.every((e) => e.at >= "2026-10-01" && e.at.slice(0, 10) <= "2026-10-31")).toBe(true);
    expect(WS_AUDIT.at(-1)).toMatchObject({ action: "audit.log.read", actor: "Morgan Blake", target: `AUD-01 ${a.name}: ${pg.entries.length} entries of 2026-10-01 to 2026-10-31 by Morgan Blake` });
    appStore.set({ role: "admin" }); await setLogShare("AUD-01", null);
    expect(WS_AUDIT.at(-1)!.action).toBe("audit.log.unshared"); expect(logShareOf(a)).toBeNull();
  });
});
