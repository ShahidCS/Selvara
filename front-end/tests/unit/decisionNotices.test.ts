import { beforeEach, describe, expect, it } from "vitest";
import { PW, body, error, world, type Who, type World } from "./identityHarness";
import { REPORT_CATALOGUE } from "@/lib/rulesWs";
import { NO_COMPLIANCE_LEAD } from "@/lib/duties";
import { NO_CLOSURE_VERIFIER, NO_PUBLISH_APPROVER, NO_SEND_REVIEWER } from "@/lib/requestPath";

/* Whoever asked is told the decision: the outcome, the reason of a rejection and the page (SOD_MATRIX section 1; docs/guides/workflows); and a
   request that nobody could decide is refused when it is made. Through `handle`, as /api runs it. Synthetic people and companies only. */
let x: World; let jordan: Who; let casey: Who; let owen: Who; let taylor: Who; let ana: Who; let priya: Who;
beforeEach(async () => {
  x = world(); const m = (e: string, n: string, r: string) => x.member(`${e}@northwind.example`, n, [x.NORTH, r]);
  jordan = await m("jordan", "Jordan Avery", "admin"); casey = await m("casey", "Casey Morgan", "admin"); owen = await m("owen", "Owen Hart", "owner"); taylor = await m("taylor", "Taylor Reed", "owner"); ana = await m("ana", "Ana Silva", "analyst"); priya = await m("priya", "Priya Nair", "employee");
  await x.call("POST", "ws/controls/adopt", { ids: ["GOV-1", "GOV-2"], ownerId: owen.id }, jordan.cookie);
});
const ok = (r: { status: number; body?: unknown }) => { expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r; };
const day = (n: number) => new Date(x.w.clock + n * 86400_000).toISOString().slice(0, 10);
const post = (who: Who, path: string, b: Record<string, unknown> = {}) => x.call("POST", `ws/${path}`, b, who.cookie);
const reauth = (w: Who) => x.call("POST", "me/reauth", { password: PW }, w.cookie);
const said = (w: Who, re: RegExp) => x.told(w.id, re).map((n) => [n.text, n.link]);
const WHY = "It does not show the period under review";
const regulated = () => x.dir.govPlatform.set(x.NORTH, { tier: "regulated", locks: {} });
const evidence = async (who = ana) => body<{ id: string }>(ok(await post(who, "evidence", { name: "Q3 minutes", type: "Record", controls: ["GOV-1"] }))).id;

describe("the outcome reaches whoever asked", () => {
  it("rejected evidence: its collector, with the reviewer's note; accepted evidence sends nothing", async () => {
    const id = await evidence(); ok(await post(casey, `evidence/${id}/review`, { decision: "Rejected", note: WHY, seen: 1 }));
    expect(said(ana, /rejected evidence/)).toEqual([[`Casey Morgan rejected evidence ${id} Q3 minutes: ${WHY}. Add a new version, then ask for a review again.`, `/ws/evidence/${id}`]]); expect(said(casey, /rejected evidence/)).toEqual([]);
  });
  it("an evidence deletion, decided either way", async () => {
    x.w.clock += 1000; const id = await evidence(jordan);
    const ask = async () => ok(await post(jordan, `evidence/${id}/delete-requests`, { reason: "Uploaded to the wrong record by mistake", category: "error" }));
    await ask(); ok(await post(casey, `evidence/${id}/delete-requests/reject`, { reason: "It supports an open audit", seen: 2 }));
    expect(said(jordan, /"Delete evidence/)).toEqual([[`Casey Morgan rejected "Delete evidence ${id} Q3 minutes": It supports an open audit`, `/ws/evidence/${id}`]]);
  });
  it("a control exception, decided either way, and the control page is sent who rejected it and why", async () => {
    const ask = async () => body<string>(ok(await post(casey, "controls/GOV-1/exceptions", { reason: "Vendor patch not yet released", compensating: "A firewall rule blocks the path for now", expires: day(30) })));
    const list = async () => body<{ controls: { id: string; exceptions: Record<string, unknown>[] }[] }>(ok(await x.call("GET", "ws/data/controls", {}, ana.cookie))).controls.find((c) => c.id === "GOV-1")!.exceptions;
    await ask(); ok(await post(taylor, `controls/GOV-1/exceptions/${(await list())[0].id}`, { decision: "reject", reason: WHY }));
    expect(said(casey, /"Exception for/)).toEqual([[expect.stringMatching(/^Taylor Reed rejected "Exception for GOV-1 .*": It does not show/), "/ws/controls/GOV-1"]]);
    expect((await list())[0]).toMatchObject({ decidedBy: "Taylor Reed", decidedReason: WHY });
    const mo = await x.member("morgan@auditfirm.example", "Morgan Blake", [x.NORTH, "auditor"]); const { id: aud } = body<{ id: string }>(ok(await post(jordan, "audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" })));
    ok(await post(jordan, `audits/${aud}/shared`, { kind: "controls", id: "GOV-1", on: true })); ok(await post(jordan, `audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) }));
    const sent = body<{ controls: { exceptions: { status: string }[] }[]; approvals: { kind: string }[] }>(ok(await x.call("GET", "ws/data/controls", {}, mo.cookie)));
    expect(sent.controls).toHaveLength(1); expect(sent.controls[0].exceptions).toHaveLength(1); expect(JSON.stringify(sent)).not.toContain(WHY); expect(JSON.stringify(sent.controls)).not.toContain("Taylor Reed"); // an external auditor
    await ask(); ok(await post(taylor, `controls/GOV-1/exceptions/${(await list())[1].id}`, { decision: "approve", reason: "Compensating control checked" })); expect(said(casey, /approved "Exception for/)).toHaveLength(1);
  });
  it.each([["approve", "approved"], ["reject", "rejected"]])("an external auditor reads the outcome of a control exception (%s), never who decided it or why, on the page and in its Activity", async (how, word) => {
    const mo = await x.member("morgan@auditfirm.example", "Morgan Blake", [x.NORTH, "auditor"]); const { id: aud } = body<{ id: string }>(ok(await post(jordan, "audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" })));
    ok(await post(jordan, `audits/${aud}/shared`, { kind: "controls", id: "GOV-1", on: true })); ok(await post(jordan, `audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) }));
    ok(await post(casey, "controls/GOV-1/exceptions", { reason: "Vendor patch not yet released", compensating: "A firewall rule blocks the path for now", expires: day(30) }));
    const list = async (w: Who) => body<{ controls: { id: string; exceptions: Record<string, unknown>[] }[]; approvals: { kind: string; status: string; approvals: unknown[]; decidedReason?: string }[] }>(ok(await x.call("GET", "ws/data/controls", {}, w.cookie)));
    ok(await post(taylor, `controls/GOV-1/exceptions/${(await list(ana)).controls.find((c) => c.id === "GOV-1")!.exceptions[0].id}`, { decision: how, reason: WHY }));
    const sent = await list(mo); expect(sent.controls[0]).toMatchObject({ _stamps: { updatedBy: "The company" } });
    expect(sent.approvals).toEqual([expect.objectContaining({ kind: "control.exception", status: how === "approve" ? "Approved" : "Rejected", approvals: [] })]); expect(JSON.stringify(sent)).not.toMatch(/Taylor Reed|period under review/);
    type E = { action: string; actor: string; detail: string; changes: unknown[] }; const activity = async (w: Who) => body<{ entries: E[] }>(ok(await x.call("GET", "ws/activity/control/GOV-1", {}, w.cookie))).entries;
    const seen = await activity(mo); expect(JSON.stringify(seen)).not.toMatch(/Taylor Reed|period under review/);
    expect(seen.find((e) => e.action === `control.exception.${word}`)).toMatchObject({ actor: "The company", detail: expect.stringMatching(new RegExp(`^GOV-1 \\S+ \\(requester Casey Morgan\\), expires ${day(30)}$`)), changes: [] });
    expect(seen.find((e) => e.action === `approval.control.exception.${word}`)).toMatchObject({ actor: "The company", detail: expect.stringMatching(/^Exception for GOV-1 .*; reason withheld$/) });
    const own = await activity(jordan); expect(own.find((e) => e.action === `control.exception.${word}`)).toMatchObject({ actor: "Taylor Reed" }); expect(JSON.stringify(own)).toContain(WHY); // the company's people read it all
  });
  it("nor who approved restoring an archived control", async () => {
    const mo = await x.member("morgan@auditfirm.example", "Morgan Blake", [x.NORTH, "auditor"]); const { id: aud } = body<{ id: string }>(ok(await post(jordan, "audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" })));
    ok(await post(jordan, `audits/${aud}/shared`, { kind: "controls", id: "GOV-1", on: true })); ok(await post(jordan, `audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) }));
    ok(await post(jordan, "controls/GOV-1/archive", { reason: "Replaced by a newer control" })); ok(await post(casey, "controls/GOV-1/restore", { reason: "The newer control was dropped" }));
    const list = async (w: Who) => body<{ approvals: { id: string; kind: string }[] }>(ok(await x.call("GET", "ws/data/controls", {}, w.cookie)));
    ok(await post(taylor, `four-eyes/${(await list(ana)).approvals.find((a) => a.kind === "control.restore")!.id}/approve`, { reason: WHY }));
    expect(JSON.stringify(await list(mo))).not.toMatch(/Taylor Reed|period under review/); const seen = body<{ entries: { action: string; actor: string; detail: string }[] }>(ok(await x.call("GET", "ws/activity/control/GOV-1", {}, mo.cookie))).entries;
    expect(JSON.stringify(seen)).not.toMatch(/Taylor Reed|period under review/); expect(seen.find((e) => e.action === "control.restored")).toMatchObject({ actor: "The company", detail: expect.stringMatching(/^GOV-1 approved; requested by Casey Morgan; archived /) });
  });
  it("a policy approved, then published: whoever submitted it and its owner, each once", async () => {
    const p = body<{ id: string }>(ok(await post(owen, "policies", { name: "Synthetic access policy", body: "Access is given to people who need it, and it is reviewed every quarter by its owner.", cycle: 12, ownerId: owen.id, owner: "Owen Hart" }))).id;
    ok(await post(owen, `policies/${p}/submit`, { approverId: casey.id }));
    const read = async () => body<{ hash: string }>(ok(await post(casey, `policies/${p}/review`))).hash;
    ok(await post(casey, `policies/${p}/approve`, { reason: "Read against the standard", hash: await read() })); ok(await post(casey, `policies/${p}/publish`, { hash: await read() }));
    expect(said(owen, /approved policy|published policy/)).toEqual([[`Casey Morgan approved policy ${p} Synthetic access policy v1.0. It is not in force until it is published.`, `/ws/policies/${p}`], [`Casey Morgan published policy ${p} Synthetic access policy v1.0.`, `/ws/policies/${p}`]]);
  });
  it.each(["approve", "reject"])("privileged access at the second stage (%s): the person and the first approver", async (how) => {
    const id = body<{ id: string }>(ok(await post(priya, "access/requests", { system: "Billing system", level: "Admin", reason: "Month-end close" }))).id;
    await reauth(owen); ok(await post(owen, `access/requests/${id}/decision`, { decision: "Approved", reason: "Needed for the close" }));
    const a = (await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.pendingApprovals(["access-request"], false, 5)))[0]; await reauth(casey);
    ok(await post(casey, `approvals/${a.id}/${how}`, { reason: "Their role does not need it" }));
    const word = how === "approve" ? "was approved" : "was denied: Their role does not need it"; expect(said(priya, /Your access request/)).toEqual([[expect.stringContaining(word), "/ws/access/requests"]]);
    expect(said(owen, /"Second approval:/)).toEqual([[expect.stringContaining(how === "approve" ? "Casey Morgan approved" : "Casey Morgan rejected"), "/ws/access/requests"]]);
  });
  it("a report distribution that was rejected, with the reason", async () => {
    await reauth(jordan); ok(await post(jordan, "reports/schedules", { name: REPORT_CATALOGUE[0].name, freq: "Monthly", recip: "board@partner.example", reason: "Board reporting" }));
    const a = (await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.pendingApprovals(["report.distribution"], false, 5)))[0]; ok(await post(casey, `report-approvals/${a.id}/reject`, { reason: WHY }));
    expect(said(jordan, /rejected "Schedule external/)).toEqual([[expect.stringContaining(WHY), "/ws/reports"]]);
  });
  it("a vendor waiver that was rejected says why and opens the vendor; blocking a vendor tells whoever waited for its approval", async () => {
    const v = body<{ id: string }>(ok(await post(jordan, "vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "Critical", data: false }))).id;
    ok(await post(owen, `vendors/${v}/waivers`, { type: "SOC 2", reason: "Report due next month", expires: day(60) }));
    const pend = (k: string) => x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.pendingApprovals([k], false, 5)); ok(await post(casey, `four-eyes/${(await pend("vendor.waiver"))[0].id}/reject`, { reason: WHY }));
    expect(said(owen, /Casey Morgan rejected/)).toEqual([[expect.stringContaining(WHY), `/ws/vendors/${v}`]]);
    ok(await post(owen, `vendors/${v}/gate`, { decision: "Approved" })); expect(await pend("vendor.gate")).toHaveLength(1);
    ok(await post(casey, `vendors/${v}/gate`, { decision: "Blocked", reason: "It lost its certification" })); expect(await pend("vendor.gate")).toHaveLength(0);
    expect(said(owen, /blocked/)).toEqual([[`Casey Morgan blocked vendor Example Vendor Ltd, so your request to approve it was withdrawn: It lost its certification`, `/ws/vendors/${v}`]]);
  });
  it("a Team & Rules request: whoever asked, not the person who decided or withdrew it", async () => {
    const id = await x.dir.requestApproval(x.NORTH, jordan.id, { kind: "team-role", title: "Change Priya Nair from employee to owner", subject: "Priya Nair", payload: { userId: priya.id, name: "Priya Nair", from: "employee", to: "owner" }, needs: 1, approverRoles: ["admin"], forbid: [priya.id], ttlMs: 72 * 3600_000 }, x.w.clock, { at: x.w.clock, actor: "Jordan Avery", action: "approval.team-role.requested", target: "x", cat: "Access", space: "ws", ip: "127.0.0.1", tenantId: x.NORTH }); ok(await x.call("POST", `team/approvals/${id}/reject`, { reason: "They have not had the training" }, casey.cookie));
    expect(said(jordan, /They have not had the training/)).toEqual([["Casey Morgan rejected your request: Change Priya Nair from employee to owner. Reason: They have not had the training", "/ws/team/requests"]]); expect(said(casey, /training/)).toEqual([]);
  });
});

describe("a request that nobody could decide is refused when it is made", () => {
  it("on the Regulated plan it names the missing duty", async () => {
    const id = await evidence(jordan); regulated(); await reauth(jordan);
    const del = await post(jordan, `evidence/${id}/delete-requests`, { reason: "Uploaded to the wrong record by mistake", category: "error" }); expect(del.status).toBe(400); expect(error(del)).toBe(NO_COMPLIANCE_LEAD);
    x.dir.memberships.find((m) => m.userId === priya.id)!.duties = ["compliance_lead"]; ok(await post(jordan, `evidence/${id}/delete-requests`, { reason: "Uploaded to the wrong record by mistake", category: "error" }));
    x.dir.memberships.find((m) => m.userId === priya.id)!.duties = []; const dist = await post(jordan, "reports/schedules", { name: REPORT_CATALOGUE[0].name, freq: "Monthly", recip: "board@partner.example", reason: "Board reporting" }); expect(dist.status).toBe(400); expect(error(dist)).toBe(NO_COMPLIANCE_LEAD);
  });
  it("in a company whose only other admin is suspended it says who is missing", async () => {
    const id = await evidence(jordan); for (const w of [casey]) ok(await post(jordan, `members/${w.id}/suspend`, { reason: "Unusual sign-ins are being checked" })); await reauth(jordan);
    for (const r of [await post(jordan, `evidence/${id}/delete-requests`, { reason: "Uploaded to the wrong record by mistake", category: "error" }), await post(jordan, "reports/schedules", { name: REPORT_CATALOGUE[0].name, freq: "Monthly", recip: "board@partner.example", reason: "Board reporting" }),
      await post(jordan, "reports/domains", { domain: "northwind-group.example" })]) { expect(r.status).toBe(400); expect(error(r)).toMatch(/No other company admin can approve this/); }
  });
  it("the closure of an issue, a questionnaire to send and what the Trust Center shows without an access request", async () => {
    const alone = async (on: boolean) => { for (const w of [casey, owen, taylor, ana]) x.dir.memberships.find((m) => m.userId === w.id)!.status = on ? "Active" : "Suspended"; };
    const issue = body<{ id: string }>(ok(await post(jordan, "issues", { title: "Backups are not tested", sev: "High", owner: "Priya Nair", ownerId: priya.id, due: day(20) }))).id;
    const q = body<{ qid: string }>(ok(await post(jordan, "questionnaires", { name: "Example customer, CAIQ", total: 1, questions: ["Do you test your backups?"] }))).qid;
    ok(await post(jordan, `questionnaires/${q}/advance`)); ok(await post(jordan, `questionnaires/${q}/answers/1`, { a: "Every quarter." }));
    await x.d.ws!.tx({ id: jordan.id, name: "Jordan Avery", role: "admin", tenantId: x.NORTH, ip: "test" }, x.w.clock, (t) => t.insert("trust-resource", "TRS-T1", { id: "TRS-T1", name: "Security overview", access: "On request, NDA", status: "Active", editedBy: "Jordan Avery", editedById: jordan.id, at: day(0), file: { name: "overview.pdf" } }));
    const asks: [Who, string, Record<string, unknown>, string][] = [[jordan, `issues/${issue}/closure`, { note: "The restore test ran and passed" }, NO_CLOSURE_VERIFIER],
      [jordan, `questionnaires/${q}/send-for-review`, {}, NO_SEND_REVIEWER], [jordan, "trust/public-page", { enabled: true }, NO_PUBLISH_APPROVER], [jordan, "trust/sections", { section: "controls", on: true }, NO_PUBLISH_APPROVER],
      [jordan, "trust/resources/TRS-T1/visibility", {}, NO_PUBLISH_APPROVER]];
    await alone(false); for (const [w, path, b, why] of asks) { const r = await post(w, path, b); expect(error(r), `${path} ${r.status}`).toBe(why); }
    x.dir.memberships.find((m) => m.userId === jordan.id)!.status = "Suspended"; const own = () => post(priya, `work/owned/issues/${issue}/closure`, { note: "The restore test ran and passed" });
    expect(error(await own())).toBe(NO_CLOSURE_VERIFIER); await alone(true); ok(await own());
  });
});
