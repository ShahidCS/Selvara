import { describe, expect, it } from "vitest";
import { evidenceGap, evidenceMissing, hasEvidence } from "@/lib/vendorEvidence";
import { body } from "./companyFixture";
import { LEAD, VendorCompany } from "./vendorFixture";

/* The vendor portal: answers sent while files cannot be accepted, a new sign-in code, and the authenticator set-up. Synthetic data only. */
const scanner = { scan: async () => ({ clean: true, engine: "Test scanner" }) } as unknown as VendorCompany["d"]["scanner"];
const error = (r: { body?: unknown }) => (r.body as { error: string }).error;

describe("while the company cannot accept files", () => {
  it("a required Yes is sent with a comment, and the company sees that no evidence is attached", async () => {
    const c = await VendorCompany.start(); const s = await c.signIn(); expect((await c.view(s)).files).toBe(false);
    const v = await c.answer(s, "Y", ""); const must = v.questions.filter((q) => q.critical).map((q) => q.id); expect(must.length).toBeGreaterThan(1);
    expect(v.readiness).toMatchObject({ noEvidence: must.length, ready: false });
    const no = await c.submit(s); expect(no.status).toBe(400); expect(error(no)).toBe(evidenceMissing(must.length, false));
    const file = await c.file(s, must[0]); expect(file.status).toBe(422); expect(error(file)).toMatch(/^Files cannot be accepted at the moment/); expect(error(file)).not.toMatch(/scanner|malware/);
    expect((await c.answer(s, "Y", "Independent report from May, available on request", must)).readiness.ready).toBe(true);
    expect((await c.submit(s)).status).toBe(200);
    const q = await c.seen(); expect(q.status).toBe("Submitted"); expect(Object.entries(q.portal.items).filter(([, i]) => i.noFile).map(([id]) => id).sort()).toEqual([...must].sort());
    const at = q.portal.questions.findIndex((x) => x.id === must[0]); expect(q.answers[at]).toMatch(/ \[evidence not attached\]$/);
    expect(c.logged("vendor.questionnaire.submitted")[0].target).toMatch(/; evidence not attached for .*\(files could not be accepted\)$/);
    expect(c.told(c.jordan).filter((x) => /answers say Yes without the evidence attached, because files could not be accepted\.$/.test(x))).toHaveLength(1);
  });
  it("a reopened Yes takes a new comment then, and the file itself once files are accepted again", async () => {
    const c = await VendorCompany.start(); let s = await c.signIn(); await c.answer(s, "Y", "Described here"); await c.submit(s);
    const [a, b] = (await c.seen()).portal.questions.filter((q) => q.critical).map((q) => q.id);
    const reopen = async (ids: string[]) => { await c.ok("POST", `ws/vendor-questionnaires/${c.qid}/reopen`, { note: "Please send the report itself", questions: ids }, c.jordan); s = await c.signIn(); };
    await reopen([a]); expect((await c.view(s)).readiness).toMatchObject({ clar: 1, ready: false });
    expect((await c.answer(s, "Y", "Described in more detail", [a])).readiness.ready).toBe(true); expect((await c.submit(s)).status).toBe(200);
    expect((await c.seen()).portal.items[a].noFile).toBe(true); expect((await c.seen()).portal.items[b].noFile).toBe(true); // the others keep their mark
    c.d.scanner = scanner; await reopen([a]); expect((await c.view(s)).files).toBe(true);
    expect((await c.answer(s, "Y", "Here it is", [a])).readiness).toMatchObject({ clar: 1, ready: false }); expect(error(await c.submit(s))).toMatch(/^1 "Yes" answer on required items still needs evidence attached/); // only the reopened one counts
    expect((await c.file(s, a)).status).toBe(200); expect((await c.submit(s)).status).toBe(200);
    const i = (await c.seen()).portal.items; expect(i[a]).toMatchObject({ file: { name: "report.pdf" } }); expect(i[a].noFile).toBeUndefined(); expect(i[b].noFile).toBe(true);
  });
  it("with a scanner a comment does not replace the file", async () => {
    const c = await VendorCompany.start(); c.d.scanner = scanner; const s = await c.signIn();
    const v = await c.answer(s, "Y", "Described here"); expect(v.files).toBe(true); expect(v.readiness.ready).toBe(false); const r = await c.submit(s); expect(r.status).toBe(400); expect(error(r)).toMatch(/evidence attached\.$/);
  });
  it("without file storage nothing can be attached either", async () => {
    const c = await VendorCompany.start(); c.d.scanner = scanner; Object.defineProperty(c.d.files, "configured", { value: false }); const s = await c.signIn();
    expect((await c.answer(s, "Y", "Described here"))).toMatchObject({ files: false, readiness: { ready: true } });
  });
  it("when the company's choice cannot be read, nothing is sent on the strength of it", async () => {
    const c = await VendorCompany.start(); const s = await c.signIn(); await c.answer(s, "Y", "Described here"); const read = c.dir.governanceOf.bind(c.dir);
    c.dir.governanceOf = async () => { throw new Error("not reachable"); };
    expect((await c.submit(s)).status).toBe(500); expect((await c.seen().catch(() => null))?.status ?? "Sent").toBe("Sent");
    c.dir.governanceOf = read; expect((await c.seen()).status).toBe("Sent"); expect((await c.submit(s)).status).toBe(200);
  });
  it("the shared rule", () => {
    expect(hasEvidence({ comment: " " }, false)).toBe(false); expect(hasEvidence({ comment: "x" }, false)).toBe(true); expect(hasEvidence({ comment: "x" }, true)).toBe(false); expect(hasEvidence({ file: {} }, true)).toBe(true);
    expect([evidenceGap(false), evidenceGap(true)]).toEqual(["Evidence not attached", "New evidence not attached"]);
  });
});

describe("asking for a new code", () => {
  const ask = (c: VendorCompany, email: string) => c.portal("POST", "verify-email", { token: c.token(), email });
  it("the answers and the hourly limit are the same for the invited address and for another one", async () => {
    const c = await VendorCompany.start(); const other = "contcat@vendor.example"; const got: unknown[][] = [];
    for (const email of [LEAD, other]) { const out: unknown[] = []; for (let i = 0; i < 6; i++) { const r = await ask(c, email); out.push([r.status, Object.keys(r.body as object)]); } got.push(out); }
    expect(got[0]).toEqual(got[1]); expect(got[0].map((x) => (x as unknown[])[0])).toEqual([200, 200, 200, 200, 200, 429]);
    expect(c.codes().map((m) => m.to)).toEqual(Array(5).fill(LEAD));
  });
  it("codes asked for the same address on another page count for every address alike", async () => {
    const c = await VendorCompany.start(); const other = "contcat@vendor.example"; const casey = await c.member("Casey", "admin", "Morgan");
    await c.ok("POST", "ws/trust/public-page", { enabled: true }, c.jordan); const a = (await c.d.ws!.tx({ id: "", name: "System", role: "system", tenantId: c.id, ip: "test" }, c.clock, (t) => t.pendingApprovals(["trust.public-page"], false, 5)))[0];
    await c.ok("POST", `ws/four-eyes/${a.id}/approve`, { reason: "Checked what the page shows" }, casey); const got: number[][] = [];
    for (const email of [LEAD, other]) { const out: number[] = []; for (let i = 0; i < 4; i++) out.push((await c.call("POST", "trust-public/northwind/code", { email })).status); for (let i = 0; i < 2; i++) out.push((await ask(c, email)).status); got.push(out); }
    expect(got).toEqual([[200, 200, 200, 200, 200, 429], [200, 200, 200, 200, 200, 429]]);
  });
  it("asking again for one address is one address; three different ones end the link", async () => {
    const c = await VendorCompany.start(); for (let i = 0; i < 4; i++) expect((await ask(c, "contcat@vendor.example")).status).toBe(200);
    expect(c.logged("vendor.portal.email_mismatch")).toHaveLength(1); expect((await ask(c, LEAD)).status).toBe(200); // the right address still works
    expect((await ask(c, "second@vendor.example")).status).toBe(200); expect((await ask(c, "third@vendor.example")).status).toBe(404); expect((await ask(c, LEAD)).status).toBe(404);
  });
  it("a code that does not open the page gets one answer, whichever address was typed and whatever the reason", async () => {
    const c = await VendorCompany.start(); await ask(c, LEAD); await ask(c, "contcat@vendor.example"); const good = c.code(); const wrong = good === "000000" ? "111111" : "000000";
    const check = async (email: string, code: string) => { const r = await c.portal("POST", "verify-code", { token: c.token(), email, code }); return [r.status, error(r)]; };
    const other = await check("contcat@vendor.example", wrong); expect(other[0]).toBe(400);
    for (let i = 0; i < 6; i++) expect(await check(LEAD, wrong)).toEqual(other); // wrong, the fifth try, and no code left
    expect(await check(LEAD, good)).toEqual(other); expect(c.logged("vendor.portal.code_failed")).toHaveLength(5);
    await ask(c, LEAD); c.clock += 11 * 60_000; expect(await check(LEAD, c.code())).toEqual(other); // too late
  });
  it("an address asked for while the network's limit is reached still counts as one address", async () => {
    const c = await VendorCompany.start(); for (let i = 0; i < 6; i++) for (let k = 0; k < 5; k++) await c.portal("POST", "verify-email", { token: c.token(), email: LEAD });
    for (let i = 0; i < 3; i++) expect((await ask(c, "contcat@vendor.example")).status).toBe(429);
    expect(c.logged("vendor.portal.email_mismatch")).toHaveLength(1); expect(c.logged("vendor.portal.link_ended")).toHaveLength(0);
  });
  it("a new code replaces the one before", async () => {
    const c = await VendorCompany.start(); await ask(c, LEAD); const old = c.code(); await ask(c, LEAD); const now = c.code(); const check = (code: string) => c.portal("POST", "verify-code", { token: c.token(), email: LEAD, code });
    if (old !== now) expect((await check(old)).status).toBe(400); expect((await check(now)).status).toBe(200);
  });
  it("an authenticator set-up that expired says so with a code the page can act on", async () => {
    const c = await VendorCompany.start(); await ask(c, LEAD); const r = await c.portal("POST", "verify-code", { token: c.token(), email: LEAD, code: c.code() }); const s = r.cookies![0].match(/=([^;]*)/)![1];
    await c.portal("POST", "mfa/enroll", {}, s); c.clock += 11 * 60_000; const x = await c.portal("POST", "mfa/confirm", { code: "123456" }, s);
    expect(x.status).toBe(400); expect(body<{ code: string }>(x).code).toBe("setup_expired"); expect((await c.portal("POST", "mfa/enroll", {}, s)).status).toBe(200);
  });
});
