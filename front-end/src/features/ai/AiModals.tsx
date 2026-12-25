/* AI governance modals (source: aiRegister, aiEdit, aiClassify, aiAssign, aiGuard, aiEuClassify, aiFria, aiBias, aiOversight).
 * A modal replaces the drawer (one layer slot), so forms opened from the drawer take `reopen` and call it after saving, as the source did. */
import { useState } from "react";
import { LayerFoot, useLayer } from "@/components/shell/LayerProvider";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { BusyButton, Icon, SelectList } from "@/components/ui";
import { DATA } from "@/lib/data";
import { bumpData } from "@/lib/store";
import { AI_ANNEX_AREAS, AI_BIAS_STATUSES, AI_FRIA_STATUSES, AI_GUARDRAILS, AI_ROLES, AI_TIERS, aiFind, aiInit, aiLog } from "@/features/ai/lib/ai";
import * as svc from "@/features/ai/services/ai";
import { attempt } from "@/components/kit/sodKit";
import { API_ON } from "@/lib/rbac";
import { MemberSelect, useMembers } from "@/components/kit/MemberSelect";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Reopen = (() => void) | undefined;
export const gridStyle = (gap: number) => ({ display: "grid", gridTemplateColumns: "1fr 1fr", gap });
const Foot = ({ L, label, onSave, icon }: { L: LayerApi; label: string; onSave: () => unknown; icon?: string }) => (
  <LayerFoot><button className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button><BusyButton onClick={onSave}>{icon ? <Icon name={icon} /> : null}{label}</BusyButton></LayerFoot>
);
const NotFound = () => <p className="field help">AI system not found.</p>;

/** Wraps a service call: failures show the source toast, exceptions a generic one (ASVS 7.4.1). */
function useAct() {
  const L = useLayer();
  return (p: () => Promise<svc.Res<any>>, ok: (r: any) => void) => attempt(L, async () => { const r = await p(); if (!r.ok) { L.toast(r.msg, false); return; } ok(r); });
}

/* ---------- classify (tier). Defined in the source but no control calls it ---------- */
function ClassifyForm({ id }: { id: string }) {
  const L = useLayer(); const act = useAct(); const a = aiFind(id);
  const [t, setT] = useState(String(a?.tier ?? "High"));
  if (!a) return <NotFound />;
  const save = () => act(() => svc.setTier(id, t), (r) => { aiLog("ai.classified", a.name); L.closeLayer(); bumpData(); L.toast("Risk tier set to " + r.tier); });
  return (
    <>
      <div>
        <div className="field"><label htmlFor="aT">Risk tier (EU AI Act / ISO 42001)</label><SelectList className="select" id="aT" value={t} onChange={(e) => setT(e.target.value)}>{AI_TIERS.map((x) => <option key={x}>{x}</option>)}</SelectList></div>
        <p className="field help" style={{ marginTop: 10 }}>High-risk systems require an impact assessment and human oversight before approval.</p>
      </div>
      <Foot L={L} label="Save" onSave={save} />
    </>
  );
}
export function openClassify(L: LayerApi, id: string) { const a = aiFind(id); L.openModal(a ? "Risk-classify " + a.name : "AI system", () => <ClassifyForm id={id} />); }

/* ---------- assign owner ---------- */
function AssignForm({ id }: { id: string }) {
  const L = useLayer(); const act = useAct(); const a = aiFind(id);
  // source: every person whose name contains the owner's surname is `selected`; in a single select the last one wins
  const init = () => { const last = String(a?.owner || "").split(" ").pop() as string; const m = DATA.people.filter((p) => p.name.includes(last)); return (m.length ? m[m.length - 1] : DATA.people[0])?.name || ""; };
  const [o, setO] = useState(init); const members = useMembers(); const [oid, setOid] = useState(() => members.find((m) => m.name !== a?.owner)?.id ?? "");
  if (!a) return <NotFound />;
  const head = <p style={{ margin: "0 0 10px" }}><strong>{a.name}</strong>{a.owner ? ` is owned by ${a.owner}.` : " has no owner yet."}</p>;
  if (API_ON) return (
    <>
      {head}
      <MemberSelect id="aO" value={oid} onChange={setOid} />
      <Foot L={L} label="Save" onSave={() => act(() => svc.assignOwner(id, "", oid), () => { L.closeLayer(); bumpData(); L.toast("Owner assigned"); })} />
    </>
  );
  const save = () => act(() => svc.assignOwner(id, o), () => { aiLog("ai.owner.assigned", a.name); L.closeLayer(); bumpData(); L.toast("Owner assigned"); });
  return (
    <>
      {head}
      <div className="field"><label htmlFor="aO">Owner</label><SelectList className="select" id="aO" data-focus value={o} onChange={(e) => setO(e.target.value)}>{DATA.people.map((p) => <option key={p.id || p.name}>{p.name}</option>)}</SelectList></div>
      <Foot L={L} label="Save" onSave={save} />
    </>
  );
}
export function openAssign(L: LayerApi, id: string) { const a = aiFind(id); L.openModal(a ? "Assign owner" : "AI system", () => <AssignForm id={id} />); }

/* ---------- guardrail ---------- */
function GuardForm({ id, reopen }: { id: string; reopen: Reopen }) {
  const L = useLayer(); const act = useAct(); const a = aiFind(id);
  const [g, setG] = useState(String(a?.guardrail ?? AI_GUARDRAILS[0][0]));
  if (!a) return <NotFound />;
  const rule = (AI_GUARDRAILS.find((x) => x[0] === g) || AI_GUARDRAILS[0])[1];
  const save = () => act(() => svc.setGuardrail(id, g), (r) => { aiLog("ai.guardrail.change_requested", a.name + " → " + r.guardrail); L.closeLayer(); reopen?.(); bumpData(); L.toast("Guardrail change to " + r.guardrail + " requested; a second approver must confirm"); });
  return (
    <>
      <div>
        <p style={{ margin: "0 0 10px" }}><strong>{a.name}</strong>{a.guardrail ? ` is on the ${a.guardrail} guardrail tier.` : "."}</p>
        <div className="field"><label htmlFor="aG">Guardrail tier</label><SelectList className="select" id="aG" data-focus value={AI_GUARDRAILS.some((x) => x[0] === g) ? g : AI_GUARDRAILS[0][0]} onChange={(e) => setG(e.target.value)}>{AI_GUARDRAILS.map((x) => <option key={x[0]}>{x[0]}</option>)}</SelectList></div>
        <div id="aGrule" className="field help" style={{ marginTop: 4 }}>{rule}</div>
        <p className="field help" style={{ marginTop: 8 }}>A guardrail change takes effect only after a second admin or owner (not you, not the system owner) approves it.</p>
      </div>
      <Foot L={L} label="Request change" onSave={save} />
    </>
  );
}
export function openGuard(L: LayerApi, id: string, reopen?: Reopen) {
  const a = aiFind(id); if (!a) return;
  L.openModal("Request guardrail change", () => <GuardForm id={id} reopen={reopen} />);
}

/* ---------- EU AI Act classification ---------- */
function EuForm({ id, reopen }: { id: string; reopen: Reopen }) {
  const L = useLayer(); const act = useAct(); const a = aiFind(id);
  const [P, setP] = useState("no"); const [H, setH] = useState("no"); const [area, setArea] = useState(AI_ANNEX_AREAS[0]); const [role, setRole] = useState("Deployer"); const [T, setT] = useState("yes");
  if (!a) return <NotFound />;
  const save = () => act(() => svc.saveEuDraft(id, { prohibited: P === "yes", high: H === "yes", transparency: T === "yes", area, role }), () => {
    aiLog("ai.euact.drafted", a.name); L.closeLayer(); reopen?.(); bumpData(); L.toast("Draft classification saved — a second person must confirm");
  });
  const hint = (t: string) => <span style={{ color: "var(--muted)", fontWeight: 400 }}>{t}</span>;
  return (
    <>
      <div>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <p style={{ margin: 0 }}>For <strong>{a.name}</strong>.</p>
        <p className="field help" style={{ margin: 0 }}>Answer for this system. The result is a draft legal determination for a second person to confirm.</p>
        <div className="field"><label htmlFor="eqP">1. Does it use a prohibited practice? {hint("(Art. 5 — social scoring, manipulation, untargeted scraping, real-time remote biometric ID in public)")}</label><SelectList className="select" id="eqP" value={P} onChange={(e) => setP(e.target.value)}><option value="no">No</option><option value="yes">Yes</option></SelectList></div>
        <div className="field"><label htmlFor="eqH">2. Is it used in a high-risk area? {hint("(Annex III)")}</label><SelectList className="select" id="eqH" value={H} onChange={(e) => setH(e.target.value)}><option value="no">No</option><option value="yes">Yes</option></SelectList></div>
        {H === "yes" ? <div className="grid2" style={gridStyle(10)}>
          <div className="field"><label htmlFor="eqArea">Annex III area</label><SelectList className="select" id="eqArea" value={area} onChange={(e) => setArea(e.target.value)}>{AI_ANNEX_AREAS.map((x) => <option key={x}>{x}</option>)}</SelectList></div>
          <div className="field"><label htmlFor="eqRole">Our role</label><SelectList className="select" id="eqRole" value={role} onChange={(e) => setRole(e.target.value)}>{AI_ROLES.map((x) => <option key={x}>{x}</option>)}</SelectList></div>
        </div> : null}
        <div className="field"><label htmlFor="eqT">3. Does it interact with people or generate content? {hint("(Art. 50 transparency)")}</label><SelectList className="select" id="eqT" value={T} onChange={(e) => setT(e.target.value)}><option value="yes">Yes</option><option value="no">No</option></SelectList></div>
        </div>
      </div>
      <Foot L={L} label="Save draft classification" onSave={save} />
    </>
  );
}
export function openEuClassify(L: LayerApi, id: string, reopen?: Reopen) {
  const a = aiFind(id); if (!a) return;
  aiInit(a);
  L.openModal("Classify under the EU AI Act", () => <EuForm id={id} reopen={reopen} />);
}

/* ---------- impact assessment ---------- */
function FriaForm({ id, reopen }: { id: string; reopen: Reopen }) {
  const L = useLayer(); const act = useAct(); const a = aiFind(id); const f = (a && a.fria) || {};
  const [st, setSt] = useState(String(f.status ?? AI_FRIA_STATUSES[0])); const [sum, setSum] = useState(String(f.summary ?? ""));
  if (!a) return <NotFound />;
  const save = () => act(() => svc.saveFria(id, { status: st, summary: sum }), () => { aiLog("ai.impact_assessment.recorded", a.name); L.closeLayer(); reopen?.(); bumpData(); L.toast("Impact assessment saved as draft"); });
  return (
    <>
      <div>
        <p style={{ margin: "0 0 10px" }}>For <strong>{a.name}</strong>.</p>
        <div className="field" style={{ marginBottom: 12 }}><label htmlFor="aFs">Status</label><SelectList className="select" id="aFs" value={AI_FRIA_STATUSES.includes(st) ? st : AI_FRIA_STATUSES[0]} onChange={(e) => setSt(e.target.value)}>{AI_FRIA_STATUSES.map((s) => <option key={s}>{s}</option>)}</SelectList></div>
        <div className="field"><label htmlFor="aFsum">{st === "Not required" ? "Why it is not required" : "Summary of findings"}</label><textarea className="input" id="aFsum" rows={3} maxLength={2000} style={{ resize: "vertical" }} value={sum} onChange={(e) => setSum(e.target.value)} /></div>
        <p className="field help">Draft, needs human review before reliance. It can be submitted once it is Complete, or Not required with a reason for a system that is not high-risk.</p>
      </div>
      <Foot L={L} label="Save" onSave={save} />
    </>
  );
}
export function openFria(L: LayerApi, id: string, reopen?: Reopen) {
  const a = aiFind(id); if (!a) return;
  aiInit(a);
  L.openModal("Record impact assessment", () => <FriaForm id={id} reopen={reopen} />);
}

/* ---------- bias test ---------- */
function BiasForm({ id, reopen }: { id: string; reopen: Reopen }) {
  const L = useLayer(); const act = useAct(); const a = aiFind(id); const b = (a && a.bias) || {};
  const [st, setSt] = useState(String(b.status ?? AI_BIAS_STATUSES[0])); const [n, setN] = useState(String(b.result ?? ""));
  if (!a) return <NotFound />;
  const save = () => act(() => svc.saveBias(id, { status: st, notes: n }), () => { aiLog("ai.bias_test.logged", a.name); L.closeLayer(); reopen?.(); bumpData(); L.toast("Bias / validation test logged (draft)"); });
  return (
    <>
      <div>
        <p style={{ margin: "0 0 10px" }}>For <strong>{a.name}</strong>.</p>
        <div className="field" style={{ marginBottom: 12 }}><label htmlFor="aBs">Result</label><SelectList className="select" id="aBs" value={AI_BIAS_STATUSES.includes(st) ? st : AI_BIAS_STATUSES[0]} onChange={(e) => setSt(e.target.value)}>{AI_BIAS_STATUSES.map((s) => <option key={s}>{s}</option>)}</SelectList></div>
        <div className="field"><label htmlFor="aBn">{st === "Not applicable" ? "Why it does not apply" : "Notes"}</label><textarea className="input" id="aBn" rows={3} maxLength={2000} style={{ resize: "vertical" }} value={n} onChange={(e) => setN(e.target.value)} /></div>
      </div>
      <Foot L={L} label="Save" onSave={save} />
    </>
  );
}
export function openBias(L: LayerApi, id: string, reopen?: Reopen) {
  const a = aiFind(id); if (!a) return;
  aiInit(a);
  L.openModal("Log bias / validation test", () => <BiasForm id={id} reopen={reopen} />);
}

/* ---------- oversight ---------- */
function OversightForm({ id, reopen }: { id: string; reopen: Reopen }) {
  const L = useLayer(); const act = useAct(); const a = aiFind(id);
  const [t, setT] = useState(((a && a.oversight) || []).join("\n"));
  if (!a) return <NotFound />;
  const save = () => act(() => svc.saveOversight(id, t), () => { aiLog("ai.oversight.updated", a.name); L.closeLayer(); reopen?.(); bumpData(); L.toast("Oversight measures updated"); });
  return (
    <>
      <p style={{ margin: "0 0 10px" }}>For <strong>{a.name}</strong>.</p>
      <div className="field"><label htmlFor="aOv">One measure per line</label><textarea className="input" id="aOv" rows={5} maxLength={9030} aria-describedby="aOv-h" style={{ resize: "vertical" }} value={t} onChange={(e) => setT(e.target.value)} />
        <p className="field help" id="aOv-h">Up to 30 measures, each up to 300 characters.</p></div>
      <Foot L={L} label="Save" onSave={save} />
    </>
  );
}
export function openOversight(L: LayerApi, id: string, reopen?: Reopen) {
  const a = aiFind(id); if (!a) return;
  aiInit(a);
  L.openModal("Edit oversight measures", () => <OversightForm id={id} reopen={reopen} />);
}
