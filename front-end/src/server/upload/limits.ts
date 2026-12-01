/* Server-only. The bounds every parser in server/upload works within (untrusted input: each one fails closed when a bound is reached).
   - MAX_PART: the most any one part (a ZIP entry, an OLE stream, a decoded email part, a PDF object stream) may expand to.
   - MAX_EXPANDED: the most one upload may expand to in all, counted as parts are actually expanded (Budget), nested files included.
   - MAX_DEPTH: how deep files may nest inside each other (an email inside an email inside an email; an Office file embedded in another).
   A RangeError means "too large or too complex to open safely" (refusal code "unsafe"); any other error means "could not be checked". */
export const MAX_PART = 16 * 1024 * 1024;
export const MAX_EXPANDED = 64 * 1024 * 1024;
export const MAX_DEPTH = 3;

/** Counts what one upload has expanded so far, across every nested file. */
export class Budget {
  used = 0;
  constructor(readonly max = MAX_EXPANDED) {}
  take(n: number): void { this.used += n; if (this.used > this.max) throw new RangeError("expanded"); }
}

export const latin1 = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("latin1");
const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
/** The EICAR anti-virus test string (a hard local check, whether or not a scanner is configured). */
export const hasEicar = (b: Uint8Array) => b.length >= EICAR.length && latin1(b).includes(EICAR);
