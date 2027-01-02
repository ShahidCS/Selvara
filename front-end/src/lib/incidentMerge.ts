/* Incidents: what an open incident takes over from one that is merged into it (docs/security/SOD_MATRIX.md section 41; draft for compliance review), so that a
   merge never makes a deadline, a severity or the question about personal data disappear. Who may merge, and into what: incidents.ts mergeBlock.
   The server (server/ws/incidentOps.ts) and the demonstration call it. Pure. */
import { currentDecision } from "./incidentDecision";
import { carryNotices, moveDeadlines, noticesFor, withChange, type IncidentRule } from "./incidentRules";
import { TELL, type Told } from "./incidentTexts";
import { SEVERITIES, withMerged, type Incident, type IncidentDecision, type IncidentNotice, type Severity } from "./incidents";

const TAKEN = "It was so on the incident that was merged in.";
const worse = (a: Severity | null, b: Severity | null): Severity | null => SEVERITIES.find((s) => s === a || s === b) ?? null;
/** `into` after the merge: who led the other one decides nothing here either; the higher severity, "yes" to personal data and the earlier time of
 *  awareness count; its deadlines follow, the rules in force are asked again, and open notices it does not have move over. `from`: the other incident as it
 *  was before it ended. `told`: the timeline, which does not name a restricted one. */
export function mergeInto(into: { x: Incident; notices: readonly IncidentNotice[]; decisions: readonly IncidentDecision[] }, from: { x: Incident; notices: readonly IncidentNotice[] }, rules: readonly IncidentRule[], now: number): { x: Incident; notices: IncidentNotice[]; told: Told[] } {
  const was = into.x; const told: Told[] = [TELL.mergedIn(was.id, from.x)];
  const x: Incident = { ...withMerged(was, from.x), severity: worse(was.severity, from.x.severity), personalData: from.x.personalData === "yes" ? "yes" : was.personalData, awareAt: Math.min(was.awareAt, from.x.awareAt) };
  if (x.personalData !== was.personalData) told.push(TELL.personalData(x.id, was.personalData, x.personalData, TAKEN));
  if (x.severity && x.severity !== was.severity) told.push(TELL.severity(x.id, was.severity, x.severity));
  const moved = moveDeadlines(into.notices, x.awareAt); if (x.awareAt !== was.awareAt) told.push(TELL.aware(x.id, was.awareAt, x.awareAt, TAKEN, moved.update.length));
  let notices = withChange(into.notices, moved);
  const more = (c: ReturnType<typeof noticesFor>) => { notices = withChange(notices, c); told.push(...c.add.map((n) => TELL.noticeAdded(x.id, n)), ...c.update.map((n) => TELL.noticeChanged(x.id, n))); };
  more(noticesFor(x, rules, notices, now, currentDecision(into.decisions))); more(carryNotices(x, notices, from.notices)); return { x, notices, told };
}
