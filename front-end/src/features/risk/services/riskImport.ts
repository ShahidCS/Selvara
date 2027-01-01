/* Risk import API stub. Contract (docs/security/SOD_MATRIX.md): an import that would UPDATE existing risk ids is never applied directly. It is staged as an
 * approval request (kind "risk.import", one admin approver who is not the importer); approving applies the staged rows. Imports of only NEW ids apply at once.
 * In http mode the already-validated rows are POSTed; the server must re-validate (ids, ranges, lengths, RBAC) and enforce the same four-eyes rule. */
import { wsLog } from "@/lib/audit";
import { getApproval, requestApproval, sweepExpired, withdraw as withdrawReq } from "@/lib/approvals";
import { approve as approveReq, reject as rejectReq } from "@/lib/approverReason";
import { DATA } from "@/lib/data";
import { SodError, assertRole, baseRole, getActor, isSamePerson, personKey } from "@/lib/sod";
import { riskCanEdit } from "@/lib/risk";
import { clampText } from "@/lib/security";
import { IMPORT_DIFF_GONE, IMPORT_DIFF_PAGE, importDiffBlock, importDiffCounts, type ImportDiff } from "@/lib/riskImportDiff";
import { convertedCount, importScaleBlock, scaleLogText, type ImportScale } from "@/lib/riskImportScale";
import { applyImport, importDiffRows, riskVersion, type Parsed } from "@/features/risk/import/convert";
import { RISK_NO_REGISTER_ADMIN } from "@/lib/requestPath";
import { apiFetch, viaApi } from "@/services/http";
import { assertDeciders } from "@/services/deciders";
import { wsPost } from "@/services/ws";

export const IMPORT_KIND = "risk.import";
/** `nNoOwner` (server only, GAP-035): rows whose named owner was not set, because no single member of that name has a role that can work on risks. */
export interface ImportResult { nNew: number; nUpd: number; staged?: boolean; approvalId?: string; nNoOwner?: number; /** rows left out because an acceptance of their risk waits for a decision */ nWaiting?: number }
/** The toast's note for risks an import left unchanged because their acceptance waits for a decision. */
export const waitingNote = (n?: number) => (n ? `. ${n} risk${n === 1 ? "" : "s"} with an acceptance waiting for a decision ${n === 1 ? "was" : "were"} left unchanged` : "");
/** The toast's note for owners an import did not set (GAP-035). */
export const noOwnerNote = (n?: number) => (n ? `. ${n} owner${n === 1 ? " was" : "s were"} not set: no single member of that name can work on risks` : "");

/** `scale`: the scale the person chose for the file's scores (lib/riskImportScale.ts), recorded with the import. */
export function commitRiskImport(rows: Parsed[], fileName: string, scale: ImportScale): Promise<ImportResult> {
  return viaApi<ImportResult>(
    () => {
      if (!riskCanEdit()) throw new SodError("Not permitted: importing risks requires an editing role.");
      const live = rows.filter((r) => r.result !== "Skip" && r._apply);
      const scaleBad = importScaleBlock(live.map((r) => r._apply!), scale); if (scaleBad) throw new SodError(scaleBad); // as the server
      const nUpd = live.filter((r) => r._apply?.mode === "Update").length, nNew = live.length - nUpd;
      const fn = clampText(fileName, 120);
      if (!nUpd) return applyImport(rows, fileName, wsLog, getActor().name, scale);
      // each updated risk's fingerprint, so its approver is told when one changed after staging (owner decision 2026-12-06, item 5)
      assertDeciders(["admin"], [], RISK_NO_REGISTER_ADMIN);
      const before = Object.fromEntries(live.filter((r) => r._apply?.mode === "Update").map((r) => [r._apply!.id, riskVersion(DATA.risks.find((x) => x.id === r._apply!.id))]));
      const ap = requestApproval({
        kind: IMPORT_KIND, title: "Risk import " + fn + ": " + nNew + " new, " + nUpd + " update" + (nUpd !== 1 ? "s" : ""), subject: fn,
        needs: 1, approverRoles: ["admin"], forbid: [getActor().name], ttlHours: 72,
        payload: { rows: JSON.parse(JSON.stringify(live)), fileName: fn, nNew, nUpd, ids: live.map((r) => r._apply?.id), applied: false, before, scale },
      });
      wsLog("risk.import.staged", ap.id + ": " + nNew + " new, " + nUpd + " updates (" + fn + ") awaiting approval" + scaleLogText(scale, convertedCount(live.map((r) => r._apply!))), "Risk");
      return { nNew, nUpd, staged: true, approvalId: ap.id };
    },
    () => wsPost<ImportResult>("/ws/risks/import", { fileName, scale, rows: rows.filter((r) => r.result !== "Skip").map((r) => r._apply) }),
  );
}

/** Approver decision on a staged import. Throws SodError (not an admin, or the importer / a forbidden person). Approving applies the staged rows once. */
export function decideRiskImport(id: string, decision: "approve" | "reject", reasonIn: string): Promise<ImportResult> {
  return viaApi<ImportResult>(
    () => {
      assertRole("deciding a risk import", "admin");
      sweepExpired();
      const ap = getApproval(id); if (!ap || ap.kind !== IMPORT_KIND) throw new SodError("Request not found.");
      const reason = clampText(reasonIn, 300); if (reason.length < 10) throw new SodError("Give a reason of at least 10 characters.");
      const p = ap.payload as { rows: Parsed[]; fileName: string; nNew: number; nUpd: number; applied?: boolean; scale?: ImportScale };
      if (decision === "reject") {
        rejectReq(id, reason); wsLog("risk.import.rejected", id + ": " + p.fileName + " not applied", "Risk");
        return { nNew: 0, nUpd: 0 };
      }
      const done = approveReq(id, reason);
      if (done.status !== "Approved" || p.applied) return { nNew: 0, nUpd: 0 };
      p.applied = true;
      const res = applyImport(p.rows, p.fileName, wsLog, ap.requestedBy, p.scale);
      wsLog("risk.import.approved", id + ": applied " + res.nNew + " new, " + res.nUpd + " updated (" + p.fileName + ")", "Risk");
      return res;
    },
    () => wsPost<ImportResult>(`/ws/risk-imports/${encodeURIComponent(id)}/${decision}`, { reason: reasonIn }),
  );
}
/** Owner decision 2026-12-06 (item 5): what approving a staged import does, row by row (importDiffRows), a page of IMPORT_DIFF_PAGE rows
 *  from `from`. Only its importer or an admin who could decide it now (importDiffBlock, the server's rule); anyone else gets a SodError.
 *  In http mode the server computes it (GET ws/risk-imports/:id), so the screen never holds the staged rows. */
export function riskImportDiff(id: string, from = 0): Promise<ImportDiff> {
  return viaApi<ImportDiff>(
    () => {
      sweepExpired();
      const ap = getApproval(id); if (!ap || ap.kind !== IMPORT_KIND) throw new SodError("Request not found.");
      const me = getActor();
      const bad = importDiffBlock({ key: personKey(me.name), base: baseRole(me.roleId) },
        { status: ap.status, expiresAt: ap.expiresAt, approverRoles: ap.approverRoles, requestedBy: personKey(ap.requestedBy), forbid: ap.forbid.map(personKey), votes: ap.approvals.map((x) => personKey(x.by)) }, Date.now());
      if (bad) throw new SodError(bad);
      const p = ap.payload as { rows?: Parsed[]; fileName: string; applied?: boolean; before?: Record<string, string>; scale?: ImportScale };
      if (p.applied || !Array.isArray(p.rows)) throw new SodError(IMPORT_DIFF_GONE);
      const start = Number.isInteger(from) && from > 0 ? from : 0;
      const rows = importDiffRows(p.rows, p.before, ap.requestedBy, p.fileName);
      return { approvalId: ap.id, fileName: p.fileName, stagedBy: ap.requestedBy, stagedAt: ap.createdAt, expiresAt: ap.expiresAt, mine: isSamePerson(ap.requestedBy, me.name),
        counts: importDiffCounts(rows), from: start, page: IMPORT_DIFF_PAGE, rows: rows.slice(start, start + IMPORT_DIFF_PAGE), scale: p.scale, converted: convertedCount(p.rows.flatMap((r) => (r._apply ? [r._apply] : []))) };
    },
    () => apiFetch<ImportDiff>(`/ws/risk-imports/${encodeURIComponent(id)}${from > 0 ? `/from/${from}` : ""}`),
  );
}
/** The importer withdraws a staged import (nothing was changed). */
export function withdrawRiskImport(id: string): Promise<unknown> {
  return viaApi<unknown>(() => { withdrawReq(id); wsLog("risk.import.withdrawn", id + ": not applied", "Risk"); return true; },
    () => wsPost(`/ws/risk-imports/${encodeURIComponent(id)}/withdraw`, {}));
}
