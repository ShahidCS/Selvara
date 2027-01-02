import { useSyncExternalStore } from "react";
import { Empty, Page, Skeleton } from "@/components/ui";
import { API_ON } from "@/lib/rbac";
import { opensIncidents } from "@/lib/incidents";
import { useApp } from "@/lib/store";
import { openWorkspace, wsMeta } from "@/services/ws";

/** A page of the module while its data is not there: no permission, still loading, or not loaded. */
export function ListPage({ title }: { title: string }) {
  const role = useApp((s) => s.role); const error = useSyncExternalStore(wsMeta.subscribe, () => wsMeta.get().error, () => "");
  return (
    <Page title={title} back={{ href: "/ws/incidents", label: "Incidents" }}>
      {!opensIncidents(role) ? <Empty icon="lock" title="You cannot open this page">Only Company Admins and Process Owners open it.</Empty>
        : API_ON && error ? <Empty icon="alert" title="This page did not load" action={<button className="btn btn-primary" onClick={() => void openWorkspace()}>Try again</button>}>{error}</Empty>
          : <div className="card"><div className="c-body"><Skeleton rows={4} label={`Loading ${title.toLowerCase()}`} /></div></div>}
    </Page>
  );
}
