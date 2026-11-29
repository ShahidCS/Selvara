/* Demonstration build: whether a kind of company record is under a legal hold (Team & Rules › Data retention), so other modules can refuse
   to delete it without importing the Team feature. The retention service registers the lookup when it loads; until then nothing can be under
   a hold (holds are placed only there). Production does not use this: the server reads the company's retention settings itself. */
let probe: (kind: string) => boolean = () => false;
/** Called by the retention service (features/team/services/governance.ts). */
export function registerLegalHoldProbe(fn: (kind: string) => boolean): void { probe = fn; }
/** True while a legal hold covers this kind of record ("evidence", "audit", ...). */
export const legalHoldOn = (kind: string): boolean => probe(kind);
