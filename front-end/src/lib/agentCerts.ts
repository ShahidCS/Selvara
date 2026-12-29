/* The certification of an AI agent that acts on its own (SOD_MATRIX section 11, "Certification"): how long it lasts, when its end is announced,
   and what the company admins are told. Shared by the server (ws/assistant.ts, reviewJobs.ts), the screens and the demonstration. */
export const CERT = {
  /** How long a raise or a recertification lasts. */
  VALID_DAYS: 90,
  /** Transition for agents that were acting before the ladder existed (never certified). */
  TRANSITION_DAYS: 30,
  /** Shown as due, and told to the company admins, from this many days before expiry. */
  DUE_SOON_DAYS: 14,
};
/** The page both notices open. */
export const AGENTS_PAGE = "/ws/assistant";
const named = (name: string) => `AI agent "${name.slice(0, 80)}"`;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const some = (list: readonly string[]) => `${list.slice(0, 3).join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""}`;
const short = (name: string) => `"${name.slice(0, 40)}"`;
/** Once for each certification, from DUE_SOON_DAYS before it ends; the agents found together share one notice. A paused agent does not act. */
export const certDueText = (agents: readonly { name: string; until: number }[]): string => (agents.length === 1
  ? `${named(agents[0].name)} may act on its own until ${isoDay(agents[0].until)}. Recertify it in the AI Assistant before then, or it will only suggest changes.`
  : `${agents.length} AI agents may act on their own until their certifications end: ${some(agents.map((a) => `${short(a.name)} (${isoDay(a.until)})`))}. Recertify them in the AI Assistant before then, or they will only suggest changes.`);
/** Once, when the certification ended and the agent was lowered; the agents lowered together share one notice. */
export const certEndedText = (names: readonly string[]): string => (names.length === 1
  ? `${named(names[0])} now only suggests changes, because its certification ran out. Raise it again in the AI Assistant if it should act on its own.`
  : `${names.length} AI agents now only suggest changes, because their certifications ran out: ${some(names.map(short))}. Raise them again in the AI Assistant if they should act on their own.`);
/** Whether the end of this agent's certification is near enough to announce. */
export const certDueSoon = (until: number | undefined, now: number): until is number => until !== undefined && until > now && until - now <= CERT.DUE_SOON_DAYS * 86_400_000;
