/* Workspace audit log service (prototype: wsVerify, wsLogExport, ropaExport, wsEvidencePackage).
 * Mock mode appends to the in-memory hash chain. The log is append-only: there is no update/delete function anywhere, and none must be added.
 * The real API MUST: store the log append-only server-side with HMAC/signed seals (FNV-1a here is a demo, not cryptographic), derive the actor
 * from the authenticated session (never from the client), authorize every call (audit-log access = tenant admin), rate-limit exports,
 * and record evidence packages server-side with a real SHA-256/signature. */
import { WS_AUDIT, hashStr, verifyWsChain, wsLastHash, wsLog, getMe, wsChainBody, type WsEntry } from "@/lib/audit";
import { csvCell, downloadText, nowStamp } from "@/lib/format";
import { ROPA } from "@/lib/platform";
import { demoExportGate } from "@/services/exports";
import { STEP_UP_AUDITLOG } from "@/lib/exportDatasets";
import { appStore, bumpData } from "@/lib/store";
import { API_ON, modAllowed } from "@/lib/rbac";
import { baseRole } from "@/lib/sod";
import { g4Meta, wsPost } from "@/services/ws";
import { safeFileName } from "@/lib/security";
import { ApiError, viaApi } from "@/services/http";
import { PACKAGE_WITHHELD, logEntryForAuditor } from "@/lib/engagementWork";
import { EXPECTED_HEAD_FORMAT, anchorCheck, anchorText, chainText, headCsvLine, parseExpectedHead, type AnchorResult, type ChainHead, type HeadReason } from "@/lib/auditHead";
import { CHECKPOINT_DEMO_NOTE } from "@/lib/auditCheckpoint";
export { CHECKPOINT_DEMO_NOTE };

/** Production adds the categories the server writes (audits, approvals, evidence, issues, incidents, sign-in security). */
export const AUDIT_CATS = ["All", "RoPA", "Control", "Access", "Policy", "Vendor", "Risk", "System", ...(API_ON ? ["Audit", "Approval", "Evidence", "Issue", "Incident", "Security"] : [])];
export const DEMO_HASH_NOTE = "Demo seal: 32-bit FNV-1a chaining, which shows tamper evidence but is NOT a cryptographic guarantee. A real system needs server-side append-only storage with HMAC or signatures.";
/** UI gate = module access (deny by default). Re-checked in every mutation below; the server must enforce it too. */
export const canAuditLog = (roleId: string) => modAllowed(roleId, "ws", "auditlog");
/** Verifying, exporting, packaging and the RoPA register: a Company Admin's. Anyone else who opens the log (the Internal Auditor duty) reads it. */
export const canManageAuditLog = (roleId: string) => canAuditLog(roleId) && baseRole(roleId) === "admin";
export const AUDIT_READ_ONLY = "You read the audit log as an Internal Auditor. A Company Admin verifies the chain, exports the log and keeps the RoPA register. The reasons for suspensions are withheld.";
const guard = () => { if (!canManageAuditLog(appStore.get().role)) throw new ApiError(403, "Forbidden"); };
/** Production: a file the server built (and recorded in the company's log), saved in the browser. */
const fetchFile = async (path: string, body: unknown) => { const f = await wsPost<{ fileName: string; type?: string; content: string }>(path, body); downloadText(safeFileName(f.fileName), f.content, f.type); return f; };

export interface WsExport { id: string; at: string; by: string; entries: number; sha: string }
const EXPORTS: WsExport[] = []; // append-only register (module memory)
export const wsExports = (): readonly WsExport[] => (API_ON ? g4Meta.get().auditlog.packages : EXPORTS);
/** Production: the server's verification of the company's SHA-256 chain (null = intact). */
export const serverFirstBad = () => g4Meta.get().auditlog.firstBad;
/** Production: when the chain was last verified (null = never). */
export const lastVerified = () => g4Meta.get().auditlog.verifiedAt;

/** What is known of the chain now: nothing before a check has run ("unchecked"); then what the last check found, for the entries it read
 *  (`checked`; null: not known) and how many were added since. The demonstration checks its own chain on every view. */
export function chainStatus(): { state: "unchecked" | "intact" | "broken"; checked: number | null; since: number | null } {
  if (!API_ON) return { state: verifyWsChain() ? "intact" : "broken", checked: WS_AUDIT.length, since: 0 };
  const newest = WS_AUDIT.at(-1)?.seq ?? 0;
  if (!lastVerified()) return { state: "unchecked", checked: 0, since: newest };
  const checked = g4Meta.get().auditlog.checked ?? null;
  return { state: serverFirstBad() == null ? "intact" : "broken", checked, since: checked === null ? null : Math.max(0, newest - checked) };
}
/** "3 entries checked, 2 added since", or "" when the number checked is not known. */
export const checkedText = (c: { checked: number | null; since: number | null }): string => c.checked === null ? "" : `${c.checked} ${c.checked === 1 ? "entry" : "entries"} checked${c.since ? `, ${c.since} added since` : ""}`;
/** A link is sealed only if its hash matches its fields AND it points at its predecessor's hash (genesis for the first). In production the
 *  server's last check says so, for the entries it read; an entry added since (or before any check) is not checked yet. */
export function linkState(l: WsEntry, i: number): "sealed" | "broken" | "unchecked" {
  if (API_ON) { const c = chainStatus(); const bad = serverFirstBad(); return c.checked === null || l.seq > c.checked ? "unchecked" : bad == null || l.seq < bad ? "sealed" : "broken"; }
  const prev = i === 0 ? "0".repeat(8) : WS_AUDIT[i - 1].hash;
  return l.prev === prev && l.hash === hashStr(wsChainBody(l, l.prev, l.seq)) ? "sealed" : "broken";
}

/** GAP-069: the head an export records. The demonstration build's chain lives in this browser (FNV-1a, 8-character hashes). */
export const demoHead = (): ChainHead => ({ scope: "workspace (demo)", n: WS_AUDIT.length, hash: wsLastHash(), at: new Date().toISOString() });
const DEMO_HASH = /^[0-9a-f]{8}$/;
export interface HeadCheckResult { intact: boolean; text: string }
/** GAP-069: checks the chain against the head recorded in an earlier export, package or engagement report: the chain verifies (the newest
 *  entry against the head included) and still contains that entry with that hash. Recorded as auditlog.chain.verified. */
export function checkExportedHead(n: string, hash: string): Promise<HeadCheckResult> {
  const e = parseExpectedHead({ n, hash }, API_ON ? undefined : DEMO_HASH);
  if (e === "invalid" || e === null) return Promise.reject(new ApiError(400, API_ON ? EXPECTED_HEAD_FORMAT : "Enter the entry number and the 8-character hash from the export's chain head."));
  return viaApi<HeadCheckResult>(() => {
    guard();
    const ok = verifyWsChain(); const a = anchorCheck((k) => WS_AUDIT.find((x) => x.seq === k)?.hash, WS_AUDIT.length, e);
    const text = (ok ? "intact, " + WS_AUDIT.length + " entries" : "BROKEN") + "; " + anchorText(a);
    wsLog("auditlog.chain.verified", text, "System");
    return { intact: ok && a.contained, text: "Chain " + text + "." };
  }, async () => {
    const r = await wsPost<{ intact: boolean; firstBad: number | null; reason: HeadReason | null; entries: number; anchor?: AnchorResult }>("/ws/auditlog/verify", { expectedHead: e });
    return { intact: r.intact, text: `Chain ${chainText(r)}${r.anchor ? `; ${anchorText(r.anchor)}` : ""}.` };
  });
}

/** LOG-05: a signed audit checkpoint's result for this company only (the server never returns other companies' lines). */
export type CompanyCheckpointResult =
  | { valid: false; reason: string; message: string }
  | { valid: true; createdAt: string; kid: string; intact: boolean; message?: string; line: null | { companyRef: string; n: number; hash: string; contained: boolean; reason: string; label: string; text: string } };
/** LOG-05: the server verifies the checkpoint's signature, then this company's line against its chain (recorded as auditlog.checkpoint.verified). */
export function checkSignedCheckpoint(json: string): Promise<CompanyCheckpointResult> {
  return viaApi<CompanyCheckpointResult>(() => { throw new ApiError(501, CHECKPOINT_DEMO_NOTE); }, () => wsPost<CompanyCheckpointResult>("/ws/auditlog/checkpoint", { checkpoint: json }));
}

export function verifyChain() {
  return viaApi<boolean>(() => { guard(); const ok = verifyWsChain(); wsLog("auditlog.chain.verified", ok ? "intact, " + WS_AUDIT.length + " entries" : "BROKEN", "System"); return ok; }, async () => (await wsPost<{ intact: boolean }>("/ws/auditlog/verify", {})).intact);
}
const LOG_COLS = ["seq", "at", "actor", "action", "target", "cat", "hash", "prev"] as const;
/** WS3: the export permission for the audit log and a fresh step-up (`token`) apply, in both builds; without a token it is refused with
 *  STEP_UP_REQUIRED and the screen asks for one. */
export function exportLog(fmt: "json" | "csv", token?: string) {
  return viaApi<boolean>(() => {
    guard();
    if (fmt !== "json" && fmt !== "csv") throw new ApiError(400, "Bad format");
    demoExportGate("auditlog", STEP_UP_AUDITLOG, token);
    const rows = WS_AUDIT.slice(); const chainHead = demoHead(); // GAP-069: the head goes out with the file, as the server's export does
    const ok = fmt === "json"
      ? downloadText(safeFileName("workspace-audit-log.json"), JSON.stringify({ chainHead, entries: rows }, null, 2))
      : downloadText(safeFileName("workspace-audit-log.csv"), [LOG_COLS.join(",")].concat(rows.map((r) => LOG_COLS.map((c) => csvCell(r[c])).join(",")), headCsvLine(chainHead)).join("\n"));
    wsLog("auditlog.exported", WS_AUDIT.length + " entries, " + fmt.toUpperCase(), "System");
    return ok;
  }, async () => { await fetchFile("/ws/auditlog/exports", { format: fmt, ...(token ? { stepUp: token } : {}) }); return true; });
}
/* WS3: the RoPA register is exported like any table (services/exports.ts exportTable, dataset "ropa"): built by the server, the audit
   log's export permission and a fresh step-up, recorded as data.exported. */
export function generatePackage(token?: string) {
  return viaApi<string>(() => {
    guard();
    demoExportGate("auditlog", STEP_UP_AUDITLOG, token);
    const id = "WEXP-" + String(EXPORTS.length + 1).padStart(3, "0");
    const payload = JSON.stringify({ entries: WS_AUDIT.map(logEntryForAuditor), ropa: ROPA }); // made to be handed to an auditor
    const sha = hashStr(payload) + hashStr(payload.split("").reverse().join("")) + hashStr(id);
    const manifest = { package: id, generated: nowStamp(), generatedBy: getMe().name, entries: WS_AUDIT.length, ropaActivities: ROPA.length, anchoredHead: wsLastHash(), chainHead: demoHead(), hash: sha, algorithm: "FNV-1a (demo, not cryptographic)", note: `Sample evidence package for illustration. Requires reviewer sign-off. ${PACKAGE_WITHHELD}` };
    EXPORTS.push({ id, at: nowStamp(), by: getMe().name, entries: WS_AUDIT.length, sha });
    downloadText(safeFileName(id + "-manifest.json"), JSON.stringify(manifest, null, 2));
    wsLog("evidence.package.generated", id + ", " + WS_AUDIT.length + " entries", "System"); bumpData();
    return id;
  }, async () => { const f = await fetchFile("/ws/auditlog/packages", token ? { stepUp: token } : {}); return f.fileName.replace(/\.json$/, ""); });
}
