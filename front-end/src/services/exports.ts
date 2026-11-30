/* "Export selected" in a register table (GAP-032, 038, 041, 066). The export is recorded in the company's audit log before the file is built:
   production through POST /ws/exports (the server checks the row count against what the person may see and words the entry itself), the
   demonstration build in its in-browser log. A refusal or a failed call stops the download. */
import { wsLog } from "@/lib/audit";
import { apiFetch, viaApi } from "@/services/http";

/** The table exports the audit log accepts, with the demonstration build's wording and category. */
export const TABLE_EXPORT = {
  "risk.selection.exported": { noun: "risks", cat: "Risk" },
  "people.workforce.exported": { noun: "people", cat: "Access" },
  "access.inventory.exported": { noun: "access grants", cat: "Access" },
  "team.members.exported": { noun: "members", cat: "Access" },
  "team.invitations.exported": { noun: "invitations", cat: "Access" },
} as const;
export type TableExport = keyof typeof TABLE_EXPORT;

/** Records an export of `count` selected rows out of `total` shown; resolves when the entry is written. */
export function recordTableExport(action: TableExport, count: number, total: number): Promise<void> {
  const { noun, cat } = TABLE_EXPORT[action];
  return viaApi<void>(
    () => { wsLog(action, `${count} of ${total} ${noun}, selected rows (CSV)`, cat); },
    () => apiFetch<void>("/ws/exports", { method: "POST", body: JSON.stringify({ action, count }) }),
  );
}
