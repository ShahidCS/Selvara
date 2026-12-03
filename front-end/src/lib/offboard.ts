/* Offboarding that one run did not finish (paging phase 1a, owner decision 7). The server changes at most OFFBOARD_RUN_MAX items in one run
   and records what is left; People shows it to company admins and owners, who continue it. Shared by the server (server/ws/people.ts) and
   the screen, so both say the same thing. */

/** The most items (requests denied, grants revoked, ownerships moved) one offboarding run changes. */
export const OFFBOARD_RUN_MAX = 500;
/** What a run could not reach. `riskActions` counts open risks holding a treatment action of the person (a cancelled one may be among them). */
export interface OffboardLeft { requests: number; grants: number; controls: number; policies: number; risks: number; riskActions: number; issues: number; ai: number }
export const NOTHING_LEFT: OffboardLeft = { requests: 0, grants: 0, controls: 0, policies: 0, risks: 0, riskActions: 0, issues: 0, ai: 0 };
/** An offboarding not finished yet, as the server sends it on People (GET /api/ws/data/people, `offboarding`). */
export interface OffboardingRun { id: string; personId: string; person: string; transferToId: string; transferTo: string; status: "Open" | "Done"; runs: number; left: OffboardLeft; startedAt: number; startedBy: string; lastRunAt: number; lastRunBy: string }

const WORDS: [keyof OffboardLeft, string, string][] = [
  ["requests", "pending access request", "pending access requests"], ["grants", "access grant", "access grants"], ["controls", "control", "controls"], ["policies", "policy", "policies"],
  ["risks", "risk", "risks"], ["riskActions", "risk with treatment actions", "risks with treatment actions"], ["issues", "issue", "issues"], ["ai", "AI system", "AI systems"],
];
export const offboardLeftTotal = (x: OffboardLeft) => WORDS.reduce((n, [k]) => n + (Number(x[k]) || 0), 0);
/** "3 access grants, 1 policy" (or "nothing"). */
export const offboardLeftText = (x: OffboardLeft) => WORDS.filter(([k]) => Number(x[k]) > 0).map(([k, one, many]) => `${x[k]} ${x[k] === 1 ? one : many}`).join(", ") || "nothing";
