import { FRAMEWORK_REQS } from "@/lib/data";
import { NOT_ASSESSED, REQ_ST, REQ_ST_COL, fwAssessed, fwBand, fwBandLabel, fwReadiness, fwScore } from "@/lib/frameworks";

/** "Not applicable" is hatched so it does not read as the same grey as "Not assessed". */
const segBg = (k: string) => (k === "Not applicable" ? "repeating-linear-gradient(135deg, var(--line-2) 0 2px, transparent 2px 5px)" : REQ_ST_COL[k]);

/** Segmented readiness bar: one segment per requirement status. */
export function FwSegsBar({ fwId, h = 8, min = 60 }: { fwId: string; h?: number; /** The narrowest the bar gets (px): less in a table column that must stay narrow. */ min?: number }) {
  const sc = fwScore(fwId);
  const base = { flex: 1, minWidth: min, height: h, background: "var(--surface-2)", borderRadius: 999, overflow: "hidden", display: "flex" } as const;
  // no requirement catalogue: one bar in the compliance band's ink (lib/frameworks FW_BANDS), with the band's word for assistive technology
  if (!sc) { const p = fwReadiness(fwId); return <span style={base} role="img" aria-label={fwAssessed(fwId) ? `${p}% ready, ${fwBandLabel(p)}` : NOT_ASSESSED}><span style={{ height: "100%", width: `${p}%`, background: fwBand(p) }} /></span>; }
  const all = FRAMEWORK_REQS[fwId].r.length || 1;
  return <span style={base} role="img" aria-label={`${sc.pct}% of applicable requirements met`}>{REQ_ST.map((k) => <span key={k} style={{ height: "100%", width: `${((sc.cnt[k] / all) * 100).toFixed(2)}%`, background: segBg(k) }} />)}</span>;
}
