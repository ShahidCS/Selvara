import { Fragment, useState } from "react";
import { Chip, DonutChart, Empty, ExportMenu, Icon, KpiStrip, KpiTile, Page, ReqStatusPill, StatusChip, Table, type Segment, InfoTip, Select } from "@/components/ui";
import { ANNEXA, DATA, FRAMEWORK_REQS, annexCovered, controlsForFw } from "@/lib/data";
import { useModState, setModState } from "@/lib/store";
import {
  REQ_PAGE, REQ_ST, NOT_ASSESSED, fwAssessed, fwBand, fwBandLabel, fwBandOf, fwCanAdmin, fwEdits, fwGroupMap, fwGroupStat, fwReqControls, fwScore, fwSnoozed, reqStatus,
} from "@/lib/frameworks";
import { codeWidth, csvCell, downloadText } from "@/lib/format";
import { uiMessage } from "@/lib/grcSod";
import * as fw from "./services/frameworks";
import { useLayer } from "@/hooks/useLayer";
import { useGo } from "@/lib/route";
import { useOpenControl } from "@/features/controls";
import { inAuditorScope } from "@/services/audits";
import { When } from "@/components/ui";
import { RecordTabs, openActivity, useCanSeeActivity } from "@/components/kit/ActivityPanel";
import { stampsOf } from "@/services/activity";
import { API_ON } from "@/lib/rbac";
import { openRequestEvidence } from "@/components/kit/EvidenceRequestForm";
import { whyCannotRequest } from "@/services/evidenceRequests";
import { useTableExport } from "@/components/kit/TableExport";

/** The "Next audit" figure is a date when the framework's milestone text has one; the full text goes in the caption. */
const auditDate = (s?: string) => (s ? (/\b\d{1,2} [A-Z][a-z]{2} \d{4}\b/.exec(s)?.[0] ?? /\b(19|20)\d{2}\b/.exec(s)?.[0] ?? null) : null);
const REQ_TONE: Record<string, Segment["tone"]> = { Met: "ok", "Partially met": "warn", "Not met": "bad", "Not assessed": "muted", "Not applicable": "ink" };

/** A framework as a page (`/ws/frameworks/:id`): readiness, requirement mix, groups and requirements with mapping and applicability edits. */
export function FwDetail({ fwId }: { fwId: string }) {
  const L = useLayer(); const go = useGo();
  const f = DATA.frameworks.find((x) => x.id === fwId && inAuditorScope("frameworks", x.id)); // outside an auditor's scope it does not exist for them
  const [, setCtrlQ] = useModState("controls.q", ""); void setCtrlQ;
  const [reqF, setReqF] = useModState("fw.reqf", "all");
  const [rq, setRq] = useModState("fw.rq", "");
  const [grp, setGrp] = useModState<string | null>("fw.grp", null);
  const [limit, setLimit] = useModState("fw.limit", REQ_PAGE);
  const back = { href: "/ws/frameworks", label: "Frameworks" };
  // phase 3c-1: this framework's requirements, as the pane shows them (status tab, search, group), built by the server from the lists the person sees
  const exportReqs = useTableExport("framework-requirements");
  if (!f) return <Page title="Framework not found" back={back}><Empty icon="frameworks" title="No such framework">There is no framework with the ID &ldquo;{fwId}&rdquo; in the library.</Empty></Page>;
  const cat = FRAMEWORK_REQS[f.id]; const sc = cat ? fwScore(f.id) : null; const p = sc ? sc.pct : f.pct; const ok = fwAssessed(f.id);
  const ctrls = controlsForFw(f.id).filter((c) => inAuditorScope("controls", c.id));
  const passing = ctrls.filter((c) => c.status === "Pass").length, needs = ctrls.filter((c) => c.status !== "Pass").length;
  const gm = fwGroupMap(f.id);

  const gapExport = async () => {
    const head = ["Framework", "Requirement ID", "Requirement title", "Group", "Status", "Mapped controls", "Not applicable reason"];
    const body = cat.r.filter((r) => reqStatus(f.id, r[0]) !== "Met").map((r) => {
      const st = reqStatus(f.id, r[0]); const na = fwEdits.get().NA[f.id]?.[r[0]];
      return [f.name, r[0], r[1], (r[2] ? r[2] + " " : "") + (gm[r[2]] || ""), st, fwReqControls(f.id, r[0]).filter((c) => inAuditorScope("controls", c.id)).map((c) => c.id + " (" + c.status + ")").join("; "), na ? na.reason : ""];
    });
    const csv = [head].concat(body).map((r) => r.map(csvCell).join(",")).join("\r\n");
    // the export permission is checked and the audit entry written first: a refusal means no file is made
    try { await fw.logGapExport(f.id, f.name, body.length); } catch (e) { L.toast(uiMessage(e), false); return; }
    if (!downloadText("gap-assessment-" + f.id + ".csv", csv, "text/csv;charset=utf-8")) { L.toast("Download not available in this view", false); return; }
    L.toast("Gap assessment exported (" + body.length + " row" + (body.length !== 1 ? "s" : "") + ")");
  };
  const reqRows = () => (cat ? cat.r.map((r) => {
    const na = fwEdits.get().NA[f.id]?.[r[0]];
    return { fw: f.id, fwName: f.name, ref: r[0], title: r[1], group: r[2] ?? "", groupName: [r[2], gm[r[2] ?? ""]].filter(Boolean).join(" "), guidance: r[3] ?? "", status: reqStatus(f.id, r[0]),
      controls: fwReqControls(f.id, r[0]).filter((c) => inAuditorScope("controls", c.id)).map((c) => `${c.id} (${c.status})`).join("; "), naReason: na ? na.reason : "" };
  }) : []);
  const exportRequirements = () => exportReqs?.run({ tab: reqF !== "all" ? reqF : null, q: rq.trim(), filters: { fw: f.id, ...(grp ? { group: grp } : {}) } }, reqRows());
  const viewInControls = () => { setModState("controls.fw", f.id); setModState("controls.status", "All"); setModState("controls.q", ""); setModState("controls.page", 1); go("/ws/controls"); };

  return (
    <Page title={f.name} rid={f.id} back={back} acts={<>
      <Chip cls={fwSnoozed(f.id) ? "neutral" : "ok"}>{fwSnoozed(f.id) ? "Snoozed" : "Active"}</Chip>
      {/* both documents need the company's export permission for Frameworks: without it neither is offered, and the server refuses */}
      {cat && exportReqs ? <ExportMenu of={f.name} items={[{ label: "Gap assessment", note: "Requirements not yet met, with their mapped controls", format: "CSV", run: gapExport }, { label: "Requirements", note: "Every requirement shown, with its status", format: "CSV", run: exportRequirements }]} /> : null}
      <button className="btn btn-secondary" onClick={viewInControls}>View in controls</button>
    </>}>
      <RecordTabs kind="fw" id={f.id} stamps={stampsOf("fw", f as { id: string; _stamps?: unknown }, API_ON)}>
      <div className="scroll rec-scroll" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <KpiStrip label="Framework summary">
        <KpiTile label="Readiness" value={ok ? p + "%" : "—"} delta={ok ? { tone: fwBandOf(p).kpi, text: fwBandLabel(p), icon: fwBandOf(p).icon } : undefined} caption={!ok ? `Not assessed: none of ${sc ? sc.total : 0} requirements assessed yet` : sc ? `${sc.impl} of ${sc.total} applicable requirements met` : undefined} />
        <KpiTile label="Mapped controls" value={ctrls.length} caption={`${passing} passing, ${needs} need evidence`} />
        <KpiTile label="Open gaps" value={sc ? sc.cnt["Not met"] + sc.cnt["Not assessed"] : f.gaps} delta={(sc ? sc.cnt["Not met"] + sc.cnt["Not assessed"] : f.gaps) ? { tone: "watch", text: "To close" } : { tone: "good", text: "None" }} caption={sc ? `${sc.cnt["Not met"]} not met, ${sc.cnt["Not assessed"]} not assessed` : "Requirements to close"} />
        <KpiTile label="Next audit" value={auditDate(f.audit) ?? "Not set"} caption={f.audit || "No audit milestone recorded"} />
      </KpiStrip>
      {/* Source and requirement status side by side; one above the other when the page is narrow */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 22rem), 1fr))", gap: 14, alignItems: "stretch" }}>
      <section className="card" aria-labelledby="fwSrcH"><div className="c-head"><h2 id="fwSrcH">Source</h2></div><div className="c-body stack">
        <dl className="meta-grid lstart">
          {f.title ? <><dt>Full name</dt><dd>{f.title}</dd></> : null}
          <dt>Type</dt><dd>{f.kind}</dd>
          <dt>Publisher</dt><dd>{f.publisher || "Not recorded"}</dd>
          <dt>Latest version</dt><dd>{f.version || "Not recorded"}</dd>
          <dt>Region</dt><dd>{f.region || "Not set"}</dd>
          {cat ? <><dt>Requirements modelled</dt><dd>{cat.r.length} in {cat.g.length} group{cat.g.length === 1 ? "" : "s"}</dd></> : null}
          <dt>Mapped controls</dt><dd>{ctrls.length}</dd>
          <dt>Audit</dt><dd>{f.audit || "Not scheduled"}</dd>
        </dl>
        {f.reqEdition ? <p className="banner warn" role="note" style={{ margin: 0, display: "flex", gap: 8, alignItems: "flex-start" }}><Icon name="alert" aria-hidden="true" /> <span><strong>Requirements reflect an earlier edition:</strong> {f.reqEdition}. Readiness here is measured against that text, not the latest version, until a qualified reviewer updates the requirements.</span></p> : null}
      </div></section>
      {sc ? (
        <section className="card" aria-labelledby="fwStH"><div className="c-head"><h2 id="fwStH">Requirement status</h2><div className="r"><InfoTip end label="How requirement status is scored">Each requirement is scored from the status of its mapped controls. Readiness counts met requirements out of those that apply, so &ldquo;Not applicable&rdquo; is left out of the percentage.</InfoTip></div></div>
          {/* the donut on the left and its statuses as rows on the right (the shared chart's own legend, laid out beside it) */}
          <div className="c-body fw-status" style={{ display: "flex", alignItems: "center" }}>
            <DonutChart hoverShare title="Requirements by status" segments={REQ_ST.map((k) => ({ label: k, value: sc.cnt[k], tone: REQ_TONE[k], hatch: k === "Not applicable" }))} center={ok ? p + "%" : "—"} centerSub={ok ? "ready" : NOT_ASSESSED.toLowerCase()} />
          </div></section>
      ) : null}
      </div>

      {cat && cat.r && cat.r.length ? (
        <div className="fwsplit">
          <section className="card"><div className="c-head"><h2>Groups</h2><div className="r"><span className="tag">{cat.g.length}</span></div></div>
            <div className="c-body flush scroll" id="fwGroups" style={{ maxHeight: 520 }}>
              <button type="button" className={`fwgrp ${grp ? "" : "on"}`} aria-pressed={!grp} onClick={() => { setGrp(null); setLimit(REQ_PAGE); }}>
                <span className="gl"><span>All groups</span><span className="gr">{cat.r.length}</span></span>
              </button>
              {cat.g.map((g) => {
                const st = fwGroupStat(f.id, g[0]); const q = st.tot ? Math.round((st.met / st.tot) * 100) : 0; const on = grp === g[0];
                return (
                  <button key={g[0] + g[1]} type="button" className={`fwgrp ${on ? "on" : ""}`} aria-pressed={on} onClick={() => { setGrp(g[0]); setLimit(REQ_PAGE); }}>
                    <span className="gl"><span>{g[0] ? g[0] + " " : ""}{g[1]}</span><span className="gr">{st.tot ? st.met + "/" + st.tot : "n/a"}{st.tot ? <span className="vh">, {fwBandLabel(q)}</span> : null}</span></span>
                    <span className="gbar" title={st.tot ? `${q}%, ${fwBandLabel(q)}` : undefined}><span style={{ width: `${q}%`, background: st.tot ? fwBand(q) : "var(--line-2)" }} /></span>
                  </button>
                );
              })}
            </div>
          </section>
          <ReqPane fwId={f.id} reqF={reqF} setReqF={setReqF} rq={rq} setRq={setRq} grp={grp} setGrp={setGrp} limit={limit} setLimit={setLimit} />
        </div>
      ) : null}

      {f.id === "iso27001" || f.id === "iso27002" ? <AnnexCard /> : null}
      </div>
      </RecordTabs>
    </Page>
  );
}

function AnnexCard() {
  const covered = annexCovered();
  return (
    <section className="card"><div className="c-head"><h2>ISO/IEC 27001:2022 Annex A catalogue</h2><div className="r"><span className="tag">{ANNEXA.length}</span></div></div>
      <div className="c-body">
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>{["Organizational", "People", "Physical", "Technological"].map((th) => <span key={th} className="tag">{th}: {ANNEXA.filter((a) => a.theme === th).length}</span>)}</div>
        <div className="scroll" style={{ maxHeight: 260, border: "1px solid var(--line)", borderRadius: 8 }}>
          <Table cols={[{ t: "Ref" }, { t: "Control" }, { t: "Coverage" }]}>
            {ANNEXA.map((a) => <tr key={a.id}><td className="strong num">{a.id}</td><td>{a.title}</td><td>{covered.has(a.id) ? <Chip cls="neutral" icon="controls">Mapped</Chip> : <Chip cls="neutral" icon="dot">Not mapped</Chip>}</td></tr>)}
          </Table>
        </div>
      </div>
    </section>
  );
}

interface PaneProps { fwId: string; reqF: string; setReqF: (v: string) => void; rq: string; setRq: (v: string) => void; grp: string | null; setGrp: (v: string | null) => void; limit: number; setLimit: (v: number | ((p: number) => number)) => void }
function ReqPane({ fwId, reqF, setReqF, rq, setRq, grp, setGrp, limit, setLimit }: PaneProps) {
  const cat = FRAMEWORK_REQS[fwId]; const gm = fwGroupMap(fwId); const admin = fwCanAdmin();
  const base0 = cat.r.filter((r) => !grp || r[2] === grp);
  const cnt: Record<string, number> = {}; base0.forEach((r) => { const st = reqStatus(fwId, r[0]); cnt[st] = (cnt[st] || 0) + 1; });
  const chips: [string, string, number][] = [["all", "All", base0.length], ...REQ_ST.map((k) => [k, k, cnt[k] || 0] as [string, string, number])];
  const q = (rq || "").trim().toLowerCase();
  const base = cat.r.filter((r) => (!grp || r[2] === grp) && (!q || (r[0] + " " + r[1] + " " + (r[3] || "")).toLowerCase().includes(q)));
  const list = reqF === "all" ? base : base.filter((r) => reqStatus(fwId, r[0]) === reqF);
  const page = list.slice(0, limit);
  return (
    <section className="card"><div className="c-head"><h2>Requirements</h2><div className="r" id="fwReqCount"><span className="tag">{list.length}{list.length !== cat.r.length ? " of " + cat.r.length : ""}</span></div></div>
      <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10, minHeight: 0 }}>
        <div id="fwChips" className="tabs" role="tablist" aria-label="Requirement status">
          {chips.map((c) => <button key={c[0]} type="button" className="tab" role="tab" aria-selected={reqF === c[0]} onClick={() => { setReqF(c[0]); setLimit(REQ_PAGE); }}>{c[1]} <span className="tag">{c[2]}</span></button>)}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}>
          <label className="field" style={{ flex: "1 1 220px", margin: 0 }}><span className="flab">Search requirements (id, title, guidance)</span>
            <input className="input" type="search" value={rq} onChange={(e) => { setRq(e.target.value); setLimit(REQ_PAGE); }} placeholder="Search…" /></label>
          <span id="fwGroupChip">{grp ? <button className="fchip on" onClick={() => { setGrp(null); setLimit(REQ_PAGE); }}>{grp + " " + (gm[grp] || "")} · Clear</button> : null}</span>
        </div>
        <div className="scroll" id="fwReqBody" style={{ flex: "1 1 auto", minHeight: 120, maxHeight: 520, overflow: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
          {!list.length ? (
            rq.trim() ? <Empty icon="search" title={`No requirements match “${rq.trim()}”`}>Check the spelling or search by ID{reqF !== "all" || grp ? ". The status and group filters also apply." : "."}</Empty>
              : <Empty icon="search" title="No requirements match">No requirements with this status or group.</Empty>
          ) : (
            <>
              {page.map((r) => <ReqRow key={r[0]} fwId={fwId} r={r} />)}
              {list.length > limit ? (
                <button className="btn btn-secondary sm" style={{ alignSelf: "flex-start" }} onClick={() => setLimit((l) => l + REQ_PAGE)}>Show {Math.min(REQ_PAGE, list.length - limit)} more ({list.length - limit} remaining)</button>
              ) : limit > REQ_PAGE && list.length > REQ_PAGE ? (
                <button className="btn btn-ghost sm" style={{ alignSelf: "flex-start" }} onClick={() => setLimit(REQ_PAGE)}>Show less</button>
              ) : null}
            </>
          )}
        </div>
        {admin ? null : <p className="field help" style={{ margin: 0 }}>Only a company admin or control owner can change requirement mappings or applicability.</p>}
      </div>
    </section>
  );
}

function ReqRow({ fwId, r }: { fwId: string; r: string[] }) {
  const id = r[0], title = r[1], gid = r[2], gu = r[3] || "";
  const openCtrl = useOpenControl();
  const [open, setOpen] = useModState<Record<string, boolean>>("fw.open", {});
  const [pick, setPick] = useModState<Record<string, string>>("fw.pick", {});
  const [nat, setNat] = useModState<Record<string, string>>("fw.nat", {});
  const [err, setErr] = useModState<Record<string, string>>("fw.err", {});
  const L = useLayer(); const history = useCanSeeActivity("fw-req");
  const st = reqStatus(fwId, id); const na = st === "Not applicable";
  const mc = fwReqControls(fwId, id).filter((c) => inAuditorScope("controls", c.id)); const isOpen = !!open[id]; const gm = fwGroupMap(fwId);
  const E = fwEdits.get(); const mod = E.MOD[fwId]?.[id]; const naRec = E.NA[fwId]?.[id];
  const meta = [gm[gid] ? gid + " " + gm[gid] : "", mc.length + " control" + (mc.length === 1 ? "" : "s"), mod ? "mapping edited" : ""].filter(Boolean).join(" · ");
  const setE = (k: string, v: string | null) => setErr((p) => { const n = { ...p }; if (v == null) delete n[k]; else n[k] = v; return n; });
  const toggle = () => setOpen((p) => { const n = { ...p }; if (n[id]) delete n[id]; else n[id] = true; return n; });

  const mapCtrl = (ctrlId: string) => {
    if (!fwCanAdmin()) return;
    const c = DATA.controls.find((x) => x.id === ctrlId); if (!c) return;
    fw.toggleRequirementControl(fwId, id, ctrlId).then((res) => {
      L.toast(res === "unmapped" ? ctrlId + " unmapped from " + id : ctrlId + " mapped to " + id);
      setPick((p) => { const n = { ...p }; delete n[id]; return n; }); setE(id, null);
    }).catch((e) => setE(id, uiMessage(e)));
  };
  const doMap = () => { const cid = pick[id]; if (!cid) { setE(id, "Choose a control first."); return; } mapCtrl(cid); };
  const toggleNA = () => {
    if (!fwCanAdmin()) return;
    if (na) { fw.makeApplicable(fwId, id).then(() => { L.toast(id + " back in scope"); setE(id, null); }).catch((e) => setE(id, uiMessage(e))); return; }
    fw.markNotApplicable(fwId, id, String(nat[id] || "")).then(() => {
      setNat((p) => { const n = { ...p }; delete n[id]; return n; }); setE(id, null); L.toast(id + " marked not applicable");
    }).catch((e) => setE(id, uiMessage(e)));
  };

  const admin = fwCanAdmin(); const picked = pick[id] || ""; const pickedMapped = !!picked && mc.some((c) => c.id === picked);
  return (
    <div className={`fwreq${isOpen ? " open" : ""}${na ? " na" : ""}`}>
      <button type="button" className="fwreq-head" aria-expanded={isOpen} onClick={toggle}>
        <span className="rh-main"><span className="rh-top"><span className="num strong" style={{ fontSize: "var(--type-caption-size)" }}>{id}</span> <span style={{ fontWeight: 500 }}>{title}</span></span><span className="rh-meta">{meta}</span></span>
        <ReqStatusPill st={st} /><Icon name="chevd" className="rh-chev" />
      </button>
      {isOpen ? (
        <div className="fwreq-body">
          <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--ink-2)" }}>{gu || "No guidance recorded."}</div>
          <div className="stack" style={{ gap: 6 }}>
            <span style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>Mapped controls ({mc.length})</span>
            {mc.length ? (
              <ul className="req-list ctrls" style={codeWidth(mc.map((c) => c.id))} aria-label={`Controls mapped to ${id}`}>
                {mc.map((c) => (
                  <li key={c.id}>
                    <button type="button" className="req-code num" onClick={() => openCtrl(c.id)} aria-label={`Open control ${c.id}`}>{c.id}</button>
                    <span className="req-title">{c.title}</span>
                    <StatusChip s={c.status} />
                    <span style={{ display: "inline-flex", gap: 4 }}>
                      {/* WS4: a mapped control that needs evidence can be asked for it, for this requirement */}
                      {c.status === "Needs evidence" && !whyCannotRequest() && inAuditorScope("controls", c.id) ? <button className="btn btn-ghost sm" style={{ minHeight: 28, padding: "0 8px" }} onClick={() => openRequestEvidence(L, { controlId: c.id, fw: fwId, ref: id, label: `${c.id} ${c.title}, for ${id}` })} aria-label={`Request evidence for ${c.id}`}>Request evidence</button> : null}
                      {admin ? <button className="btn btn-ghost sm" style={{ minHeight: 28, padding: "0 8px" }} onClick={() => mapCtrl(c.id)} aria-label={`Remove ${c.id} from ${id}`}>Remove</button> : null}
                    </span>
                  </li>
                ))}
              </ul>
            ) : <span style={{ fontSize: "var(--type-body-sm-size)", color: "var(--bad-ink)" }}>None — this requirement is not assessed until a control is mapped.</span>}
          </div>
          {mod ? <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--warn-ink)" }}>Mapping edited by {mod.by} on <When at={mod.date} />; draft until compliance review.</div> : null}
          {naRec ? <div style={{ background: "var(--surface-2)", borderRadius: 8, padding: "8px 12px", fontSize: "var(--type-body-sm-size)", color: "var(--ink-2)" }}>Not applicable: {naRec.reason} ({naRec.by}, <When at={naRec.date} />)</div> : null}
          {history || !whyCannotRequest() ? <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {history ? <button className="btn btn-ghost sm" onClick={() => openActivity(L, "fw-req", `${fwId}:${id}`, `${id} mappings`)} aria-label={`Activity of requirement ${id}`}><Icon name="log" />Activity</button> : null}
            {/* WS4, phase 4c: evidence for the requirement itself (an external auditor too, for their engagement's framework) */}
            {!whyCannotRequest() ? <button className="btn btn-ghost sm" onClick={() => openRequestEvidence(L, { fw: fwId, ref: id, label: `${id} ${title}` })} aria-label={`Request evidence for requirement ${id}`}><Icon name="evidence" />Request evidence</button> : null}
          </div> : null}
          {admin ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: "1px dashed var(--line-2)", paddingTop: 10, marginTop: 2 }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}>
                <label className="field" style={{ flex: "1 1 240px", margin: 0 }}><span className="flab">Add or remove a control mapping</span>
                  <Select value={picked} onChange={(e) => setPick((p) => ({ ...p, [id]: e.target.value }))}>
                    <option value="">Choose a control…</option>
                    {DATA.controls.map((c) => <option key={c.id} value={c.id}>{c.id} — {c.title}</option>)}
                  </Select></label>
                <button className="btn btn-primary sm" onClick={doMap}>{pickedMapped ? "Unmap " + picked : "Map control"}</button>
              </div>
              {na ? <button className="btn btn-secondary sm" style={{ alignSelf: "flex-start" }} onClick={toggleNA}>Make applicable again</button> : (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}>
                  <label className="field" style={{ flex: "1 1 240px", margin: 0 }}><span className="flab">Justification if not applicable (min 15 characters)</span>
                    <input className="input" type="text" value={nat[id] || ""} onChange={(e) => setNat((p) => ({ ...p, [id]: e.target.value }))} /></label>
                  <button className="btn btn-secondary sm" onClick={toggleNA}>Mark not applicable</button>
                </div>
              )}
              {err[id] ? <div role="alert" style={{ color: "var(--bad-ink)", fontSize: "var(--type-label-md-size)", fontWeight: 600, display: "flex", gap: 5, alignItems: "center" }}><Icon name="alert" style={{ flex: "0 0 auto" }} /><span>{err[id]}</span></div> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
void Fragment; void useState; void Empty;
