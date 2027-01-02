import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NOTHING_LEFT, offboardLeftLines, type OffboardLeft } from "@/lib/offboard";

/* BP-019: a record kind that names who owns it, answers it or decides it is either moved when that person is offboarded, or left out here with
   the reason. A new field of this sort fails this test until someone decides which. The moves themselves: bpPeople.test.ts, connections.test.ts. */
const MOVED: Record<string, keyof OffboardLeft> = {
  "Control.owner": "controls", "Policy.owner": "policies", "Risk.owner": "risks", "RiskAction.owner": "riskActions", "Issue.owner": "issues", "AiSystem.owner": "ai",
  "RopaActivity.owner": "ropa", "RopaDraft.owner": "ropa", "EvidenceRequest.assignee": "evidenceRequests", "Pbc.owner": "auditItems", "Evidence.reviewer": "reviews", "Contractor.sponsor": "contractors",
};
const LEFT_OUT: Record<string, string> = {
  "RopaVersion.owner": "an approved version kept as it was approved",
  "Version.author": "who wrote a policy version: history",
  "Version.approver": "the named approver of one policy version: its owner names a different one",
  "Questionnaire.author": "who drafted the answers: history, used by the separation of duties", "Answer.author": "who wrote a library answer: history, used by the separation of duties",
  "Questionnaire.assignees": "people given access to help answer: admins and owners see every questionnaire and assign others",
  "Audit.auditor": "the audit firm's name, not a member", "Audit.lead": "the audit firm's lead, named for the record",
  "Access.auditor": "an external auditor's access window: it ends by its own date or by an admin", "Assigned.auditor": "an external auditor's access window: it ends by its own date or by an admin",
  "QueryScope.auditor": "the reader's own scope in a query, not a record", "VendorQuestionnaire.contact": "the vendor's contact, outside the company",
  "NewRequest.assignee": "the input of a new evidence request, not a record", "ImportRow.owner": "a row of a risk import before it is applied",
};
const ROLE = /^(owner|assignee|reviewer|sponsor|approver|auditor|tester|lead|responsible|manager|custodian|handler|attester|author|accountable|contact)(s)?(Id|Ids)?$/;

/** Every owner-like field of the record types the workspace server declares: "Type.role". */
function fields(): string[] {
  const dir = path.resolve(__dirname, "../../src/server/ws"); const out = new Set<string>();
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
    const src = readFileSync(path.join(dir, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const m of src.matchAll(/^(?:export )?(?:interface (\w+)[^{\n]*|type (\w+)\s*=\s*)\{/gm)) {
      let i = m.index + m[0].length; const from = i; for (let depth = 1; depth && i < src.length; i++) depth += src[i] === "{" ? 1 : src[i] === "}" ? -1 : 0;
      let top = src.slice(from, i - 1); for (let was = ""; was !== top;) { was = top; top = top.replace(/\{[^{}]*\}/g, "object"); } // this type's own fields
      for (const [, name] of top.matchAll(/(?:^|[;\s])(\w+)\??:/g)) { const r = ROLE.exec(name); if (r) out.add(`${m[1] ?? m[2]}.${r[1]}${r[2] ?? ""}`); }
    }
  }
  return [...out].sort();
}

describe("BP-019: offboarding covers every record that names a responsible person", () => {
  it("each owner, assignee, reviewer or sponsor field is moved or left out with a reason, and nothing listed is stale", () => {
    const found = fields();
    expect(found.length).toBeGreaterThan(15); // the scan reads the types
    expect(found.filter((x) => !MOVED[x] && !LEFT_OUT[x])).toEqual([]);
    expect([...Object.keys(MOVED), ...Object.keys(LEFT_OUT)].filter((x) => !found.includes(x))).toEqual([]);
    expect(Object.values(LEFT_OUT).every((x) => x.length > 15)).toBe(true);
  });
  it("each moved kind is counted in the list shown before confirming", () => {
    const counted = readFileSync(path.resolve(__dirname, "../../src/server/ws/offboardWork.ts"), "utf8").split("export async function moveWork")[0];
    for (const k of new Set<keyof OffboardLeft>([...Object.values(MOVED), "incidents"])) { // an incident's type is in lib/incidents.ts: its lead moves, and a leaver's name comes off it (incident-around-server.test.ts)
      expect(counted, k).toMatch(new RegExp(`\\b${k}: `));
      expect(offboardLeftLines({ ...NOTHING_LEFT, [k]: 2 })).toEqual([{ key: k, n: 2, text: expect.stringMatching(/^2 /) }]);
    }
    expect(offboardLeftLines(NOTHING_LEFT)).toEqual([]);
  });
});
