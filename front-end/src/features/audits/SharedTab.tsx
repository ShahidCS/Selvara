import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { Chip, Empty, Icon, StatusChip, Table, Select } from "@/components/ui";
import { openRequestEvidence } from "@/components/kit/EvidenceRequestForm";
import { requestPath } from "@/services/evidenceRequests";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { DATA } from "@/lib/data";
import { bumpData } from "@/lib/store";
import { evidenceShareBlock } from "@/lib/evidenceVersions";
import { useGo } from "@/lib/route";
import * as svc from "@/services/audits";
import { g4Meta } from "@/services/ws";
import { RISK_SNAPSHOTS } from "@/lib/risk";
import { API_ON } from "@/lib/rbac";
import { SnapshotDownload } from "./SnapshotDownload";
import { attempt } from "./util";
import { AuditorLogSection, LogShareSection } from "./SharedLog";
import { VerdictChip, openVerdict } from "./EngagementForms";
import { useApp } from "@/lib/store";
import { hasRole } from "@/lib/sod";
import { unlessTyped } from "@/lib/unlessTyped";

/* eslint-disable @typescript-eslint/no-explicit-any */
const KINDS: Record<svc.ShareKind, { label: string; one: string; path: string; name: (x: any) => string }> = {
  controls: { label: "Controls", one: "control", path: "/ws/controls/", name: (x) => String(x.title ?? "") },
  evidence: { label: "Evidence", one: "evidence item", path: "/ws/evidence/", name: (x) => String(x.name ?? "") },
  policies: { label: "Policies", one: "policy", path: "/ws/policies/", name: (x) => String(x.name ?? "") },
};
const listOf = (kind: svc.ShareKind): any[] => ((DATA as any)[kind] as any[]) ?? [];
/** A shared record; a control archived since is still listed (BP-015). */
const recOf = (kind: svc.ShareKind, id: string): any => listOf(kind).find((y) => y.id === id) ?? (kind === "controls" ? DATA.archivedControls.find((y) => y.id === id) : undefined);
/** BP-013: only evidence a reviewer accepted is offered; the server refuses the rest. */
const shareable = (kind: svc.ShareKind, x: any) => kind !== "evidence" || !evidenceShareBlock(x.id, x.review?.status);

/** Management picks one of the company's records to share: a search box narrows the list, then the select chooses. */
function ShareAdd({ L, a, kind, have, requestedOnly = false }: { L: LayerApi; a: any; kind: svc.ShareKind; have: string[]; /** populations are frozen: only evidence an auditor asked for is offered (the server checks it again) */ requestedOnly?: boolean }) {
  const k = KINDS[kind]; const [q, setQ] = useState(""); const [pick, setPick] = useState("");
  const needle = q.trim().toLowerCase();
  const opts = listOf(kind).filter((x) => !have.includes(x.id) && shareable(kind, x) && (!requestedOnly || svc.auditorAskedFor(a, x.id)) && (!needle || `${x.id} ${k.name(x)}`.toLowerCase().includes(needle))).slice(0, 200);
  const chosen = opts.some((x) => x.id === pick) ? pick : opts[0]?.id ?? "";
  const share = () => attempt(L, async () => {
    if (!chosen) return;
    await svc.setShared(a.id, kind, chosen, true); L.toast(`${chosen} shared with the auditor`); setPick(unlessTyped(pick, "")); bumpData();
  });
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", margin: "0 0 10px" }}>
      <div className="field" style={{ margin: 0, flex: "1 1 160px" }}><label htmlFor={`sh-q-${kind}`}>{`Search ${k.label.toLowerCase()}`}</label>
        <input className="input" id={`sh-q-${kind}`} type="search" maxLength={80} placeholder="ID or name" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="field" style={{ margin: 0, flex: "2 1 220px" }}><label htmlFor={`sh-pick-${kind}`}>{`${k.label} to share`}</label>
        <Select id={`sh-pick-${kind}`} value={chosen} onChange={(e) => setPick(e.target.value)} disabled={!opts.length}>
          {opts.length ? opts.map((x) => <option key={x.id} value={x.id}>{x.id} — {k.name(x)}</option>) : <option value="">Nothing to add</option>}
        </Select>{kind === "evidence" ? <p className="field help" style={{ margin: "4px 0 0" }}>Only evidence that a reviewer accepted can be shared.</p> : null}</div>
      <button className="btn btn-secondary sm" disabled={!chosen} onClick={share}><Icon name="plus" />Share {k.one}</button>
    </div>
  );
}

type Snap = { id: string; at: string; count: number; scope: string; hash: string };
/** GAP-021: risk register snapshots are shared with this engagement only when management chooses one here (never by an access window). */
function SnapshotShare({ L, a, editable, canManage }: { L: LayerApi; a: any; editable: boolean; canManage: boolean }) {
  const metaSnaps = useSyncExternalStore(g4Meta.subscribe, () => g4Meta.get().riskSnapshots, () => g4Meta.get().riskSnapshots);
  const all: Snap[] = API_ON ? metaSnaps ?? [] : RISK_SNAPSHOTS;
  const ids = svc.sharedSnapshotsOf(a); const opts = all.filter((s) => !ids.includes(s.id));
  const [pick, setPick] = useState(""); const chosen = opts.some((s) => s.id === pick) ? pick : opts[0]?.id ?? "";
  const set = (sid: string, on: boolean) => attempt(L, async () => { await svc.setSnapshotShared(a.id, sid, on); L.toast(on ? `${sid} shared with the auditor` : `${sid} is no longer shared`); setPick(unlessTyped(pick, "")); bumpData(); });
  const shown: Snap[] = ids.map((x) => all.find((s) => s.id === x) ?? (a.snapshots || []).find((s: Snap) => s.id === x) ?? { id: x, at: "", count: 0, scope: "", hash: "" });
  return (
    <section aria-labelledby="sh-h-snapshots" style={{ marginBottom: 18 }}>
      <div className="sectitle" id="sh-h-snapshots">Risk register snapshots <span className="tag" style={{ marginLeft: 4 }}>{ids.length}</span></div>
      <p className="field help" style={{ margin: "0 0 8px" }}>A snapshot holds the register with owners, scores and acceptances. It is shared only with the engagements you choose.</p>
      {editable ? (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", margin: "0 0 10px" }}>
          <div className="field" style={{ margin: 0, flex: "2 1 220px" }}><label htmlFor="sh-pick-snapshots">Snapshot to share</label>
            <Select id="sh-pick-snapshots" value={chosen} onChange={(e) => setPick(e.target.value)} disabled={!opts.length}>
              {opts.length ? opts.map((s) => <option key={s.id} value={s.id}>{s.id} — {s.at} · {s.count} risks · {s.scope}</option>) : <option value="">Nothing to add</option>}
            </Select></div>
          <button className="btn btn-secondary sm" disabled={!chosen} onClick={() => set(chosen, true)}><Icon name="plus" />Share snapshot</button>
        </div>
      ) : null}
      {ids.length ? (
        <Table cols={[{ t: "ID" }, { t: "Taken" }, { t: "Risks", r: true }, { t: "Scope" }, ...(editable || API_ON ? [{ t: "" }] : [])]}>
          {shown.map((s) => (
            <tr key={s.id}><td className="strong num">{s.id}</td><td>{s.at || <span style={{ color: "var(--muted)" }}>Not available</span>}</td><td className="r num">{s.count || "—"}</td><td>{s.count ? s.scope : "—"}</td>
              {editable || API_ON ? <td className="r"><div className="btngrp" style={{ justifyContent: "flex-end" }}>
                {API_ON && s.count ? <SnapshotDownload L={L} auditId={a.id} id={s.id} /> : null}
                {editable ? <button className="btn btn-ghost sm" aria-label={`Stop sharing ${s.id}`} onClick={() => set(s.id, false)}><Icon name="x" />Remove</button> : null}</div></td> : null}</tr>
          ))}
        </Table>
      ) : <Empty icon="risk" title="No snapshots shared">{canManage ? "Share a register snapshot only if this engagement needs it." : "Management has not shared any yet."}</Empty>}
    </section>
  );
}

/** The "Shared with the auditor" tab: management adds and removes; the auditor reads the same lists, each item linking to its record. A shared
 *  control's status shows; one that needs evidence has a "Request evidence" shortcut for whoever may request it (phase 4c follow-up). */
export function SharedTab({ L, a, canManage, canRequest = false }: { L: LayerApi; a: any; canManage: boolean; canRequest?: boolean }) {
  const go = useGo(); const isAuditor = hasRole(useApp((s) => s.role), "auditor");
  const sh = svc.sharedSeen(a); const editable = canManage && a.stage !== "Complete"; const log = svc.logShareOf(a); // the entries read belong to one engagement and period
  const open = editable && !a.populationsFrozen; // BP-002: frozen populations close what is shared; the server refuses the same
  const remove = (kind: svc.ShareKind, x: string) => attempt(L, async () => { await svc.setShared(a.id, kind, x, false); L.toast(`${x} is no longer shared`); bumpData(); });
  return (
    <>
      <p className="field help" role="note" style={{ margin: "0 0 12px" }}>The auditor sees only this engagement&apos;s framework and the items shared here, including any period of the audit log, and only while their access is live.</p>
      {editable && !open ? <p className="banner info" role="note" style={{ margin: "0 0 12px" }}>Populations are frozen, so nothing shared here can be withdrawn and nothing can be added, except evidence an auditor asked for through an evidence request.</p> : null}
      {svc.SHARE_KINDS.map((kind) => {
        const k = KINDS[kind]; const ids = sh[kind];
        return (
          <section key={kind} aria-labelledby={`sh-h-${kind}`} style={{ marginBottom: 18 }}>
            <div className="sectitle" id={`sh-h-${kind}`}>{k.label} <span className="tag" style={{ marginLeft: 4 }}>{ids.length}</span></div>
            {open || (editable && kind === "evidence") ? <ShareAdd L={L} a={a} kind={kind} have={ids} requestedOnly={!open} /> : null}
            {ids.length ? (
              <Table cols={[{ t: "ID" }, { t: "Name" }, ...(kind === "controls" ? [{ t: "Status" }] : []), ...(kind === "evidence" && API_ON ? [{ t: "Auditor's verdict" }, { t: "Verdict comment" }] : []), ...(open ? [{ t: "" }] : [])]}>
                {ids.map((x) => {
                  const rec = isAuditor ? svc.scoped(kind, [recOf(kind, x)].filter(Boolean))[0] : recOf(kind, x); const href = k.path + encodeURIComponent(x);
                  const needs = kind === "controls" && rec?.status === "Needs evidence" && !rec.archived;
                  return (
                    <tr key={x}>
                      <td className="strong num">{rec ? <Link href={href} onClick={(e) => { e.preventDefault(); go(href); }}>{x}</Link> : x}</td>
                      <td>{rec ? <>{k.name(rec)}{rec.archived ? <> <Chip cls="neutral" icon="archive">Archived</Chip></> : null}{kind === "evidence" && !isAuditor && rec.review?.status !== "Accepted" ? <> <Chip cls="warn" icon="clock" title="The auditor sees the last accepted version only, and nothing when no version was accepted">Current version not accepted</Chip></> : null}</> : <span style={{ color: "var(--muted)" }}>Not available</span>}</td>
                      {kind === "controls" ? <td><div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>{rec?.status ? <StatusChip s={rec.status} /> : null}
                        {needs && canRequest ? <button className="btn btn-ghost sm" aria-label={`Request evidence for ${x}`} onClick={() => openRequestEvidence(L, { controlId: x, label: `${x} ${k.name(rec)}` }, (rid) => go(requestPath(encodeURIComponent(rid))))}><Icon name="evidence" />Request evidence</button> : null}</div></td> : null}
                      {kind === "evidence" && API_ON ? <td><div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}><VerdictChip v={a.verdicts?.[x]} />
                        {isAuditor && a.stage !== "Complete" ? <button className="btn btn-ghost sm" aria-label={`Verdict on ${x}`} onClick={() => openVerdict(L, a, x)}><Icon name="check" />Verdict</button> : null}</div></td> : null}
                      {kind === "evidence" && API_ON ? <td style={{ whiteSpace: "normal" }}>{a.verdicts?.[x]?.comment || <span style={{ color: "var(--muted)" }}>—</span>}
                        {(a.verdicts?.[x]?.before ?? []).map((v: any, i: number) => <div key={i} className="field help" style={{ margin: "4px 0 0" }}>Earlier, by {v.by} on {v.at}: {v.verdict} (v{v.ver}){v.comment ? `. ${v.comment}` : ""}</div>)}</td> : null}
                      {open ? <td className="r"><button className="btn btn-ghost sm" aria-label={`Stop sharing ${x}`} onClick={() => remove(kind, x)}><Icon name="x" />Remove</button></td> : null}
                    </tr>
                  );
                })}
              </Table>
            ) : <Empty icon={kind === "controls" ? "controls" : kind === "evidence" ? "evidence" : "policies"} title={`No ${k.label.toLowerCase()} shared`}>{open ? `Share a ${k.one} for the auditor to review.` : canManage ? "None were shared." : "Management has not shared any yet."}</Empty>}
          </section>
        );
      })}
      <SnapshotShare L={L} a={a} editable={open} canManage={canManage && !a.populationsFrozen} />
      {isAuditor ? <AuditorLogSection key={`${a.id}:${log?.from}:${log?.to}`} L={L} a={a} /> : <LogShareSection L={L} a={a} editable={editable} />}
    </>
  );
}
