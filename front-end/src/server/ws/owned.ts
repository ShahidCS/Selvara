/* Server-only. GAP-028 and GAP-045 (owner decision, Low batch 4b): the owner path from My Work. A person who owns an issue, a risk treatment
   action or an AI system, but whose role cannot open that module, updates it from My Work:
   - an issue: add progress notes, propose its closure (any severity; a different person who can open Issues verifies it, never the owner),
     and withdraw their own proposal;
   - a treatment action: add progress notes and mark it done (one way: reopening stays with the roles that open Risk; marking it done here does
     not make them the risk's last editor);
   - a risk: record a review that changed nothing, when it is due;
   - an AI system: edit its description (name, purpose, basis) and triage its open signals.
   Only items they own (the record's owner is the signed-in person), only when their role cannot open the module (anyone who can works there),
   and every change is in the audit log with "by the owner from My Work". Closing, approving and everything else stays with the roles that open
   the module. A record the person does not own answers "not found", the same as one that does not exist. */
import { ownerPathBlock } from "@/lib/rulesWs";
import type { Deps } from "../types";
import { aiDescribeIn, aiTriageIn, type AiSystem } from "./ai";
import { membersOf, missing, modAllowed, ok, refuse, str, sweepApprovals, wsRoute, type Member, type WsHelpers } from "./common";
import { ISSUE_KINDS, closureDeciders, issueNoteIn, proposeClosureIn, withdrawClosureIn, type Issue } from "./issues";
import { actionDoneIn, actionNoteIn, reviewedIn, sweepRisk, type Risk } from "./risk";
import type { Actor, Rec, WsTx } from "./store";
import type { Req } from "../core";

export const OWNER_VIA = "by the owner from My Work";

export function ownedRoutes(h: WsHelpers) {
  /** A change from My Work by the record's owner, whose role cannot open `mod` (`where` names it in the refusal). `members`: read before
   *  the unit of work (connGuard.ts). */
  const owned = (mod: string, where: string, fn: (t: WsTx, r: Req, me: Actor, members: Member[]) => Promise<unknown>, opts: { members?: boolean; /** who could verify a closure instead */ deciders?: boolean } = {}) => wsRoute(h, "work", async (d: Deps, r, c) => {
    refuse(ownerPathBlock(modAllowed(c.actor.role, mod), where));
    const members = opts.members ? await membersOf(d, c.actor) : opts.deciders ? await closureDeciders(d, c.actor) : [];
    return ok((await d.ws.tx(c.actor, d.now(), (t) => fn(t, r, c.actor, members))) ?? true);
  });
  const myIssue = async (t: WsTx, id: unknown, me: Actor): Promise<Rec<Issue>> => {
    await sweepApprovals(t, ISSUE_KINDS);
    const rec = await t.get<Issue>("issue", str(id, 40));
    return rec && rec.data.ownerId === me.id ? rec : missing("Issue");
  };
  const myRisk = async (t: WsTx, id: unknown, n: unknown, me: Actor): Promise<Rec<Risk>> => {
    await sweepRisk(t);
    const rec = await t.get<Risk>("risk", str(id, 40)); const i = Number(n);
    const a = rec && Number.isInteger(i) && i >= 0 ? rec.data.actions?.[i] : undefined;
    return rec && a && a.ownerId === me.id ? rec : missing("Action");
  };
  const mySystem = async (t: WsTx, id: unknown, me: Actor): Promise<Rec<AiSystem>> => {
    const rec = await t.get<AiSystem>("ai-system", str(id, 20));
    if (!rec || rec.data.ownerId !== me.id) return missing("AI system");
    if (rec.data.status === "Archived") refuse("This AI system is archived and read-only.");
    return rec;
  };

  const issueNote = owned("issues", "Issues", async (t, r, me) => { await issueNoteIn(t, await myIssue(t, r.path[4], me), r.body.text, OWNER_VIA); });
  const issueClose = owned("issues", "Issues", async (t, r, me, deciders) => ({ approvalId: await proposeClosureIn(t, await myIssue(t, r.path[4], me), r.body.note, deciders, { anySeverity: true, via: OWNER_VIA }) }), { deciders: true });
  const issueWithdraw = owned("issues", "Issues", async (t, r, me) => { await withdrawClosureIn(t, await myIssue(t, r.path[4], me), OWNER_VIA); });
  const actionNote = owned("risk", "Risk", async (t, r, me) => { await actionNoteIn(t, await myRisk(t, r.path[4], r.path[5], me), r.path[5], r.body.text, OWNER_VIA); });
  const actionDone = owned("risk", "Risk", async (t, r, me) => { await actionDoneIn(t, await myRisk(t, r.path[4], r.path[5], me), r.path[5], OWNER_VIA); });
  const riskReviewed = owned("risk", "Risk", async (t, r, me) => { await sweepRisk(t); const rec = await t.get<Risk>("risk", str(r.path[4], 40)); return reviewedIn(t, rec && rec.data.ownerId === me.id ? rec : missing("Risk"), r.body.note, OWNER_VIA); });
  const aiDescribe = owned("ai", "AI governance", async (t, r, me) => { await aiDescribeIn(t, await mySystem(t, r.path[4], me), r.body, OWNER_VIA); });
  const aiTriage = owned("ai", "AI governance", async (t, r, me, members) => aiTriageIn(t, await mySystem(t, r.path[4], me), r.path[6], r.path[7], r.body, members, OWNER_VIA), { members: true });

  return {
    "POST ws/work/owned/issues/:id/notes": issueNote, "POST ws/work/owned/issues/:id/closure": issueClose, "POST ws/work/owned/issues/:id/closure/withdraw": issueWithdraw,
    "POST ws/work/owned/actions/:riskId/:n/notes": actionNote, "POST ws/work/owned/actions/:riskId/:n/done": actionDone,
    "POST ws/work/owned/risks/:id/reviewed": riskReviewed,
    "POST ws/work/owned/ai/:id": aiDescribe, "POST ws/work/owned/ai/:id/signals/:sid/:action": aiTriage,
  };
}
