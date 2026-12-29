import { useEffect } from "react";
import { Chip, DataTable, Empty, Icon, Page, StatusChip, type DTColumn, RowActions, IconAction } from "@/components/ui";
import { bumpData, useApp, useData, useModState } from "@/lib/store";
import { useLayer } from "@/hooks/useLayer";
import { wsLog } from "@/lib/audit";
import { logSafeUrl } from "@/lib/security";
import { scheduleLabel, TEST_AGE_NOTE } from "@/lib/customTests";
import * as svc from "@/features/api/services/api";
import { ApprovalsPanel, attempt } from "@/components/kit/sodKit";
import { useGo, useRoute } from "@/lib/route";
import { RevealKeyModal, RevealSecretModal, RevokeKeyForm } from "./ApiModals";
import { API_ON } from "@/lib/rbac";
import { askReason } from "@/components/kit/ReasonDialog";
import { NewKeyPage, NewTestPage, NewWebhookPage, TestScopeNote } from "./ApiForms";
import { useTableExport } from "@/components/kit/TableExport";

const TABS: [string, string][] = [["Keys", "API keys"], ["Hooks", "Webhooks"], ["Tests", "Custom tests"], ["Stream", "Event stream"]];

/** `/ws/api` is the tabbed register; `/new-key`, `/new-webhook` and `/new-test` are form pages. */
export default function ApiModule() {
  const { param } = useRoute();
  if (param === "new-key") return <NewKeyPage />;
  if (param === "new-webhook") return <NewWebhookPage />;
  if (param === "new-test") return <NewTestPage />;
  return <ApiTabs />;
}

type Key = svc.ApiKey; type Hook = svc.Webhook; type Test = svc.CustomTest; type Ev = svc.ApiEvent;

function ApiTabs() {
  const v = useData(); useEffect(() => { if (svc.endFormerAdminKeys()) bumpData(); }, [v]); // demonstration only
  const L = useLayer(); const go = useGo();
  const manage = svc.apiCanManage(useApp((s) => s.role));
  const exportKeys = useTableExport("api-keys"); const exportHooks = useTableExport("webhooks"); // phase 3c-1: never a key, prefix, secret or endpoint path
  const [t, setT] = useModState<string>("api.tab", "Keys");
  const tab = TABS.some((x) => x[0] === t) ? t : "Keys";
  const fail = (m: string) => L.toast(m, false);

  const hookTest = (id: string) => attempt(L, async () => {
    const w = await svc.testWebhook(id); if (!w) return fail("Webhook not found");
    if ("status" in w && !("url" in w)) { L.toast(w.status >= 200 && w.status < 300 ? `Test event delivered · ${w.status} in ${w.ms}ms` : `Test event not delivered: ${w.error || `HTTP ${w.status}`}`, w.status >= 200 && w.status < 300); return; }
    wsLog("webhook.tested", logSafeUrl((w as svc.Webhook).url), "System"); L.toast("Test event sent · 200 OK");
  });
  const hookToggle = (id: string) => attempt(L, async () => { const w = await svc.toggleWebhook(id); if (!w) return fail("Webhook not found"); wsLog("webhook." + (w.status === "Active" ? "resumed" : "paused"), logSafeUrl(w.url), "System"); });
  // Both modes confirm first; demo mode writes the same audit entry as before, after the confirmation.
  const hookDelete = (id: string) => askReason(L, { title: "Delete webhook?", label: "", intro: "Nothing more is delivered to this endpoint. A pending approval is withdrawn.", confirm: "Delete webhook", danger: true, run: async () => {
    const w = await svc.deleteWebhook(id);
    if (!API_ON) { if (!w) throw new Error("Webhook not found"); wsLog("webhook.deleted", logSafeUrl(w.url), "System"); }
    return "Webhook deleted";
  } });
  const testRun = (id: string) => attempt(L, async () => { const x = await svc.runTest(id); if (!x) return fail("Test not found"); wsLog("customtest.run", x.name + ": " + x.result, "Control"); L.toast(x.name + " → " + x.result); });
  const testDelete = (id: string) => askReason(L, { title: "Delete custom test?", label: "", intro: "The test and its result are removed. Events for its target are still recorded.", confirm: "Delete test", danger: true, run: async () => {
    const x = await svc.deleteTest(id);
    if (!API_ON) { if (!x) throw new Error("Test not found"); wsLog("customtest.deleted", x.name, "Control"); }
    return "Custom test deleted";
  } });
  const push = () => attempt(L, async () => { const s = await svc.pushTestEvent(); wsLog("api.event.pushed", s[0] + " " + s[1], "System"); L.toast("Event pushed · 200 OK"); });

  const keyCols: DTColumn<Key>[] = [
    { key: "label", header: "Label", value: (k) => k.label, locked: true, render: (k) => <span className="strong">{k.label}</span> },
    { key: "prefix", header: "Prefix", value: (k) => k.prefix, render: (k) => <span className="num">{k.prefix}</span> },
    { key: "scope", header: "Scope", value: (k) => k.scope, render: (k) => k.scope },
    { key: "created", header: "Created", value: (k) => k.created, render: (k) => k.created },
    { key: "last", header: "Last used", value: (k) => k.lastUsed, render: (k) => <span style={{ color: "var(--muted)" }}>{k.lastUsed}</span> },
    { key: "uses", header: "Calls", align: "end", value: (k) => k.uses ?? 0, emptyWhen: (k) => !k.uses, render: (k) => <span className="num">{k.uses ?? 0}</span> },
    ...(API_ON ? [{ key: "expires", header: "Expires", value: (k: Key) => k.expires || "", render: (k: Key) => <span style={{ color: "var(--muted)" }}>{k.expires}</span> }] : []),
    { key: "status", header: "Status", value: (k) => k.status, render: (k) => (k.status === "Active" ? <Chip cls="ok" icon="check">Active</Chip> : k.status === "Pending approval" ? <Chip cls="warn" icon="clock">Pending approval</Chip> : k.status === "Not approved" ? <Chip cls="neutral" icon="x">Not approved</Chip> : k.status === "Approved, not yet issued" ? <Chip cls="warn" icon="clock">Approved, not yet issued</Chip> : k.status === "Expired" ? <Chip cls="neutral" icon="clock">Expired</Chip> : <><Chip cls="bad" icon="x">Revoked</Chip>{k.endedWhy ? <span className="field help" style={{ display: "block", whiteSpace: "normal", minWidth: 200 }}>{k.endedWhy}</span> : null}</>) },
    { key: "act", header: "Actions", align: "end", locked: true, render: (k) => (manage ? (
      <RowActions of={k.label} actions={[
        svc.keyRevealable(k.id) && { label: "Show key once", icon: "access", primary: true, name: `Reveal key ${k.label} once`, run: () => L.openModal("Your new API key", (close) => <RevealKeyModal id={k.id} close={close} />) },
        svc.keyRevocable(k) && { label: "Revoke", icon: "x", name: `Revoke ${k.label}`, run: () => L.openModal("Revoke API key?", (close) => <RevokeKeyForm id={k.id} close={close} />) },
      ]} />
    ) : null) },
  ];
  const hookCols: DTColumn<Hook>[] = [
    { key: "url", header: "Endpoint", value: (w) => w.url, locked: true, render: (w) => <span className="num">{w.url}</span> },
    { key: "events", header: "Events", value: (w) => w.events.join(" "), render: (w) => <>{w.events.map((e) => <span key={e} className="tag num" style={{ margin: "1px 2px 1px 0" }}>{e}</span>)}</> },
    { key: "sig", header: "Signature", defaultHidden: true, value: () => "HMAC-SHA256", render: () => <span className="num" style={{ whiteSpace: "nowrap" }}>HMAC-SHA256</span> },
    { key: "last", header: "Last delivery", value: (w) => w.lastDelivery || "", render: (w) => <span style={{ color: "var(--muted)" }}>{w.lastDelivery || "—"}</span> },
    { key: "failures", header: "Failed in a row", align: "end", value: (w) => w.failures ?? 0, emptyWhen: (w) => !w.failures, render: (w) => (w.failures ? <span className="num" style={{ color: "var(--bad-ink)" }}>{w.failures}</span> : <span className="num">0</span>) },
    { key: "status", header: "Status", value: (w) => w.status, render: (w) => (w.status === "Active" ? <Chip cls="ok" icon="check">Active</Chip> : w.status === "Pending approval" ? <Chip cls="warn" icon="clock">Pending approval</Chip> : w.status === "Not approved" ? <Chip cls="neutral" icon="x">Not approved</Chip> : <Chip cls="neutral" icon="dot">Paused</Chip>) },
    { key: "act", header: "Actions", align: "end", locked: true, render: (w) => (manage ? (
      <RowActions of={`webhook ${w.url}`} actions={[
        w.secretRevealable && { label: "Show secret once", icon: "access", primary: true, name: `Show signing secret of ${w.url} once`, run: () => L.openModal("Webhook signing secret", (close) => <RevealSecretModal id={w.id} close={close} />) },
        { label: "Send test event", icon: "refresh", name: `Send test event to ${w.url}`, whyNot: (API_ON ? w.status !== "Active" : w.status !== "Active" && w.status !== "Paused") ? (w.status === "Paused" ? "Resume the webhook first" : "Needs approval from a second admin") : null, run: () => hookTest(w.id) },
        { label: w.status === "Active" ? "Pause" : "Resume", icon: w.status === "Active" ? "pause" : "play", name: `${w.status === "Active" ? "Pause" : "Resume"} webhook ${w.url}`, whyNot: w.status !== "Active" && w.status !== "Paused" ? "Needs approval from a second admin" : null, run: () => hookToggle(w.id) },
        { label: "Delete", icon: "trash", name: `Delete webhook ${w.url}`, run: () => hookDelete(w.id) },
      ]} />
    ) : null) },
  ];
  const testCols: DTColumn<Test>[] = [
    { key: "name", header: "Custom test", value: (x) => x.name, locked: true, render: (x) => <span className="strong">{x.name}</span> },
    { key: "target", header: "Target", value: (x) => x.target, render: (x) => x.target },
    { key: "sched", header: "Schedule", value: (x) => scheduleLabel(x.schedule), render: (x) => <span style={{ color: "var(--muted)" }}>{scheduleLabel(x.schedule)}</span> },
    { key: "last", header: "Last run", value: (x) => x.last, render: (x) => <span style={{ color: "var(--muted)" }}>{x.last}</span> },
    { key: "result", header: "Result", value: (x) => x.result, render: (x) => <StatusChip s={x.result} /> },
    { key: "act", header: "Actions", align: "end", locked: true, render: (x) => (manage ? (
      <RowActions of={x.name} actions={[
        { label: "Run now", icon: "refresh", name: `Run ${x.name} now`, run: () => testRun(x.id) },
        { label: "Delete", icon: "trash", name: `Delete ${x.name}`, run: () => testDelete(x.id) },
      ]} />
    ) : null) },
  ];
  const evCols: DTColumn<Ev>[] = [
    { key: "ev", header: "Event", value: (r) => r.ev, locked: true, render: (r) => <span className="num">{r.ev}</span> },
    { key: "res", header: "Resource", value: (r) => r.res, render: (r) => <span className="num">{r.res}</span> },
    ...(API_ON ? [{ key: "dir", header: "Direction", value: (r: Ev) => r.dir || "", render: (r: Ev) => (r.dir === "Out" ? "Delivered to webhook" : "Pushed to Selvara") }] : []),
    { key: "http", header: "HTTP", value: (r) => r.http, render: (r) => (/^2\d\d$/.test(r.http) ? <Chip cls="ok" icon="check">{r.http}</Chip> : <Chip cls="bad" icon="x">{r.http}</Chip>) },
    ...(API_ON ? [{ key: "detail", header: "Detail", value: (r: Ev) => r.detail || "", render: (r: Ev) => <span style={{ color: "var(--muted)", fontSize: "var(--type-caption-size)" }}>{r.detail}</span> }] : []),
    { key: "lat", header: "Latency", value: (r) => r.lat, render: (r) => <span className="num">{r.lat}</span> },
    { key: "when", header: "When", value: (r) => r.when, render: (r) => <span style={{ color: "var(--muted)" }}>{r.when}</span> },
  ];
  const acts = manage ? (
    tab === "Keys" ? <button className="btn btn-primary" data-tour="api-add" onClick={() => go("/ws/api/new-key")}><Icon name="plus" />New API key</button>
    : tab === "Hooks" ? <button className="btn btn-primary" data-tour="api-add" onClick={() => go("/ws/api/new-webhook")}><Icon name="plus" />Add webhook</button>
    : tab === "Tests" ? <button className="btn btn-primary" data-tour="api-add" onClick={() => go("/ws/api/new-test")}><Icon name="plus" />New custom test</button>
    : <IconAction icon="refresh" label="Push test event" tour="api-add" onClick={push} />
  ) : undefined;

  return (
    <Page mod="api" acts={acts}>
      <div className="card">
        <div className="c-head" style={{ padding: "0 8px" }}>
          <div className="tabs" role="tablist" data-tour="api-tabs">
            {TABS.map((x) => <button key={x[0]} className="tab" role="tab" aria-selected={tab === x[0]} onClick={() => setT(x[0])}>{x[1]}</button>)}
          </div>
        </div>
        <div className="c-body flush scroll" style={{ padding: 0 }} id="apiBody" data-tour="api-table">
          {tab === "Keys" || tab === "Hooks" ? <div className="empty:hidden" data-tour="api-approvals" style={{ padding: "12px 12px 0" }}><ApprovalsPanel prefix="api." title="API approvals (second admin)" /></div> : null}
          {tab === "Keys" ? (
            <DataTable<Key> id="api-keys" label="API keys" rows={svc.API.keys} rowKey={(k) => k.id} columns={keyCols} searchText={(k) => `${k.label} ${k.prefix} ${k.scope}`} export={exportKeys}
              tabs={["Active", "Pending approval", ...(API_ON ? ["Approved, not yet issued", "Expired"] : []), "Not approved", "Revoked"].map((st) => ({ key: st, label: st, match: (k: Key) => k.status === st }))} />
          ) : tab === "Hooks" ? (
            svc.API.hooks.length ? (
              <DataTable<Hook> id="webhooks" label="Webhooks" rows={svc.API.hooks} rowKey={(w) => w.id} columns={hookCols} searchText={(w) => `${w.url} ${w.events.join(" ")}`} export={exportHooks}
                tabs={["Active", "Paused", "Pending approval", "Not approved"].map((st) => ({ key: st, label: st, match: (w: Hook) => w.status === st }))} />
            ) : <Empty icon="ext" title="No webhooks">Add an endpoint to receive signed events.</Empty>
          ) : tab === "Tests" ? (
            <>
              <div style={{ padding: "10px 12px", fontSize: "var(--type-caption-size)", color: "var(--muted)" }}><TestScopeNote /> {TEST_AGE_NOTE}</div>
              <DataTable<Test> id="custom-tests" label="Custom tests" rows={svc.API.tests} rowKey={(x) => x.id} columns={testCols} searchText={(x) => `${x.name} ${x.target}`} />
            </>
          ) : (
            <>
              <div style={{ padding: "10px 12px", fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{API_ON ? <>Events your systems pushed to Selvara (<code>POST /api/v1/events</code> with a read/write key) and deliveries to your webhooks, newest first:</> : "Push API: private resources can be pushed to Selvara over the event stream for custom tests. Recent deliveries:"}</div>
              <DataTable<Ev> id="api-events" label="Event stream" rows={svc.API.events} rowKey={(r) => r.id ?? `${r.ev}|${r.res}|${r.when}`} columns={evCols} searchText={(r) => `${r.ev} ${r.res}`}
                emptyText="No events yet. Events appear here when your systems push to Selvara or a webhook is delivered." />
            </>
          )}
        </div>
      </div>
    </Page>
  );
}
