/* Incidents: the four-eyes kinds and what their requests are called (a title is kept in the audit log and read by everybody who may decide, so it holds
   the id only: never a title, a person or what happened). Also what the shared approval registries read, so they need nothing else of incidents. */
export const BREACH_KIND = "incident.breach", CLOSE_KIND = "incident.close", RULE_KIND = "incident.rule";
export const INCIDENT_APPROVALS: readonly string[] = [CLOSE_KIND, BREACH_KIND, RULE_KIND];
export const CLOSE_TTL_MS = 72 * 3600_000, BREACH_TTL_MS = 72 * 3600_000, RULE_TTL_MS = 7 * 24 * 3600_000;
export const closeTitle = (id: string) => `Close ${id}`;
export const breachTitle = (id: string) => `Confirm the breach decision of ${id}`;
export const ruleTitle = (id: string, version: number, retire = false) => (retire ? `Retire notification rule ${id}` : `Notification rule ${id}, version ${version}`);
/** Where one is decided: the incident's page, or the notification rules. */
export const incidentRequestPath = (kind: string, subject: string | null | undefined): string => (kind === RULE_KIND ? "/ws/incidents/rules" : subject ? `/ws/incidents/${subject}` : "/ws/incidents");
