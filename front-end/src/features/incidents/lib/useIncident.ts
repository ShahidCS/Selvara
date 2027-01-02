import { useCallback, useEffect, useState } from "react";
import type { IncidentAnswer, IncidentOp, OpAnswer, OpBodies } from "@/lib/incidentApi";
import { bumpData, useApp, useData } from "@/lib/store";
import { uiMessage } from "@/lib/grcSod";
import { changeIncident, openIncident } from "@/services/incidents";

/** One change from a page or a dialog: resolves once it is stored and the page asks for the record again. */
export type Run = <K extends IncidentOp>(op: K, body: OpBodies[K]) => Promise<OpAnswer<K>>;
export interface OpenedIncident { /** undefined: still loading; null: not found */ answer: IncidentAnswer | null | undefined; error: string; retry: () => void; run: Run }

/** One incident as the person reads it, asked again whenever the workspace's data changes. What is on screen stays while it is asked again. */
export function useIncident(id: string): OpenedIncident {
  const v = useData(); const role = useApp((s) => s.role); const key = `${id}|${role}`;
  const [got, setGot] = useState<{ key: string; answer: IncidentAnswer | null } | null>(null);
  const [failed, setFailed] = useState<{ key: string; text: string } | null>(null); const [tries, setTries] = useState(0);
  useEffect(() => {
    let on = true;
    openIncident(id).then(
      (answer) => { if (on) { setGot({ key, answer }); setFailed(null); } },
      (e) => { if (on) setFailed({ key, text: uiMessage(e) }); });
    return () => { on = false; };
  }, [id, key, v, tries]);
  const retry = useCallback(() => { setFailed(null); setTries((n) => n + 1); }, []);
  const run = useCallback<Run>(async (op, body) => { const a = await changeIncident(id, op, body); bumpData(); return a; }, [id]);
  const mine = got?.key === key ? got : null;
  return { answer: mine ? mine.answer : undefined, error: failed?.key === key ? failed.text : "", retry, run };
}
