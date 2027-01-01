/* What an open gap of a framework is: one definition for the frameworks pages, the gap assessment (lib/reportDocs.ts) and its audit entry. */
/** A requirement not met, partially met or not assessed is a gap; one that is met, or marked not applicable with a reason, is not. */
export const GAP_STATES: readonly string[] = ["Not met", "Partially met", "Not assessed"];
export const isGap = (status: string): boolean => GAP_STATES.includes(status);
/** The figure with its parts, for a tile. */
export interface Gaps { n: number; notMet: number; partly: number; notAssessed: number }
export const gapsOf = (cnt: Readonly<Record<string, number>>): Gaps => {
  const [notMet, partly, notAssessed] = GAP_STATES.map((k) => cnt[k] ?? 0); return { n: notMet + partly + notAssessed, notMet, partly, notAssessed };
};
export const gapsText = (g: Gaps): string => `${g.notMet} not met, ${g.partly} partly met, ${g.notAssessed} not assessed`;
