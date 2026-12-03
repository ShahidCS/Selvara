/* WS3: the table's Export action (one per table, in its toolbar) and the step-up prompt for sensitive exports. The server decides who may export,
   the step-up and the rows (server/ws/exports.ts); this only shows the button to the people the server says may use it, asks for the step-up
   when the server answers STEP_UP_REQUIRED, and saves the file. Phase 3c-1c: an export refused for secret-looking values (EXPORT_FLAGGED) and
   a file that stopped at the row limit are explained in a dialog the person closes. */
import { useEffect, useSyncExternalStore } from "react";
import type { DTExport } from "@/components/ui";
import { apiMessage } from "@/components/kit/serverRequests";
import { askStepUp } from "@/components/kit/StepUpPrompt";
import { useLayer, LayerFoot, type LayerApi } from "@/hooks/useLayer";
import { useApp } from "@/lib/store";
import { EXPORT_ROW_LIMIT, exportCutText } from "@/lib/exportPolicy";
import { EXPORT_FLAGGED } from "@/lib/exportFlags";
import { Chip } from "@/components/ui";
import { ApiError } from "@/services/http";
import { exportAccess, exportAccessDue, exportTable, loadExportAccess } from "@/services/exports";
/** The step-up prompt moved to StepUpPrompt.tsx (WS1: delegation uses it too); kept here for the screens that import it from the export. */
export { askStepUp };

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The Export action for a table showing `dataset`, or null when this person may not export it. `extra` adds the filters a page keeps
 *  outside the table (the risk register's); `mine` says which rows are the person's own (the risk register's "Only mine", demonstration);
 *  `prep` turns the table's rows into the dataset's rows where they differ (demonstration only: the server builds its own from the list). */
export function useTableExport(dataset: string, opts: { extra?: () => Record<string, string>; q?: () => string; mine?: (r: any) => boolean; prep?: (rows: readonly any[]) => any[] } = {}): DTExport<any> | null {
  const L = useLayer();
  const key = useApp((s) => `${s.role}|${s.company?.ref ?? ""}|${s.who ?? ""}`);
  const st = useSyncExternalStore(exportAccess.subscribe, exportAccess.get, exportAccess.get);
  useEffect(() => { if (exportAccessDue(st, key)) void loadExportAccess().catch(() => undefined); }, [key, st]); // a failure is not retried in a loop
  if (st.key !== key || !st.access?.datasets[dataset]?.allowed) return null;
  return {
    run: async (filter, rows) => {
      try {
        const f = { ...filter, ...(opts.q ? { q: opts.q().trim() } : {}), filters: { ...(filter.filters ?? {}), ...(opts.extra?.() ?? {}) } };
        const r = await exportTable(dataset, f, opts.prep ? opts.prep(rows) : rows, (purpose) => askStepUp(L, purpose), opts.mine);
        if (r?.truncated) showExportOutcome(L, "cut", exportCutText(r.limit ?? EXPORT_ROW_LIMIT), r.fileName); // phase 3c-1c: stays until read
        else if (r) L.toast(r.rows === null ? `Exported (${r.fileName})` : `Exported ${r.rows} row${r.rows === 1 ? "" : "s"} (${r.fileName})`);
      } catch (e) {
        if (e instanceof ApiError && e.code === EXPORT_FLAGGED) showExportOutcome(L, "flagged", e.message); // phase 3c-1c: the count and where, never a value
        else L.toast(apiMessage(e, "The export could not be made. Try again."), false);
      }
    },
  };
}

/** Phase 3c-1c: what the person must read after an export, in a dialog that stays until closed: an export refused because it held
 *  secret-looking values (sent to a company admin's review), or a file that stopped at the store's row limit. Status: icon and word. */
export function showExportOutcome(L: LayerApi, kind: "flagged" | "cut", text: string, fileName?: string) {
  L.openModal(kind === "flagged" ? "Export refused" : "Export cut short", (close) => (
    <div data-testid={kind === "flagged" ? "export-flagged" : "export-cut"}>
      <p style={{ margin: "0 0 10px" }}>{kind === "flagged" ? <Chip cls="bad" icon="x">Refused: secret-looking values</Chip> : <Chip cls="warn" icon="alert">Warning: cut at the row limit</Chip>}</p>
      <p role="alert" style={{ margin: 0, lineHeight: 1.5 }}>{text}</p>
      {fileName ? <p className="field help" style={{ margin: "8px 0 0" }}>Saved as {fileName}, with the rows up to the limit.</p> : null}
      <LayerFoot><button type="button" className="btn btn-primary" data-focus onClick={close}>OK</button></LayerFoot>
    </div>
  ));
}
