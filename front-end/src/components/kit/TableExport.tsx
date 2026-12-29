/* WS3: the table's Export action (one per table, in its toolbar) and the step-up prompt for sensitive exports. The server decides who may export,
   the step-up and the rows (server/ws/exports.ts); this only shows the button to the people the server says may use it, asks for the step-up
   when the server answers STEP_UP_REQUIRED, and saves the file. An export refused for secret-looking values (EXPORT_FLAGGED, phase 3c-1c) or
   as too large for one file (EXPORT_TOO_LARGE, paging phase 2b: more than 25,000 rows or 4 MB; never cut short) is explained in a dialog the
   person closes. */
import { useEffect, useSyncExternalStore } from "react";
import type { DTExport } from "@/components/ui";
import { apiMessage } from "@/components/kit/serverRequests";
import { askStepUp } from "@/components/kit/StepUpPrompt";
import { useLayer, LayerFoot, type LayerApi } from "@/hooks/useLayer";
import { useApp } from "@/lib/store";
import { EXPORT_TOO_LARGE, STEP_UP_REQUIRED, exportPurpose } from "@/lib/exportPolicy";
import { DOCUMENT_PACKS, type DocumentAction, type ReportPack } from "@/lib/reportPacks";
import { downloadText } from "@/lib/format";
import { safeFileName } from "@/lib/security";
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
        if (r) L.toast(r.rows === null ? `Exported (${r.fileName})` : `Exported ${r.rows} row${r.rows === 1 ? "" : "s"} (${r.fileName})`);
      } catch (e) {
        if (e instanceof ApiError && e.code === EXPORT_FLAGGED) showExportOutcome(L, "flagged", e.message); // phase 3c-1c: the count and where, never a value
        else if (e instanceof ApiError && e.code === EXPORT_TOO_LARGE) showExportOutcome(L, "too-large", e.message); // paging phase 2b: the count, and how to narrow it
        else L.toast(apiMessage(e, "The export could not be made. Try again."), false);
      }
    },
  };
}

/** A report's download or schedule (lib/reportPacks.ts): asks the person to confirm when the server wants it, then tries once more with the
 *  token; a refusal for secret-looking values is explained in the same dialog as a table's. Null: cancelled or explained; any other refusal is
 *  thrown for the caller to show with its reason. */
export async function runPack<T>(L: LayerApi, pack: ReportPack, act: (token?: string) => Promise<T>): Promise<T | null> {
  try {
    try { return await act(); }
    catch (e) {
      if (!(e instanceof ApiError && e.code === STEP_UP_REQUIRED)) throw e;
      const token = await askStepUp(L, exportPurpose(pack.id)); return token ? await act(token) : null;
    }
  } catch (e) {
    if (e instanceof ApiError && e.code === EXPORT_FLAGGED) { showExportOutcome(L, "flagged", e.message); return null; }
    throw e;
  }
}

/** Saves a document of Controls or Frameworks (lib/reportPacks.ts DOCUMENT_PACKS): the confirmation and the refusals as `runPack`, then the file. */
export async function saveDocument(L: LayerApi, action: DocumentAction, make: (token?: string) => Promise<{ fileName: string; type: string; content: string }>, done: string): Promise<void> {
  try {
    const f = await runPack(L, DOCUMENT_PACKS[action], make); if (!f) return;
    const ok = downloadText(safeFileName(f.fileName, "export.txt"), f.content, f.type); L.toast(ok ? done : "Download not available in this view", ok);
  } catch (e) { L.toast(apiMessage(e, "The export could not be made. Try again."), false); }
}

/** What the person must read after a refused export, in a dialog that stays until closed: it held secret-looking values (sent to a company
 *  admin's review; phase 3c-1c), or it was too large for one file (paging phase 2b; no file was made). Status: icon and word. */
export function showExportOutcome(L: LayerApi, kind: "flagged" | "too-large", text: string) {
  L.openModal("Export refused", (close) => (
    <div data-testid={kind === "flagged" ? "export-flagged" : "export-too-large"}>
      <p style={{ margin: "0 0 10px" }}>{kind === "flagged" ? <Chip cls="bad" icon="x">Refused: secret-looking values</Chip> : <Chip cls="bad" icon="x">Refused: too large for one file</Chip>}</p>
      <p role="alert" style={{ margin: 0, lineHeight: "var(--type-body-md-lh)" }}>{text}</p>
      <LayerFoot><button type="button" className="btn btn-primary" data-focus onClick={close}>OK</button></LayerFoot>
    </div>
  ));
}
