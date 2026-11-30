/* Demonstration build: whether a kind of company record is under a legal hold (Team & Rules › Data retention), and how long it is kept, so
   other modules can refuse to delete it without importing the Team feature. The retention service registers the lookups when it loads; until
   then nothing can be under a hold (holds are placed only there) and each kind has its default period. Production does not use this: the
   server reads the company's retention settings itself. */
import { retentionDef } from "./retention";

let probe: (kind: string) => boolean = () => false;
let period: (kind: string) => number | null = () => null;
/** Called by the retention service (features/team/services/governance.ts). */
export function registerLegalHoldProbe(fn: (kind: string) => boolean): void { probe = fn; }
/** Called by the retention service: the company's period, in months, for a kind of record. */
export function registerRetentionProbe(fn: (kind: string) => number | null): void { period = fn; }
/** True while a legal hold covers this kind of record ("evidence", "audit", ...). */
export const legalHoldOn = (kind: string): boolean => probe(kind);
/** How many months this kind of record is kept (GAP-090: evidence younger than this is not deleted, except an item uploaded by mistake). */
export const retentionMonthsOf = (kind: string): number => period(kind) ?? retentionDef(kind)?.months ?? 0;
