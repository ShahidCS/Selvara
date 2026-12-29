import { adminLog } from "@/lib/adminAudit";
import { Chip, DataTable, Icon, IconAction, KpiStrip, KpiTile, Page, Ring, StatusChip, Table, type DTColumn, Person, RowActions } from "@/components/ui";
import { DATA } from "@/lib/data";
import { useApp, useData } from "@/lib/store";
import { hasRole } from "@/lib/sod";
import { wsLog } from "@/lib/audit";
import { useGo, useRoute } from "@/lib/route";
import { fwReadiness } from "@/lib/frameworks";
import { AI_DISCOVERY, AI_SHADOW, aiInit } from "@/features/ai/lib/ai";
import { useLayer } from "@/hooks/useLayer";
import * as svc from "@/features/ai/services/ai";
import { ApprovalsPanel } from "@/components/kit/sodKit";
import { askReason } from "@/components/kit/ReasonDialog";
import { API_ON } from "@/lib/rbac";
import { aiHighRisk, aiNeedsReview } from "@/lib/rulesWs";
import { AiDetail } from "./AiDetail";
import { AiEditPage, AiRegisterPage } from "./AiForms";
import { AiEuChip, AiFriaChip, AiGuardChip, AiReviewChip } from "./AiChips";
import { useTableExport } from "@/components/kit/TableExport";

/* eslint-disable @typescript-eslint/no-explicit-any */
type AiSys = any;

/** `/ws/ai` is the register; `/new` (optionally `/new/:shadowId`), `/:id` and `/:id/edit` are pages. */
export default function AiModule() {
  const { param, sub } = useRoute();
  if (param === "new") return <AiRegisterPage shadowId={sub} />;
  if (param && sub === "edit") return <AiEditPage key={param} id={param} />;
  if (param) return <AiDetail key={param} id={param} />;
  return <AiList />;
}

function AiList() {
  useData();
  const L = useLayer(); const go = useGo(); const exportAi = useTableExport("ai-systems"); // phase 3c-1
  const canReg = hasRole(useApp((s) => s.role), "admin", "owner", ...(API_ON ? [] : ["analyst"]));
  DATA.ai.forEach(aiInit);
  const live = DATA.ai.filter((a) => a.status !== "Archived");
  const euHigh = live.filter((a) => a.euClass === "High-risk" || a.euClass === "Prohibited").length;
  const unconf = live.filter((a) => a.euState && a.euState.state !== "Confirmed").length;
  const iso = fwReadiness("iso42001");
  const dismiss = (id: string, name: string) => API_ON ? askReason(L, { title: "Dismiss discovered AI", label: "Why it does not need registering", confirm: "Dismiss", run: async (reason) => { await svc.dismissShadow(id, reason); return name + " dismissed from the discovered list"; } }) : askReason(L, {
    title: "Dismiss discovered AI", label: "", confirm: "Dismiss", intro: <>Dismiss <strong>{name}</strong> from the discovered list? It will no longer appear for registration.</>,
    run: async () => {
      const ok = await svc.dismissShadow(id); if (!ok) return "It was already gone from the discovered list";
      wsLog("ai.shadow.dismissed", id, "AI governance"); adminLog("ai.shadow.dismissed", id, { categories: ["AI governance"] });
      return name + " dismissed from the discovered list";
    },
  });
  const open = (id: string) => go(`/ws/ai/${encodeURIComponent(id)}`);
  const cols: DTColumn<AiSys>[] = [
    { key: "name", header: "System / model", value: (a) => a.name, locked: true, render: (a) => <span className="strong">{a.name}</span> },
    { key: "model", header: "Model", value: (a) => a.model || "", render: (a) => a.model || <span style={{ color: "var(--muted)" }}>—</span> },
    // shown from the Columns menu, so the table keeps to about eight columns
    { key: "provider", header: "Provider", defaultHidden: true, value: (a) => a.provider || "", render: (a) => a.provider || <span style={{ color: "var(--muted)" }}>—</span> },
    { key: "surface", header: "Surface", value: (a) => a.surface, render: (a) => a.surface },
    { key: "eu", header: "EU AI Act", value: (a) => a.euClass || "Not classified", render: (a) => <><AiEuChip c={a.euClass} />{a.euState && a.euState.state === "Draft" ? <> <Chip cls="warn" icon="edit">Draft</Chip></> : null}</> },
    { key: "guard", header: "Guardrail", value: (a) => a.guardrail || "Controlled", render: (a) => <AiGuardChip g={a.guardrail} /> },
    { key: "status", header: "Status", value: (a) => a.status, render: (a) => <><StatusChip s={a.status} /> <AiReviewChip a={a} /></> },
    { key: "owner", header: "Owner", value: (a) => a.owner, render: (a) => <Person name={a.owner} /> },
    { key: "fria", header: "Impact assessment", value: (a) => a.fria?.status || "", render: (a) => <AiFriaChip f={a.fria} /> },
  ];
  const readiness: [string, string][] = [
    ["Systems with a confirmed class", (live.length - unconf) + " / " + live.length],
    ["Impact assessments approved", live.filter((a) => aiHighRisk(a) && a.fria?.review === "Approved" && a.fria.status === "Complete").length + " / " + live.filter(aiHighRisk).length],
    ["Approved systems that need a new review", String(live.filter((a) => aiNeedsReview(a)).length)],
    ["High-risk under a Restricted guardrail", live.filter((a) => a.tier === "High" && a.guardrail === "Restricted").length + " / " + euHigh],
  ];
  return (
    <Page mod="ai" acts={<button className="btn btn-primary" data-tour="ai-register" disabled={!canReg} title={canReg ? undefined : "Only admin, owner or analyst can register AI systems"} onClick={() => go("/ws/ai/new")}><Icon name="plus" />Register system</button>}>
      <div className="scroll" style={{ flex: "1 1 auto" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 14, paddingRight: 2 }}>
          <KpiStrip label="AI governance summary">
            <KpiTile label="Registered systems" value={live.length} caption="Not archived" />
            <KpiTile label="EU AI Act high-risk" value={euHigh} delta={euHigh ? { tone: "bad", text: "Obligations apply" } : { tone: "good", text: "None" }} caption="High-risk or prohibited" />
            <KpiTile label="Classifications to confirm" value={unconf} delta={unconf ? { tone: "watch", text: "Needs a second person" } : { tone: "good", text: "None" }} caption="Draft determinations" />
            <KpiTile label="Shadow AI found" value={AI_SHADOW.length} delta={AI_SHADOW.length ? { tone: "watch", text: "Unregistered" } : { tone: "good", text: "None" }} caption="Awaiting registration" />
          </KpiStrip>
          <details className="card" data-tour="ai-review" style={{ flex: "0 0 auto", boxShadow: "none", background: "var(--surface-2)", borderColor: "transparent" }}>
            <summary style={{ cursor: "pointer", padding: "10px 14px", fontSize: "var(--type-body-sm-size)", color: "var(--muted)", display: "flex", gap: 8, alignItems: "center" }}><Icon name="shieldcheck" aria-hidden="true" style={{ width: 16, height: 16, flex: "0 0 auto" }} />Classifications and assessments are drafts for qualified compliance and legal review. <span style={{ color: "var(--ink-2)", textDecoration: "underline" }}>How decisions are made</span></summary>
            <div style={{ padding: "0 14px 10px 38px", fontSize: "var(--type-body-sm-size)", color: "var(--ink-2)", lineHeight: "var(--type-body-sm-lh)" }}>Do not rely on a classification or assessment until that review is done. EU AI Act classifications must be confirmed by an admin or owner other than the drafter, impact assessments approved by someone other than the submitter, and guardrail changes and archiving approved by a second person. Registering a system does not approve it. Only the AI system owner, an admin or an owner can change a system or triage its signals; a system owner whose role cannot open AI governance edits its description and triages its signals from My Work.</div>
          </details>
          <div className="card" data-tour="ai-inventory"><div className="c-head"><h2>AI inventory</h2></div><div className="c-body flush" style={{ padding: 0 }}>
            <DataTable<AiSys> id="ai-inventory" label="AI inventory" export={exportAi} rows={DATA.ai} rowKey={(a) => a.id} columns={cols} searchText={(a) => `${a.id} ${a.name} ${a.model} ${a.provider} ${a.owner} ${a.surface}`}
              tabs={["Approved", "In review", "Archived"].map((st) => ({ key: st, label: st, match: (a: AiSys) => a.status === st }))}
              filters={[{ key: "eu", label: "EU AI Act", options: Array.from(new Set<string>(DATA.ai.map((a: AiSys) => String(a.euClass || "Not classified")))), get: (a: AiSys) => a.euClass || "Not classified" }, { key: "guard", label: "Guardrail", options: Array.from(new Set<string>(DATA.ai.map((a: AiSys) => String(a.guardrail || "Controlled")))), get: (a: AiSys) => a.guardrail || "Controlled" }]}
              onOpen={(a) => open(a.id)} />
          </div></div>
          <ApprovalsPanel prefix={["ai.guardrail", "ai.archive"]} title="AI governance approvals (four-eyes)" />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 14, alignItems: "start" }}>
            <div className="card"><div className="c-head"><h2>Discovery sources</h2></div><div className="c-body" style={{ padding: "12px 14px" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {AI_DISCOVERY.map((d) => (
                  <div key={d[0]} style={{ display: "flex", gap: 9 }}>
                    <span style={{ flex: "0 0 auto", width: 16, height: 16, color: "var(--accent)", marginTop: 1 }}><Icon name="search" /></span>
                    <div style={{ minWidth: 0 }}><div style={{ fontWeight: 600, fontSize: "var(--type-label-md-size)" }}>{d[0]}</div><div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{d[1]}</div></div>
                  </div>
                ))}
              </div>
              {API_ON ? <p className="field help" style={{ margin: "10px 0 0" }}>No discovery source is connected yet: they arrive with integrations. Register the AI your company uses with Register system. The AI Assistant registers itself when AI is turned on.</p> : null}
            </div></div>
            <div className="card" data-tour="ai-discovered"><div className="c-head"><h2>Discovered AI awaiting registration</h2>{AI_SHADOW.length ? <span className="tag" style={{ marginLeft: 6 }}>{AI_SHADOW.length}</span> : null}</div>
              <div className="c-body flush" style={{ padding: 0 }}>
                {AI_SHADOW.length ? (
                  <Table cols={[{ t: "AI found" }, { t: "Data" }, { t: "Risk" }, { t: "Found by" }, { t: "Where" }, { t: "" }]}>
                    {AI_SHADOW.map((s) => (
                      <tr key={s.id}>
                        <td className="strong" style={{ minWidth: 200 }}>{s.name}</td>
                        <td style={{ fontSize: "var(--type-caption-size)" }}>{s.data}</td><td style={{ fontSize: "var(--type-caption-size)" }}>{s.risk}</td>
                        <td style={{ fontSize: "var(--type-caption-size)" }}>{s.found}</td><td style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{s.where}</td>
                        {/* A3: two row actions fold into "More actions" */}
                        <td className="r"><RowActions of={s.name} actions={[
                          { label: "Register", icon: "plus", name: `Register ${s.name}`, whyNot: canReg ? null : "Your role cannot register AI systems", run: () => go(`/ws/ai/new/${encodeURIComponent(s.id)}`) },
                          { label: "Dismiss", icon: "x", name: `Dismiss ${s.name}`, whyNot: canReg ? null : "Your role cannot dismiss a finding", run: () => dismiss(s.id, s.name) },
                        ]} /></td>
                      </tr>
                    ))}
                  </Table>
                ) : <div className="empty" style={{ padding: 22 }}><div className="ei"><Icon name="check" /></div><h4>Nothing unregistered</h4></div>}
              </div>
            </div>
          </div>
          <div className="card" data-tour="ai-iso42001"><div className="c-head"><h2>ISO/IEC 42001 readiness</h2><span style={{ marginLeft: "auto" }}><IconAction sm icon="frameworks" label="Open framework" name="Open framework ISO/IEC 42001" onClick={() => go("/ws/frameworks")} /></span></div>
            <div className="c-body" style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap" }}>
              <Ring pct={iso} size={72} color="var(--accent)" />
              <div style={{ flex: "1 1 220px" }}>
                <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)", marginBottom: 8 }}>AI management system implemented</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, maxWidth: 420 }}>
                  {readiness.map((r) => <div key={r[0]} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: "var(--type-body-sm-size)" }}><span style={{ color: "var(--ink-2)" }}>{r[0]}</span><span className="strong num" style={{ whiteSpace: "nowrap" }}>{r[1]}</span></div>)}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Page>
  );
}
