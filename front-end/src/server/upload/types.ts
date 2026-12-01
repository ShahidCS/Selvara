/* Server-only. What the format checkers share. */
import type { RefusalCode, UploadSurface } from "@/lib/uploadPolicy";
import type { Budget } from "./limits";

/** Why a file is refused: the code (audited, chooses the message) and a short detail for the audit log (never shown to the person). */
export interface Refusal { code: RefusalCode; detail: string }
/** null: the content passed. */
export type Verdict = Refusal | null;
export const refuse = (code: RefusalCode, detail: string): Refusal => ({ code, detail });

/** Where a check runs: the surface (its allowlist applies to nested files too), how deep it is nested, and the upload's expansion budget. */
export interface CheckCtx {
  surface: UploadSurface;
  depth: number;
  budget: Budget;
  /** Checks a file found inside another (an email attachment): the same policy, one level deeper. */
  nested: (name: string, bytes: Uint8Array, ctx: CheckCtx) => Verdict;
  /** The local threat check alone (the EICAR test string), for content that is not a file of its own (an email's text body). */
  local: (bytes: Uint8Array) => Verdict;
}
