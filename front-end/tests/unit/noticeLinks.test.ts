import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { engagement, type Company, type Who } from "./engagementFixture";
import type { ActionItem } from "@/lib/actionable";
import { requestPath } from "@/lib/requestPath";

/* A notice or a task about a record opens that record, for whoever's role opens its module; anyone else reads about it in My Work, and a
   notice carries no link only where there is nothing left to open. Synthetic people and companies only. */
let f: Awaited<ReturnType<typeof engagement>>; let co: Company;
beforeEach(async () => { f = await engagement(); co = f.co; });
const links = (u: Who, re: RegExp) => co.store.notices.filter((n) => n.userId === u.id && re.test(n.text)).map((n) => n.link ?? null);
const task = async (u: Who, id: string) => (await co.get<{ tasks: ActionItem[] }>(u, "data/actionable")).tasks.find((t) => t.id === id)?.path;

describe("notices open their record", () => {
  it("an issue, a risk, its treatment action and an AI system: the record, or My Work for a role that does not open the module", async () => {
    for (const who of [f.owen, f.priya]) {
      const own = who === f.owen;
      const issue = (await co.post(f.jordan, "issues", { title: "Access removal late", ownerId: who.id })).id; expect(links(who, /assigned you issue/)).toEqual([own ? `/ws/issues/${issue}` : "/ws/work"]);
      const risk = (await co.post(f.jordan, "risks", { title: "Legacy VPN", cat: "Technology", ownerId: who.id, l: 4, i: 4, rl: 2, ri: 2 })).id; expect(links(who, /made you the owner of risk/)).toEqual([own ? `/ws/risk/${risk}` : "/ws/work"]);
      await co.post(f.jordan, `risks/${risk}/actions`, { text: "Replace the gateway", ownerId: who.id, due: co.day(30) }); expect(links(who, /treatment action/)).toEqual([own ? `/ws/risk/${risk}` : "/ws/work"]);
      const ai = (await co.post(f.jordan, "ai/systems", { name: "Ticket triage", purpose: "Sorts tickets", ownerId: who.id })).id; expect(links(who, /owner of AI system/)).toEqual([own ? `/ws/ai/${ai}` : "/ws/work"]);
    }
  });
  it("a policy: the named approver, everyone who acknowledges it, and its new owner", async () => {
    const id = (await co.post(f.jordan, "policies", { name: "Acceptable use", body: "Use systems for work.", cycle: 12 })).id; const at = `/ws/policies/${id}`;
    await co.post(f.jordan, `policies/${id}/submit`, { approverId: f.casey.id }); expect(links(f.casey, /asked you to approve policy/)).toEqual([at]);
    const { hash } = await co.post<{ hash: string }>(f.casey, `policies/${id}/review`); await co.post(f.casey, `policies/${id}/approve`, { reason: "Read and agreed in full", hash }); await co.post(f.casey, `policies/${id}/publish`, { hash }); await co.post(f.jordan, `policies/${id}/remind`, {}); expect(links(f.priya, /read and acknowledge policy/)).toContain(at);
    await co.post(f.casey, `policies/${id}/owner`, { successorId: f.owen.id, reason: "They run this area from now on" }); expect(links(f.owen, /now the owner of policy/)).toEqual([at]);
  });
  it("an engagement: its auditor while the access lasts, and management for what the auditor does; an ended access has nothing to open", async () => {
    const at = `/ws/audits/${f.aud}`; await f.grant(f.morgan); expect(links(f.morgan, /gave you auditor access/)).toEqual([at]);
    await co.post(f.morgan, `audits/${f.aud}/information-requests`, { item: "The list of joiners" }); expect(links(f.jordan, /raised an information request/)).toEqual([at]);
    await co.post(f.morgan, `audits/${f.aud}/findings`, { title: "Joiner checks are late", sev: "Low" }); expect(links(f.jordan, /drafted a finding/)).toEqual([at]);
    await f.revoke(); expect(links(f.morgan, /ended your auditor access/)).toEqual([null]);
  });
});

describe("tasks open where the decision is made", () => {
  it("a risk's review opens that risk and an access request opens the list of requests", async () => {
    const risk = (await co.post(f.owen, "risks", { title: "Legacy VPN", cat: "Technology", ownerId: f.owen.id, l: 4, i: 4, rl: 2, ri: 2 })).id;
    await co.post(f.owen, `risks/${risk}/controls`, { controlId: "GOV-1" }); await co.post(f.owen, `risks/${risk}/submit`); expect(await task(f.jordan, `risk-review:${risk}`)).toBe(`/ws/risk/${risk}`);
    const q = (await co.post(f.priya, "access/requests", { system: "billing system", level: "Read", reason: "Month-end close" })).id; expect(await task(f.jordan, `access:${q}`)).toBe("/ws/access/requests");
  });
  it("a request about an acceptance opens its risk, one about access the requests, and an import the register", () => {
    for (const kind of ["risk.board-evidence", "risk.owner-acceptance", "risk.acceptance.second", "risk.acceptance.committee"]) expect(requestPath(kind, "risk", "RK-07", { riskId: "RK-07" }), kind).toBe("/ws/risk/RK-07");
    expect(requestPath("risk.import", "risk", "import", {})).toBe("/ws/risk"); expect(requestPath("access-request", "access", "AR-1", {})).toBe("/ws/access/requests");
  });
});

describe("every notice the server writes", () => {
  /** Notices with nothing to open: access that ended, a request the reader no longer sees, an agent's note to its readers, a lifted block. */
  const NONE = [/ended your auditor access|auditor access to .* ended|auditor access ended/, /External Auditor membership ends/, /You no longer (need to provide|see) it/, /noteText\(|Disregard the note/, /exports are no longer blocked/, /to another contact|cancelled the security questionnaire/];
  it("names its page, or is one of the few with nothing to open", () => {
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith(".ts") ? [join(d, e.name)] : []));
    const bare: string[] = [];
    for (const file of files("src/server")) { const text = readFileSync(file, "utf8"); for (const m of text.matchAll(/\bt\.notify\(/g)) {
      let depth = 1, i = m.index + m[0].length, args = 1; let quote = ""; const holes: number[] = [];
      for (; i < text.length && depth; i++) {
        const ch = text[i];
        if (quote) { if (ch === "\\") i++; else if (quote === "`" && ch === "$" && text[i + 1] === "{") { holes.push(depth); quote = ""; depth++; i++; } else if (ch === quote) quote = ""; continue; }
        if (ch === '"' || ch === "'" || ch === "`") quote = ch; else if ("([{".includes(ch)) depth++; else if (")]}".includes(ch)) { depth--; if (holes.at(-1) === depth) { holes.pop(); quote = "`"; } } else if (ch === "," && depth === 1) args++;
      }
      const call = text.slice(m.index, i); if (args < 3 && !NONE.some((re) => re.test(call))) bare.push(`${file}: ${call.slice(0, 160)}`);
    } }
    expect(bare).toEqual([]);
  });
});
