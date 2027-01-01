import { Icon } from "@/components/ui";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { downloadText } from "@/lib/format";
import { safeFileName } from "@/lib/security";
import * as svc from "@/services/audits";
import { attempt } from "./util";

/** Downloads a risk register snapshot shared with the engagement (production). The server decides who may read it; the button says so. */
export function SnapshotDownload({ L, auditId, id }: { L: LayerApi; auditId: string; id: string }) {
  const why = svc.whyCannotReadSnapshot();
  return <button className="btn btn-ghost sm" aria-label={`Download ${id}`} disabled={!!why} title={why || undefined} onClick={() => attempt(L, async () => { downloadText(safeFileName(`${id}.json`), await svc.sharedSnapshot(auditId, id)); })}><Icon name="download" />Download</button>;
}
