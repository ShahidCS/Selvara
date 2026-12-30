import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import "@/server/core"; // registers every four-eyes kind
import { fourEyesKinds, fourEyesMod } from "@/server/ws/foureyes";
import { REPORT_KINDS } from "@/server/ws/reports";
import { FOUR_EYES_DECIDED_IN, SERVER_KINDS } from "@/lib/rulesWs";
import { hasApprovalHandler } from "@/lib/approvalKit";
import { inlineHome } from "@/lib/inboxApprovals";
import "@/features/reports/services/reports";
import { world } from "./identityHarness";

/* A request a company member decides is always listed in My Work for the people who may decide it: server/ws/insight.ts reads the registered
   four-eyes kinds and FOUR_EYES_DECIDED_IN, and lists the kinds below from their own records. */
/** Listed by their own rule (insight.ts): a policy approval, with its named approver (policyWorkOf). */
const OWN_RULE = ["policy.approve"];
const listedKinds = new Set([...fourEyesKinds(), ...Object.keys(FOUR_EYES_DECIDED_IN), ...OWN_RULE]);
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : e.name.endsWith(".ts") ? [`${dir}/${e.name}`] : []));
const SRC = new Map(files("src").map((f) => [f, readFileSync(f, "utf8")]));
/** A kind given as a constant: its value where the constant is declared. */
const valueOf = (name: string) => { for (const s of SRC.values()) { const m = s.match(new RegExp(`\\b${name}(?:: string)? = "([a-z][a-z.-]*)"`)); if (m) return m[1]; } return null; };
/** Every kind the server's workspace asks for: the text after \`kind:\` in \`t.request({ … })\`, or in the table or object spread into it. */
function askedKinds(): { at: string; kind: string }[] {
  const out: { at: string; kind: string }[] = [];
  for (const [f, s] of SRC) {
    if (!f.startsWith("src/server/")) continue;
    for (const m of s.matchAll(/\bt\.request\(\{\s*(?:kind: ("?)([\w.-]+)\1|\.\.\.(\w+))/g)) {
      if (m[3]) { // spread: the kinds of that table
        const body = s.match(new RegExp(`const ${m[3]}\\b[^\\n]*= \\{([\\s\\S]*?\\});?\\n`))?.[1] ?? ""; const kinds = [...body.matchAll(/kind: ("?)([\w.-]+)\1/g)];
        expect(kinds.length, `${f}: ${m[3]}`).toBeGreaterThan(0); for (const k of kinds) out.push({ at: f, kind: k[1] ? k[2] : valueOf(k[2]) ?? k[2] });
      } else out.push({ at: f, kind: m[1] ? m[2] : (m[2] === "KIND" ? s.match(/const KIND = "([a-z.-]+)"/)?.[1] : valueOf(m[2])) ?? m[2] });
    }
  }
  return out;
}

describe("every request a company member decides has an entry in My Work", () => {
  const asked = askedKinds();
  it("the scan finds the requests", () => { expect(asked.length).toBeGreaterThan(35); expect(asked.map((x) => x.kind)).toEqual(expect.arrayContaining(["report.domain", "risk.acceptance.committee", "offboard", "api.key", "scim.token"])); });
  it.each([...new Set(asked.map((x) => x.kind))].sort())("%s", (kind) => { expect(listedKinds.has(kind), `${kind} (${asked.find((x) => x.kind === kind)?.at}) is not listed in My Work`).toBe(true); });
  it("and so does every kind the browser leaves to the server, and every report request", () => {
    for (const k of [...SERVER_KINDS, ...REPORT_KINDS]) expect(listedKinds.has(k), k).toBe(true);
    for (const k of fourEyesKinds()) expect(fourEyesMod(k), k).toBeTruthy();
  });
  it("a request about members, settings, retention or networks is listed for the other company admins, whatever its kind", async () => {
    const kinds = new Set<string>();
    for (const [f, s] of SRC) if (f.startsWith("src/server/")) for (const m of s.matchAll(/\bd\.dir\.requestApproval\([^{\n]*\{ kind: ("?)([\w.-]+)\1/g)) kinds.add((m[1] ? m[2] : s.match(new RegExp(`const ${m[2]} = "([a-z.-]+)"`))?.[1]) ?? m[2]);
    expect([...kinds].sort()).toEqual(["team-duty", "team-hold", "team-invite", "team-network", "team-owner", "team-resume", "team-retention", "team-role", "team-setting"]);
    const x = world(); const jordan = await x.member("jordan@north.example", "Jordan Reyes", [x.NORTH, "admin"]); const casey = await x.member("casey@north.example", "Casey Moss", [x.NORTH, "admin"]);
    const at = { at: x.w.clock, actor: "test", action: "test", target: "test", cat: "Access", space: "ws" as const, ip: "test", tenantId: x.NORTH };
    for (const kind of kinds) await x.dir.requestApproval(x.NORTH, jordan.id, { kind: kind as "team-role", title: `Decide ${kind}`, subject: kind, payload: {}, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 3600_000 }, x.w.clock, at);
    const titles = async (cookie: string) => JSON.stringify((await x.call("GET", "ws/data/actionable", {}, cookie)).body);
    const theirs = await titles(casey.cookie), own = await titles(jordan.cookie); for (const kind of kinds) { expect(theirs, kind).toContain(`Decide ${kind}`); expect(own, kind).not.toContain(`Decide ${kind}`); }
  });
  it("the demonstration lists a company email domain once, as a decision", () => { expect(hasApprovalHandler("report.domain")).toBe(true); expect(inlineHome("report.domain")).toBe("reports"); });
});
