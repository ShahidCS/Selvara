import Link from "next/link";
import { useEffect, useState } from "react";
import { SeverityBars, StatusChip } from "@/components/ui";
import type { LinkedIncident } from "@/lib/incidentApi";
import type { LinkKind } from "@/lib/incidents";
import { API_ON } from "@/lib/rbac";
import { useApp, useData } from "@/lib/store";
import { incidentsOf } from "@/services/incidents";

/** The incidents linked to a record, on its page. Only those the person sees are listed, and without any the card is not there at all: that an incident
 *  exists is not said to somebody who does not see it. */
export function LinkedIncidents({ kind, id, name }: { kind: LinkKind; id: string; /** a demonstration vendor has no id of its own until its module was opened, so an incident may name it by its name */ name?: string }) {
  const v = useData(); const role = useApp((s) => s.role); const key = `${kind}|${id}|${role}`; const [got, setGot] = useState<{ key: string; list: LinkedIncident[] } | null>(null);
  // a failed answer shows nothing: this card is a pointer to another page, not part of the record
  useEffect(() => { let on = true; if (!id) return;
    void Promise.all([incidentsOf(kind, id), !API_ON && name && name !== id ? incidentsOf(kind, name) : []]).then(([a, b]) => { if (on) setGot({ key, list: [...a, ...b.filter((x) => !a.some((y) => y.id === x.id))] }); }, () => undefined);
    return () => { on = false; }; }, [kind, id, name, key, v]);
  const list = got?.key === key ? got.list : []; if (!list.length) return null;
  return (
    <section className="card" data-testid="linked-incidents"><div className="c-head"><h2>Linked incidents</h2></div><div className="c-body flush">
      <ul className="inc-rows" aria-label="Linked incidents">{list.map((x) => (
        <li key={x.id} style={{ flexWrap: "wrap" }}><span className="inc-rows-t" style={{ flexBasis: 160 }}><Link href={x.path}>{x.title}</Link><span className="cell-sub">{x.id}</span></span>{x.severity ? <SeverityBars level={x.severity} /> : null}<StatusChip s={x.status} /></li>))}</ul>
    </div></section>
  );
}
