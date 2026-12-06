import { Chip, SeverityBars, StatusChip } from "@/components/ui";
import type { CSSProperties } from "react";
import { RBand, bandTint, bandText, rband } from "@/lib/risk";

const tone = (b: RBand): CSSProperties => ({ background: bandTint(b.col, 15), color: bandText(b.col), border: `1px solid ${bandTint(b.col, 30)}` });
const TAB: CSSProperties = { fontVariantNumeric: "tabular-nums" };
/** Colour is never the only signal: the chip always carries the band name and the number. */
export function ScoreChip({ score, label }: { score: number; label?: string }) {
  const b = rband(score);
  return <span className="chip" style={{ ...tone(b), ...TAB, whiteSpace: "nowrap" }}>{label ? label + " " : ""}{score} <span style={{ fontWeight: 500 }}>{b.name}</span></span>;
}
/** R17: a score in a register row: the number and the band as signal bars with its name. */
export function ScoreBars({ score }: { score: number }) {
  return <span style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}><span className="num" style={{ fontWeight: 600, minWidth: 18 }}>{score}</span> <SeverityBars level={rband(score).name} /></span>;
}
export function RatingPill({ b }: { b: RBand }) { return <span className="chip" style={tone(b)}>{b.name}</span>; }
export function BandPill({ score, label }: { score: number; label?: string }) {
  const b = rband(score);
  return <span className="chip" style={{ ...tone(b), ...TAB }}>{label ? label + " " : ""}{b.name} {score}</span>;
}
/** GAP-033: a risk's status; Expired (its acceptance ran out) needs a decision, so it is a warning with an icon and its name, never colour alone. */
export function RiskStatusChip({ s }: { s: string }) {
  return s === "Expired" ? <Chip cls="warn" icon="alert" title="The acceptance ran out: accept the risk again or reopen it">Expired</Chip> : <StatusChip s={s} />;
}
/** Required-field marker, the same red asterisk the other forms use. */
export const Req = () => <span style={{ color: "var(--bad-ink)" }}>*</span>;
