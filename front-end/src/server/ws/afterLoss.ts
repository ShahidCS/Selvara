/* Server-only. After a change that may take somebody's right to decide away (a suspension, an offboarding, a removal by the identity provider,
   a role or duty change), once it has committed: what ends with it, who has to know, and what the person who made the change is told in the
   answer. The change is never held up by any of it. The one path for every such change:
   - the delegations from and to the person (delegation.ts; SOD_MATRIX section 9);
   - the company's admins (adminsLeft.ts): the API keys a former admin created, and who the Company Owner is now;
   - the break-glass list (sso/breakGlass.ts), and then, on the list and the members that leaves, whether single sign-on set as required pauses,
     waits or applies again (sso/planPause.ts; SOD_MATRIX section 38). A caller never settles it again;
   - on the Regulated plan, a duty that alone decides (Compliance Lead, Risk Committee member) and that nobody active holds any more: the
     other company admins are told, because no such request can be decided until somebody is given it (SOD_MATRIX section 25);
   - the open requests that name the person as their approver (namedApprover.ts): whoever asked names someone else. */
import { DUTY_LABEL, dutiesOf, sitsOnCommittee, type Duty } from "@/lib/duties";
import { lastDutyText } from "@/lib/requestPath";
import type { Tier } from "@/lib/governance";
import type { Deps } from "../types";
import { logFailure } from "../errors";
import { adminsChanged } from "../adminsLeft";
import { breakGlassLeft } from "../sso/breakGlass";
import { settleRequirement } from "../sso/planPause";
import { endLostDelegations } from "./delegation";
import { approversGone, decidersFrom } from "./namedApprover";
import type { Actor } from "./store";

type LeadDuty = Extract<Duty, "compliance_lead" | "risk_committee">;
const holds = (duties: readonly Duty[], x: LeadDuty): boolean => (x === "risk_committee" ? sitsOnCommittee(duties) : duties.includes(x));
const LEADS: readonly LeadDuty[] = ["compliance_lead", "risk_committee"];
/** The duties that alone decide on the Regulated plan which this person holds in force now: read before the change (none on the Standard
 *  plan, where roles decide, and none for somebody who is not an active member). */
export async function leadsHeld(d: Deps, tenantId: string, userId: string): Promise<LeadDuty[]> {
  const f = await d.dir.dutyFacts(tenantId, userId); if (f?.tier !== "regulated") return [];
  const duties = dutiesOf(f.role, f.duties, "regulated").effective; return LEADS.filter((x) => holds(duties, x));
}
/** The same for the whole company: read before a change that does not say whose id it is about (a request platform staff decide). */
export async function leadsInForce(d: Deps, tenantId: string): Promise<LeadDuty[]> {
  if ((await d.dir.governanceOf(tenantId, "")).platform.tier !== "regulated") return [];
  const people = [...decidersFrom(await d.dir.members(tenantId, "", "Active"), "regulated").people.values()]; return LEADS.filter((x) => people.some((p) => holds(p.duties, x)));
}
/** `m`: whose access changed (without an id: the change does not say; `admin` false: they were not a Company Admin); `how` ("was suspended")
 *  completes the sentence for the admins; `had`: leadsHeld before the change; `owner`: the Company Owner before it (adminsLeft.ts ownerNow).
 *  Returns the warning for the person who made the change, as a field of its answer. Each check stands alone: one that fails is logged. */
export async function afterLoss(d: Deps, a: Actor, m: { id?: string; name: string; admin?: boolean }, how: string, had: readonly LeadDuty[] = [], owner?: string): Promise<{ warning?: string }> {
  await endLostDelegations(d, a, m.id ?? null);
  const out = m.admin === false ? [] : [await breakGlassLeft(d, a, m, how), (await adminsChanged(d, a, owner)).warning];
  await settleRequirement(d, a.tenantId, a.ip); // once, whoever it was: somebody outside the verified domains may have been what it waited for
  try {
    const rows = await d.dir.members(a.tenantId, a.id, "Active"); const tier: Tier = (await d.dir.governanceOf(a.tenantId, a.id)).platform.tier; // before the unit of work (connGuard.ts)
    const who = decidersFrom(rows, tier);
    const lost = tier === "regulated" ? had.filter((x) => ![...who.people.values()].some((p) => holds(p.duties, x))) : [];
    out.push(...await d.ws.tx(a, d.now(), async (t) => {
      const said: string[] = [];
      for (const x of lost) {
        const text = lastDutyText(DUTY_LABEL[x]); said.push(text);
        await t.audit("member.duty.none_left", `${DUTY_LABEL[x]}: ${m.name} ${how}; nobody active holds it`, "Access");
        for (const [id, p] of who.people) if (p.role === "admin" && id !== a.id) await t.notify(id, `${m.name} ${how}. ${text}`, "/ws/team/duties");
      }
      const mine = await approversGone(t, who, m.id ?? null);
      if (mine.length) said.push(`They were asked to decide ${mine.slice(0, 5).map((x) => `"${x.slice(0, 80)}"`).join(", ")}${mine.length > 5 ? ` and ${mine.length - 5} more` : ""}. Name someone else: withdraw the request and ask again, or change the approver on the policy's page.`);
      return said;
    }));
  } catch (e) { logFailure("requests after a change of access", e); }
  const warning = out.filter(Boolean).join(" "); return warning ? { warning } : {};
}
