import { RECORD_TITLE_MAX, RISK_DESC_MAX, RISK_TREAT_ACCEPT_OUT, riskTreatLocked } from "@/lib/rulesWs";
/* Add-risk and add-action modals (source riskFormBody/riskRead/riskCreate/riskSave 2771-2783 and riskAddAction/riskDoAddAction 2708-2709). */
import { useState } from "react";
import { LayerFoot, useLayer } from "@/components/shell/LayerProvider";
import { wsLog } from "@/lib/audit";
import { Ib, Lb, RISK_CATS, RISK_NEW_TREATS } from "@/lib/risk";
import { API_ON } from "@/lib/rbac";
import { MemberSelect, myMemberId, useMembers } from "@/components/kit/MemberSelect";
import { bumpData, setModState } from "@/lib/store";
import { DATA } from "@/lib/data";
import { Icon, SelectList } from "@/components/ui";
import { PrefillBanner, usePrefilled } from "@/components/kit/PrefillBanner";
import * as svc from "@/features/risk/services/risks";
import { K_SEL, K_TAB } from "./nav";
import { attemptR, attemptR as attempt } from "./util";

const Req = () => <span style={{ color: "var(--bad-ink)" }}>*</span>;
const grid2 = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 } as const;
const ScaleOpts = () => <>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} · {Lb[n - 1]}</option>)}</>;
/** Impact uses its own scale (Insignificant to Severe), never the likelihood words. */
const ImpactOpts = () => <>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} · {Ib[n - 1]}</option>)}</>;
const stack = { display: "flex", flexDirection: "column", gap: 12 } as const;

/** "Add risk" modal. Current score starts between inherent and residual (cl/ci computed in the service). */
export function AddRiskForm({ close }: { close: () => void }) {
  const L = useLayer();
  const members = useMembers();
  const [title, setTitle] = useState(""); const [desc, setDesc] = useState(""); const [cat, setCat] = useState(RISK_CATS[0]); const [owner, setOwner] = useState("J. Avery");
  const [ownerId, setOwnerId] = useState(() => myMemberId(members));
  const [l, setL] = useState(3), [i, setI] = useState(3), [rl, setRl] = useState(2), [ri, setRi] = useState(2); const [treat, setTreat] = useState(RISK_NEW_TREATS[0]);
  const [err, setErr] = useState(false);
  const pf = usePrefilled();
  const fill = (all: Record<string, string>, rest?: boolean) => {
    const v = pf.take(all, rest);
    if (v.title !== undefined) setTitle(v.title); if (v.desc !== undefined) setDesc(v.desc); if (v.cat !== undefined) setCat(v.cat); if (v.treat !== undefined) setTreat(v.treat);
    if (v.l !== undefined) setL(Number(v.l)); if (v.i !== undefined) setI(Number(v.i)); if (v.rl !== undefined) setRl(Number(v.rl)); if (v.ri !== undefined) setRi(Number(v.ri));
    return Object.keys(v).length;
  };
  const save = () => attempt(L, async () => {
    if (!title.trim()) { setErr(true); document.getElementById("rk-title")?.focus(); return; }
    const res = await svc.createRisk({ title, desc, cat, owner, ownerId: API_ON ? ownerId || myMemberId(members) : undefined, l, i, rl, ri, treat });
    if (!res.ok) { L.toast(res.msg, false); return; }
    wsLog("risk.created", title.trim().slice(0, 200), "Risk"); close(); L.toast("Risk " + res.id + " added as draft");
    setModState(K_TAB, "reg"); setModState<string | null>(K_SEL, res.id); bumpData();
  });
  const num = (set: (n: number) => void, k: string) => (e: React.ChangeEvent<HTMLSelectElement>) => { set(Number(e.target.value)); pf.clear(k); };
  return (
    <>
      <div style={stack}>
        <PrefillBanner form="risk" onFill={fill} filled={pf.count} />
        <div className={pf.cls("title")}><label htmlFor="rk-title">Risk title <Req />{pf.tag("title")}</label><input className="input" id="rk-title" data-focus maxLength={RECORD_TITLE_MAX} value={title} onChange={(e) => { setTitle(e.target.value); pf.clear("title"); }} placeholder="e.g. Unencrypted data at rest in analytics store" aria-invalid={err} aria-describedby={err ? "rk-err" : undefined} />
          <p className="errmsg" id="rk-err" role="alert" style={{ margin: "4px 0 0", display: err ? "flex" : "none" }}><Icon name="alert" /><span>Risk title is required.</span></p></div>
        <div className={pf.cls("desc")}><label htmlFor="rk-desc">Description{pf.tag("desc")}</label><textarea className="input" id="rk-desc" rows={2} maxLength={1000} style={{ resize: "vertical" }} value={desc} onChange={(e) => { setDesc(e.target.value); pf.clear("desc"); }} /></div>
        <div className="grid2" style={grid2}>
          <div className={pf.cls("cat")}><label htmlFor="rk-cat">Category{pf.tag("cat")}</label><SelectList className="select" id="rk-cat" value={cat} onChange={(e) => { setCat(e.target.value); pf.clear("cat"); }}>{RISK_CATS.map((c) => <option key={c}>{c}</option>)}</SelectList></div>
          {API_ON ? <MemberSelect id="rk-owner" value={ownerId || myMemberId(members)} onChange={setOwnerId} />
            : <div className="field"><label htmlFor="rk-owner">Owner</label><input className="input" id="rk-owner" maxLength={100} value={owner} onChange={(e) => setOwner(e.target.value)} /></div>}
        </div>
        <div className="sectitle" style={{ margin: "4px 0 -4px" }}>Inherent (before controls)</div>
        <div className="grid2" style={grid2}>
          <div className={pf.cls("l")}><label htmlFor="rk-l">Likelihood{pf.tag("l")}</label><SelectList className="select" id="rk-l" value={l} onChange={num(setL, "l")}><ScaleOpts /></SelectList></div>
          <div className={pf.cls("i")}><label htmlFor="rk-i">Impact{pf.tag("i")}</label><SelectList className="select" id="rk-i" value={i} onChange={num(setI, "i")}><ImpactOpts /></SelectList></div>
        </div>
        <div className="sectitle" style={{ margin: "4px 0 -4px" }}>Residual (after treatment)</div>
        <div className="grid2" style={grid2}>
          <div className={pf.cls("rl")}><label htmlFor="rk-rl">Likelihood{pf.tag("rl")}</label><SelectList className="select" id="rk-rl" value={rl} onChange={num(setRl, "rl")}><ScaleOpts /></SelectList></div>
          <div className={pf.cls("ri")}><label htmlFor="rk-ri">Impact{pf.tag("ri")}</label><SelectList className="select" id="rk-ri" value={ri} onChange={num(setRi, "ri")}><ImpactOpts /></SelectList></div>
        </div>
        <div className={pf.cls("treat")}><label htmlFor="rk-treat">Treatment decision{pf.tag("treat")}</label><SelectList className="select" id="rk-treat" value={treat} onChange={(e) => { setTreat(e.target.value); pf.clear("treat"); }}>{RISK_NEW_TREATS.map((t) => <option key={t}>{t}</option>)}</SelectList></div>
        <p className="field help">Current score starts between inherent and residual; adjust it in the risk detail. New risks enter as Draft. To accept a risk, add it and then record its acceptance on its page.</p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" onClick={save}>Add as draft</button></LayerFoot>
    </>
  );
}

/** BP-024: the title, description, category and treatment of a risk already in the register. Accept is not offered: it is recorded, and left,
 *  through the acceptance section of the risk. */
export function EditRiskForm({ risk, close }: { risk: { id: string; title: string; desc?: string; cat: string; treat: string; status: string; review: string }; close: () => void }) {
  const L = useLayer(); const locked = riskTreatLocked(risk);
  const [title, setTitle] = useState(risk.title); const [desc, setDesc] = useState(risk.desc ?? ""); const [cat, setCat] = useState(risk.cat); const [treat, setTreat] = useState(risk.treat);
  const [err, setErr] = useState(""); const bad = /title/i.test(err);
  const save = () => attemptR(L, async () => {
    const res = await svc.editRisk(risk.id, { title, desc, cat, treat });
    if (!res.ok) { const m = res.msg || ""; setErr(m); if (/title/i.test(m)) document.getElementById("rke-title")?.focus(); return; }
    close(); bumpData(); L.toast("Risk " + risk.id + " updated" + (res.reviewReset ? ". " + REVIEW_RESET_TOAST : ""));
  });
  return (
    <>
      <div style={stack}>
        <div className="field"><label htmlFor="rke-title">Risk title <Req /></label><input className="input" id="rke-title" data-focus maxLength={Math.max(RECORD_TITLE_MAX, risk.title.length)} value={title} onChange={(e) => { setTitle(e.target.value); setErr(""); }} aria-invalid={bad} aria-describedby={bad ? "rke-err" : undefined} /></div>
        <div className="field"><label htmlFor="rke-desc">Description</label><textarea className="input" id="rke-desc" rows={4} maxLength={RISK_DESC_MAX} style={{ resize: "vertical" }} value={desc} onChange={(e) => { setDesc(e.target.value); setErr(""); }} /></div>
        <div className="grid2" style={grid2}>
          <div className="field"><label htmlFor="rke-cat">Category</label><SelectList className="select" id="rke-cat" value={cat} onChange={(e) => { setCat(e.target.value); setErr(""); }}>{(RISK_CATS.includes(risk.cat) ? RISK_CATS : [risk.cat, ...RISK_CATS]).map((c) => <option key={c}>{c}</option>)}</SelectList></div>
          <div className="field"><label htmlFor="rke-treat">Treatment decision</label>
            {locked ? <input className="input" id="rke-treat" value={risk.treat} disabled aria-describedby="rke-treat-help" />
              : <SelectList className="select" id="rke-treat" value={treat} onChange={(e) => { setTreat(e.target.value); setErr(""); }}>{RISK_NEW_TREATS.map((t) => <option key={t}>{t}</option>)}</SelectList>}</div>
        </div>
        <p className="field help" id="rke-treat-help">{locked ? RISK_TREAT_ACCEPT_OUT : "To accept this risk, record its acceptance on its page."} Saving makes you this risk&apos;s last editor, so a different person must then approve it.{risk.review === "Approved" ? " The risk is approved, so its review goes back to Draft for approval again." : ""}</p>
        <p className="field help errmsg" id="rke-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" onClick={save}>Save changes</button></LayerFoot>
    </>
  );
}

/** GAP-030: shown after a material change to an approved risk. */
export const REVIEW_RESET_TOAST = "The risk was approved, so its review is back to Draft. Submit it for approval again.";

export function AddActionForm({ id, close }: { id: string; close: () => void }) {
  const L = useLayer();
  const members = useMembers();
  const [text, setText] = useState(""); const [owner, setOwner] = useState(""); const [ownerId, setOwnerId] = useState(() => myMemberId(members)); const [due, setDue] = useState(""); const [err, setErr] = useState(false);
  const add = () => attempt(L, async () => {
    if (!text.trim()) { setErr(true); return; }
    const res = await svc.addAction(id, { text, owner, ownerId: API_ON ? ownerId || myMemberId(members) : undefined, due });
    if (!res.ok) { L.toast(res.msg, false); return; }
    wsLog("risk.action.added", id + ": " + res.text, "Risk"); close(); bumpData();
    if (res.reviewReset) L.toast(REVIEW_RESET_TOAST);
  });
  return (
    <>
      <div style={stack}>
        <div className="field"><label htmlFor="rka-text">Action <Req /></label><input className="input" id="rka-text" data-focus maxLength={300} placeholder="e.g. Enforce patch SLA on edge services" value={text} onChange={(e) => setText(e.target.value)} aria-invalid={err} aria-describedby={err ? "rka-err" : undefined} /></div>
        <div className="grid2" style={grid2}>
          {API_ON ? <MemberSelect id="rka-owner" value={ownerId || myMemberId(members)} onChange={setOwnerId} />
            : <div className="field"><label htmlFor="rka-owner">Owner</label><input className="input" id="rka-owner" maxLength={100} value={owner} onChange={(e) => setOwner(e.target.value)} /></div>}
          <div className="field"><label htmlFor="rka-due">Due date</label><input className="input" type="date" id="rka-due" value={due} onChange={(e) => setDue(e.target.value)} /></div>
        </div>
        <p className="field help errmsg" id="rka-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>Action is required.</span></p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" onClick={add}>Add</button></LayerFoot>
    </>
  );
}

/** GAP-037: change the risk's owner (admins and owners), with a reason. Production lists the company's active members. */
export function ChangeOwnerForm({ id, owner, approved, close }: { id: string; owner: string; approved: boolean; close: () => void }) {
  const L = useLayer();
  const members = useMembers();
  const people: { id?: string; name: string }[] = API_ON ? members.map((m) => ({ id: m.id, name: m.name })) : DATA.people.map((x) => ({ name: String(x.name) }));
  const choices = people.filter((x) => x.name !== owner);
  const [pick, setPick] = useState(choices[0]?.name ?? ""); const [why, setWhy] = useState(""); const [err, setErr] = useState("");
  const go = () => attemptR(L, async () => {
    const to = choices.find((x) => x.name === pick); if (!to) { setErr("Choose an active member of your company."); return; }
    const res = await svc.changeRiskOwner(id, to, why);
    if (!res.ok) { setErr(res.msg || ""); return; }
    close(); bumpData(); L.toast(id + " is now owned by " + (res.owner || to.name) + (res.reviewReset ? ". " + REVIEW_RESET_TOAST : ""));
  });
  return (
    <>
      <div style={stack}>
        <p style={{ margin: 0, fontSize: "var(--type-body-sm-size)" }}>Owned by <strong>{owner}</strong>. The change is recorded with your reason, and you become the risk&apos;s last editor.{approved ? " The risk is approved, so its review goes back to Draft for the new owner to submit." : ""}</p>
        <div className="field"><label htmlFor="rko-to">New owner</label><SelectList className="select" id="rko-to" data-focus value={pick} onChange={(e) => setPick(e.target.value)}>{choices.map((x) => <option key={x.id ?? x.name} value={x.name}>{x.name}</option>)}</SelectList></div>
        <div className="field"><label htmlFor="rko-why">Reason (at least 10 characters) <Req /></label><input className="input" id="rko-why" maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} /></div>
        <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" onClick={go}>Change owner</button></LayerFoot>
    </>
  );
}

/** Cancel an open treatment action (needs a reason; cancelled actions no longer block closing the risk). */
export function CancelActionForm({ id, ai, text, close }: { id: string; ai: number; text: string; close: () => void }) {
  const L = useLayer();
  const [why, setWhy] = useState(""); const [err, setErr] = useState("");
  const go = () => attemptR(L, async () => {
    const res = await svc.cancelAction(id, ai, why);
    if (!res.ok) { setErr(res.msg || ""); return; }
    wsLog("risk.action.cancelled", id + ": " + res.text, "Risk"); close(); bumpData();
    if (res.reviewReset) L.toast(REVIEW_RESET_TOAST);
  });
  return (
    <>
      <div>
        <p style={{ margin: "0 0 10px", fontSize: "var(--type-body-sm-size)" }}>Cancel the action <strong>{text}</strong>? It stays in the history.</p>
        <div className="field"><label htmlFor="rkc-why">Reason (at least 10 characters)</label><input className="input" id="rkc-why" data-focus maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} /></div>
        <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Keep action</button><button className="btn btn-primary" onClick={go}>Cancel action</button></LayerFoot>
    </>
  );
}
