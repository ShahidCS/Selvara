import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { PolicyReading } from "@/lib/policyReading";
import { hasPolicyText, NO_TEXT_APPROVE, NO_TEXT_APPROVER, NO_TEXT_EMERGENCY, NO_TEXT_EXCEPTION, NO_TEXT_PUBLISH, NO_TEXT_SUBMIT } from "@/lib/policyText";
import type { Policy } from "@/server/ws/policies";
import { totpAt } from "@/lib/totp";

/* SOD_MATRIX section 5, through `handle` as /api runs it: a policy needs written text before it is submitted, approved or published; one emergency
   change of a policy waits for its retrospective approval at a time; and after one was rejected or ran out, the next change of that policy goes
   through the normal approval. Synthetic people and company only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const NAME = "Access policy";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); ACME = dir.addCompany("northwind", "Northwind Payments");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function login(email: string): Promise<string> {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000));
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(auth.secretOf(email)!, clock) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
interface Who { id: string; email: string; cookie: string }
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, email, cookie: await login(email) };
}
async function team() {
  return { jordan: await member("jordan@northwind.example", "admin", "Jordan Avery"), casey: await member("casey@northwind.example", "admin", "Casey Morgan"),
    owen: await member("owen@northwind.example", "owner", "Owen Hart"), priya: await member("priya@northwind.example", "employee", "Priya Nair") };
}
type Team = Awaited<ReturnType<typeof team>>;
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error?: string }).error;
const ok = (r: Res) => { expect(r.status, JSON.stringify(r.body)).toBe(200); return r; };
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
const REASON = "Active incident on the estate, act now";
const read = async (w: Who, id: string) => body<PolicyReading>(ok(await call("POST", `ws/policies/${id}/review`, {}, w.cookie)));
const open = async (w: Who, id: string, ex: string) => body<PolicyReading>(ok(await call("POST", `ws/policies/${id}/exceptions/${ex}/review`, {}, w.cookie)));
const decide = async (w: Who, id: string, ex: string, decision: string) => call("POST", `ws/policies/${id}/exceptions/${ex}`, { decision, reason: "Checked against the incident record", hash: (await open(w, id, ex)).hash }, w.cookie);
/** v1.0 written by Jordan, approved and published by Owen. */
async function published(t: Team) {
  const id = body<{ id: string }>(await call("POST", "ws/policies", { name: NAME, body: "Approved text.", cycle: 12 }, t.jordan.cookie)).id;
  await normal(t, id); return id;
}
async function normal(t: Team, id: string) {
  ok(await call("POST", `ws/policies/${id}/submit`, { approverId: t.owen.id }, t.jordan.cookie));
  const { hash } = await read(t.owen, id);
  ok(await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed with the security team", hash }, t.owen.cookie));
  ok(await call("POST", `ws/policies/${id}/publish`, { hash }, t.owen.cookie));
}
/** Jordan writes a new text and publishes it as an emergency change. */
async function emergency(t: Team, id: string, text: string) {
  const ver = body<{ ver: string }>(ok(await call("PATCH", `ws/policies/${id}`, { name: NAME, body: text, note: "Urgent wording" }, t.jordan.cookie))).ver;
  const r = body<{ exId: string; dueBy: string }>(ok(await call("POST", `ws/policies/${id}/emergency`, { reason: REASON }, t.jordan.cookie))); return { ver, ...r };
}
const pol = async (w: Who, id: string) => body<{ policies: Policy[] }>(ok(await call("GET", "ws/data/policies", {}, w.cookie))).policies.find((p) => p.id === id)!;
const states = (p: Policy) => p.versions.map((v) => `${v.ver}:${v.status}${v.withdrawn ? `:${v.withdrawn}` : ""}`);
/** The stored record, to set up a state. */
const stored = (id: string) => ws.rows.get(`${ACME}\u0000policy\u0000${id}`)!.data as unknown as Policy;
async function lapse(t: Team, dueBy: string) {
  clock = Date.parse(dueBy + "T00:00:00Z") + 86_400_000 + 60_000;
  for (const w of Object.values(t)) w.cookie = await login(w.email); // sessions do not last a week
}

/** A record that holds several waiting emergency changes, as older records do: the rule that one waits at a time is set aside while they are made. */
async function several(t: Team, id: string, ...texts: string[]) {
  for (const text of texts) { for (const x of stored(id).exceptions) x.status = "Approved"; await emergency(t, id, text); }
  for (const x of stored(id).exceptions) x.status = "Pending";
}
const write = (w: Who, id: string, text: string) => call("PATCH", `ws/policies/${id}`, { name: NAME, body: text, note: "Urgent wording" }, w.cookie);
const again = (w: Who, id: string) => call("POST", `ws/policies/${id}/emergency`, { reason: REASON }, w.cookie);

describe("another emergency change after one was rejected or not approved in time", () => {
  it("is refused for every company admin until a version is approved and published the normal way", async () => {
    const t = await team(); const id = await published(t);
    await emergency(t, id, "First emergency text."); ok(await decide(t.casey, id, "PX-1", "reject"));
    ok(await write(t.jordan, id, "First emergency text."));
    for (const w of [t.jordan, t.casey]) { const r = await again(w, id); expect(r.status).toBe(403); expect(err(r)).toBe("Emergency change PX-1 (v1.1) of this policy was rejected. This version needs the normal approval. Another emergency change is possible once a version has been approved and published that way."); }
    expect(logged("policy.emergency.published")).toHaveLength(1); expect(states(await pol(t.casey, id))).toEqual(["1.0:Published", "1.1:Superseded:rejected", "1.2:Draft"]);
    ok(await call("POST", `ws/policies/${id}/submit`, { approverId: t.owen.id }, t.jordan.cookie)); expect((await again(t.casey, id)).status).toBe(403); // submitting it is not an approval
    const { hash } = await read(t.owen, id); ok(await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed with the security team", hash }, t.owen.cookie));
    ok(await call("POST", `ws/policies/${id}/publish`, { hash }, t.owen.cookie));
    expect(await emergency(t, id, "Later emergency text.")).toMatchObject({ exId: "PX-2", ver: "1.3" });
  });
  it("is refused after one that ran out too", async () => {
    const t = await team(); const id = await published(t); const e = await emergency(t, id, "First emergency text."); await lapse(t, e.dueBy);
    ok(await write(t.jordan, id, "First emergency text.")); expect(err(await again(t.jordan, id))).toMatch(/^Emergency change PX-1 \(v1\.1\) of this policy was not approved in time\./);
  });
  it("putting the last approved version back, or approving another emergency change afterwards, is not a normal approval", async () => {
    const t = await team(); const id = await published(t); await several(t, id, "First emergency text.", "Second emergency text.");
    ok(await decide(t.casey, id, "PX-1", "reject")); ok(await decide(t.casey, id, "PX-2", "approve"));
    ok(await write(t.jordan, id, "Third text.")); expect((await again(t.jordan, id)).status).toBe(403);
    const b = await published(t); await emergency(t, b, "First emergency text."); Object.assign(stored(b).exceptions[0], { status: "Rejected", decidedBy: "Casey Morgan" }); // in force without an approval
    ok(await call("POST", `ws/policies/${b}/restore`, { reason: "The approved text applies" }, t.jordan.cookie)); ok(await write(t.jordan, b, "Third text."));
    expect((await again(t.jordan, b)).status).toBe(403);
  });
  it("a first version that returned to draft goes through the normal approval, and that lifts it", async () => {
    const t = await team(); const id = body<{ id: string }>(await call("POST", "ws/policies", { name: NAME, body: "Text A.", cycle: 12 }, t.jordan.cookie)).id;
    ok(await again(t.jordan, id)); ok(await decide(t.casey, id, "PX-1", "reject")); expect(states(await pol(t.jordan, id))).toEqual(["1.1:Draft"]); expect((await again(t.jordan, id)).status).toBe(403);
    await normal(t, id); expect(await emergency(t, id, "Text B.")).toMatchObject({ exId: "PX-2" });
  });
  it("a normal approval while the emergency change waited for its decision counts, whatever that decision is", async () => {
    const t = await team(); const id = await published(t); await emergency(t, id, "First emergency text.");
    ok(await write(t.jordan, id, "Reviewed text.")); await normal(t, id); ok(await decide(t.casey, id, "PX-1", "reject"));
    expect(await emergency(t, id, "Later emergency text.")).toMatchObject({ exId: "PX-2" });
  });
  it("a record written before the normal approval was noted on it is read by its dates", async () => {
    const t = await team(); const id = await published(t); await emergency(t, id, "First emergency text."); ok(await decide(t.casey, id, "PX-1", "reject"));
    clock += 60_000; ok(await write(t.jordan, id, "Reviewed text.")); await normal(t, id); delete stored(id).exceptions[0].normallyApproved;
    expect(await emergency(t, id, "Later emergency text.")).toMatchObject({ exId: "PX-2" });
  });
});

describe("another emergency change while one waits for its retrospective approval", () => {
  const waits = (e: { exId: string; ver: string; dueBy: string }) => `Emergency change ${e.exId} (v${e.ver}) of this policy still waits for its retrospective approval, due by ${e.dueBy}. Only one waits at a time. An admin or owner who did not write, edit or publish it decides (on the Regulated plan, an owner or a Compliance Lead). If its text is wrong, ask them to reject it, or have a corrected version approved and published the normal way.`;
  it("is refused for every company admin, and changes nothing; approved, the next one is possible", async () => {
    const t = await team(); const id = await published(t); const e = await emergency(t, id, "First emergency text.");
    for (const w of [t.jordan, t.casey]) { const r = await again(w, id); expect(r.status).toBe(403); expect(err(r)).toBe(waits(e)); } // with or without a draft to publish
    ok(await write(t.jordan, id, "Second emergency text."));
    for (const w of [t.jordan, t.casey]) { const r = await again(w, id); expect(r.status).toBe(403); expect(err(r)).toBe(waits(e)); }
    expect(logged("policy.emergency.published")).toHaveLength(1); expect(states(await pol(t.casey, id))).toEqual(["1.0:Superseded", "1.1:Published", "1.2:Draft"]);
    expect((await call("POST", `ws/policies/${id}/emergency`, { reason: REASON }, t.owen.cookie)).status).toBe(403);
    ok(await decide(t.casey, id, "PX-1", "approve")); ok(await again(t.jordan, id)); expect(states(await pol(t.casey, id))).toEqual(["1.0:Superseded", "1.1:Superseded", "1.2:Published"]);
  });
  it("its publisher has two ways out of a wrong text, each with a second person: a rejection, or a corrected version approved the normal way", async () => {
    const t = await team(); const a = await published(t); await emergency(t, a, "Wrong text."); ok(await write(t.jordan, a, "Corrected text."));
    for (const how of ["approve", "reject"]) expect((await decide(t.jordan, a, "PX-1", how)).status, how).toBe(403); // never the publisher
    ok(await decide(t.casey, a, "PX-1", "reject")); expect(states(await pol(t.jordan, a))).toEqual(["1.0:Published", "1.1:Superseded:rejected", "1.2:Draft"]);
    const b = await published(t); await emergency(t, b, "Wrong text."); ok(await write(t.jordan, b, "Corrected text."));
    expect((await call("POST", `ws/policies/${b}/submit`, { approverId: t.jordan.id }, t.jordan.cookie)).status).toBe(403); // never their own approver
    await normal(t, b); expect(states(await pol(t.jordan, b))).toEqual(["1.0:Superseded", "1.1:Superseded", "1.2:Published"]);
    // replaced, it still waits for its decision, and the next emergency change waits with it
    ok(await write(t.jordan, b, "Later text.")); expect(err(await again(t.jordan, b))).toMatch(/^Emergency change PX-1 \(v1\.1\) of this policy still waits/);
    ok(await decide(t.casey, b, "PX-1", "reject")); ok(await again(t.jordan, b));
  });
  it("a record with several waiting: each is decided on its own text, and the next is refused until none waits", async () => {
    const t = await team(); const id = await published(t); await several(t, id, "First emergency text.", "Second emergency text."); ok(await write(t.jordan, id, "Third text."));
    expect(err(await again(t.jordan, id))).toMatch(/^Emergency change PX-2 \(v1\.2\) of this policy still waits/);
    ok(await decide(t.casey, id, "PX-2", "approve")); expect(err(await again(t.jordan, id))).toMatch(/^Emergency change PX-1 \(v1\.1\) of this policy still waits/);
    ok(await decide(t.casey, id, "PX-1", "approve")); ok(await again(t.jordan, id));
  });
  it("one that waits is named before an earlier one that was rejected", async () => {
    const t = await team(); const id = await published(t); await several(t, id, "First emergency text.", "Second emergency text."); ok(await decide(t.casey, id, "PX-1", "reject"));
    ok(await write(t.jordan, id, "Third text.")); expect(err(await again(t.jordan, id))).toMatch(/^Emergency change PX-2 .* still waits/);
    ok(await decide(t.casey, id, "PX-2", "approve")); expect(err(await again(t.jordan, id))).toMatch(/^Emergency change PX-1 .* was rejected\. This version needs the normal approval\./);
  });
  it("waits to the end of its due day; a minute later it ran out, and the normal approval comes first", async () => {
    const t = await team(); const id = await published(t); const e = await emergency(t, id, "First emergency text."); ok(await write(t.jordan, id, "Second emergency text."));
    const end = Date.parse(e.dueBy + "T00:00:00Z") + 86_400_000; clock = end - 180_000; t.jordan.cookie = await login(t.jordan.email);
    expect(clock).toBeLessThan(end); expect(err(await again(t.jordan, id))).toBe(waits(e));
    clock = end; expect(err(await again(t.jordan, id))).toMatch(/^Emergency change PX-1 \(v1\.1\) of this policy was not approved in time\./);
  });
  it("on the Regulated plan the people the answer names decide it: an owner or a Compliance Lead, not a company admin without that duty", async () => {
    const t = await team(); const id = await published(t); dir.govPlatform.set(ACME, { tier: "regulated", locks: {} }); dir.memberships.find((m) => m.userId === t.priya.id)!.duties = ["compliance_lead"];
    for (const [who, ex] of [[t.owen, "PX-1"], [t.priya, "PX-2"]] as const) {
      await emergency(t, id, `Emergency text ${ex}.`); expect((await decide(t.casey, id, ex, "approve")).status).toBe(403);
      ok(await write(t.jordan, id, "Next text.")); expect((await again(t.casey, id)).status).toBe(403); ok(await decide(who, id, ex, "approve"));
    }
    ok(await again(t.jordan, id));
  });
  it("its publisher cannot end the wait: the request is not withdrawn, the last approved version is not put back while it waits, and their leaving does not change it", async () => {
    const t = await team(); const id = await published(t); await emergency(t, id, "First emergency text."); ok(await write(t.jordan, id, "Second text."));
    const a = stored(id).exceptions[0].approvalId; for (const path of [`team/approvals/${a}/withdraw`, `ws/four-eyes/${a}/withdraw`]) expect((await call("POST", path, {}, t.jordan.cookie)).status, path).toBe(404);
    for (const what of ["restore", "start-approval"]) expect((await call("POST", `ws/policies/${id}/${what}`, { reason: "The text in force is wrong" }, t.jordan.cookie)).status, what).toBe(400);
    dir.memberships.splice(dir.memberships.findIndex((m) => m.userId === t.jordan.id), 1);
    expect(err(await again(t.casey, id))).toMatch(/^Emergency change PX-1 .* still waits/); expect(stored(id).exceptions.map((x) => x.status)).toEqual(["Pending"]);
  });
  it("a refused try is not kept, and does not end the review of the draft", async () => {
    const t = await team(); const id = await published(t); await emergency(t, id, "First emergency text."); ok(await write(t.jordan, id, "Second text."));
    ok(await call("POST", `ws/policies/${id}/submit`, { approverId: t.owen.id }, t.jordan.cookie)); expect((await again(t.casey, id)).status).toBe(403);
    const p = await pol(t.casey, id); expect(p.exceptions).toHaveLength(1); expect(p.versions[2]).toMatchObject({ status: "In review", approverId: t.owen.id });
    ok(await call("POST", `ws/policies/${id}/return`, { reason: "Name the systems it covers", hash: (await read(t.owen, id)).hash }, t.owen.cookie));
  });
});

describe("a policy without written text", () => {
  const create = async (t: Team, text: string) => body<{ id: string }>(ok(await call("POST", "ws/policies", { name: NAME, body: text, cycle: 12 }, t.jordan.cookie))).id;
  const submit = (t: Team, id: string) => call("POST", `ws/policies/${id}/submit`, { approverId: t.owen.id }, t.jordan.cookie);
  it.each([["nothing", ""], ["blank lines", " \n\u200b\n "], ["a link alone", "https://files.example.test/policy.pdf"], ["a link to a file share alone", "file://share.example.test/policies/access.docx"], ["punctuation", "---"]])("is saved as a draft and not submitted or published as an emergency change (%s)", async (_what, text) => {
    const t = await team(); const id = await create(t, text);
    const r = await submit(t, id); expect(r.status).toBe(400); expect(err(r)).toBe(NO_TEXT_SUBMIT);
    const e = await again(t.casey, id); expect(e.status).toBe(400); expect(err(e)).toBe(NO_TEXT_EMERGENCY);
    expect(states(await pol(t.jordan, id))).toEqual(["0.1:Draft"]); expect(logged("policy.submitted")).toEqual([]); expect(logged("policy.emergency.published")).toEqual([]);
  });
  it("any written text is enough", async () => {
    const t = await team(); for (const text of ["Lock your screen.", "\u0642\u0641\u0644", "See https://files.example.test/policy.pdf"]) ok(await submit(t, await create(t, text)));
  });
  it("an address of any kind is a link, whatever opens it; the words beside it are the text", () => {
    for (const x of ["ftp://files.example.test/policy.pdf", "ms-word:ofe|u|https://files.example.test/policy.docx", "www.example.test/policy", "HTTPS://FILES.EXAMPLE.TEST/P"]) { expect(hasPolicyText(x), x).toBe(false); expect(hasPolicyText(`Lock your screen. ${x}`), x).toBe(true); }
    expect(hasPolicyText("a".repeat(200_000))).toBe(true);
  });
  it("already in review: it cannot be approved, and the approver sends it back to its owner", async () => {
    const t = await team(); const id = await create(t, "Lock your screen."); ok(await submit(t, id)); stored(id).versions[0].body = "";
    const { hash } = await read(t.owen, id); const r = await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed with the security team", hash }, t.owen.cookie);
    expect(r.status).toBe(400); expect(err(r)).toBe(NO_TEXT_APPROVE); expect((await pol(t.owen, id)).versions[0].status).toBe("In review");
    expect(err(await call("POST", `ws/policies/${id}/approver`, { approverId: t.casey.id }, t.jordan.cookie))).toBe(NO_TEXT_APPROVER);
    ok(await call("POST", `ws/policies/${id}/return`, { reason: "Write the policy text first", hash }, t.owen.cookie)); expect((await pol(t.owen, id)).versions[0].status).toBe("Draft");
  });
  it("already approved: publishing returns it to draft for its owner, who is told", async () => {
    const t = await team(); const id = await create(t, "Lock your screen."); ok(await submit(t, id)); const { hash } = await read(t.owen, id);
    ok(await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed with the security team", hash }, t.owen.cookie));
    const v = stored(id).versions[0]; v.body = ""; delete v.approvedHash; const now = (await read(t.owen, id)).hash;
    const r = await call("POST", `ws/policies/${id}/publish`, { hash: now }, t.owen.cookie); expect(r.status).toBe(409); expect(err(r)).toBe(NO_TEXT_PUBLISH);
    const p = await pol(t.owen, id); expect(states(p)).toEqual(["1.0:Draft"]); expect(p.versions[0]).not.toHaveProperty("approvedBy");
    expect(logged("policy.approval.invalidated").map((x) => x.target)).toEqual([`${id} v1.0: no written text; back in draft`]); expect(store.notices.filter((n) => n.userId === t.jordan.id && /has no written text/.test(n.text))).toHaveLength(1);
    ok(await write(t.jordan, id, "Lock your screen.")); await normal(t, id); expect(states(await pol(t.owen, id))).toEqual(["1.0:Published"]);
  });
  it("published as an emergency change: its retrospective approval is refused, its rejection is not", async () => {
    const t = await team(); const id = await published(t); await emergency(t, id, "First emergency text."); stored(id).versions[1].body = "";
    expect(err(await decide(t.casey, id, "PX-1", "approve"))).toBe(NO_TEXT_EXCEPTION); ok(await decide(t.casey, id, "PX-1", "reject"));
  });
});
