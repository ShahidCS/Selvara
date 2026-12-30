/* What approving a staged import does (owner decision 2026-12-06, item 5): the file, who staged it and when, then each row: an updated
 * risk's fields that change, each with its current and its imported value (the unchanged fields only counted), every value of a new risk, a
 * closed risk left as it is, and a plain warning when a risk changed after the import was staged. The server computes it (GET
 * ws/risk-imports/:id) and decides who may read it; this screen only shows it. Key-value cards from the kit; status is an icon and a label. */
import { useEffect, useState } from "react";
import { Chip, KvCard, Skeleton, When, Icon } from "@/components/ui";
import { uiMessage } from "@/lib/grcSod";
import { IMPORT_SINCE_TEXT, unchangedText, type ImportDiff, type ImportDiffChange, type ImportDiffRow } from "@/lib/riskImportDiff";
import { IMPORT_SCALE_LABEL } from "@/lib/riskImportScale";
import { riskImportDiff } from "@/features/risk/services/riskImport";

const KIND: Record<ImportDiffRow["kind"], [cls: string, icon: string, label: string]> = {
  update: ["info", "edit", "Update"], new: ["ok", "plus", "New risk"], closed: ["neutral", "dot", "Closed: left unchanged"], waiting: ["warn", "clock", "Acceptance waiting: left unchanged"], skipped: ["neutral", "x", "Skipped"],
};
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const shown = (v: string) => (v ? v : <span style={{ color: "var(--muted)", fontWeight: 400 }}>Not set</span>);

function Change({ c }: { c: ImportDiffChange }) {
  return (
    <span style={{ display: "flex", flexDirection: "column", gap: 2 }} data-field={c.field}>
      <span><span style={{ color: "var(--muted)", fontWeight: 400 }}>Current: </span>{shown(c.current)}</span>
      <span><span style={{ color: "var(--muted)", fontWeight: 400 }}>Imported: </span>{shown(c.imported)}</span>
    </span>
  );
}

/** One staged row as a key-value card: what approving does to it, whether its risk changed since staging, the fields that change. */
export function ImportDiffRowCard({ r, base }: { r: ImportDiffRow; base: string }) {
  const [cls, icon, label] = KIND[r.kind];
  const items: { k: string; v: React.ReactNode }[] = [{ k: "Change", v: <Chip cls={cls} icon={icon}>{label}</Chip> }];
  if (r.since && r.since !== "same") items.push({ k: "Since staging", v: (
    <span style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end" }}>
      <Chip cls="warn" icon="alert">{r.since === "unknown" ? "Not known" : "Changed since staging"}</Chip><span style={{ fontWeight: 400 }}>{IMPORT_SINCE_TEXT[r.since]}</span>
    </span>) });
  for (const c of r.changes) items.push({ k: c.label, v: r.kind === "new" ? shown(c.imported) : <Change c={c} /> });
  if (r.kind === "update") items.push({ k: "Unchanged", v: r.changes.length ? unchangedText(r.unchanged) : `Nothing changes (${unchangedText(r.unchanged)})` });
  if (r.notes.length) items.push({ k: "Notes", v: <ul style={{ margin: 0, paddingInlineStart: 18, fontWeight: 400, textAlign: "start" }}>{r.notes.map((n, i) => <li key={i}>{n}</li>)}</ul> });
  return <KvCard id={`${base}-row-${r.n}`} title={`Row ${r.n}: ${r.id || "new ID on approval"} ${r.title}`} items={items} />;
}

/** The diff of staged import `id` (an approval request id), loaded a page at a time. */
export default function ImportDiffView({ id }: { id: string }) {
  const [from, setFrom] = useState(0);
  const want = `${id}:${from}`; // the page on screen is loading until the answer for this request and page arrives
  const [state, setState] = useState<{ key: string; d: ImportDiff | null; err: string }>({ key: "", d: null, err: "" });
  useEffect(() => {
    let on = true;
    riskImportDiff(id, from).then((d) => { if (on) setState({ key: want, d, err: "" }); }, (e) => { if (on) setState({ key: want, d: null, err: uiMessage(e) }); });
    return () => { on = false; };
  }, [id, from, want]);
  const base = `imp-${id.replace(/[^A-Za-z0-9_-]/g, "")}`;
  if (state.key !== want) return <Skeleton rows={3} label="Loading the changes" />;
  if (state.err || !state.d) return <p className="errmsg errmsg-inherit" role="alert" style={{ margin: 0 }}><Icon name="alert" /><span>{state.err || "The changes could not be loaded."}</span></p>;
  const d = state.d; const c = d.counts; const last = Math.min(d.from + d.page, c.rows);
  const rowsText = [plural(c.update, "update"), `${c.new} new`, ...(c.closed ? [`${c.closed} closed, left unchanged`] : []), ...(c.waiting ? [`${c.waiting} with an acceptance waiting, left unchanged`] : []), ...(c.skipped ? [`${c.skipped} skipped`] : [])].join(", ");
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="risk-import-diff">
      <KvCard id={`${base}-sum`} title="Staged import" items={[
        { k: "File", v: d.fileName }, { k: "Staged by", v: d.stagedBy }, { k: "Staged", v: <When at={d.stagedAt} /> }, { k: "Expires", v: <When at={d.expiresAt} /> },
        { k: "Rows", v: rowsText }, { k: "Score scale of the file", v: d.scale ? IMPORT_SCALE_LABEL[d.scale] : "Not recorded" },
        { k: "Scores converted", v: d.converted ? <Chip cls="info" icon="refresh">{plural(d.converted, "score")}</Chip> : "None" },
        { k: "Changed since staging", v: c.changedSince ? <Chip cls="warn" icon="alert">{plural(c.changedSince, "risk")}</Chip> : "None" },
      ]} />
      {d.rows.map((r) => <ImportDiffRowCard key={r.n} r={r} base={base} />)}
      {c.rows > d.page ? (
        <nav aria-label="Rows of the import" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span className="dt-sum">Rows {d.from + 1} to {last} of {c.rows}</span>
          <button type="button" className="btn btn-secondary sm" disabled={d.from === 0} onClick={() => setFrom(Math.max(0, d.from - d.page))}>Previous rows</button>
          <button type="button" className="btn btn-secondary sm" disabled={last >= c.rows} onClick={() => setFrom(d.from + d.page)}>Next rows</button>
        </nav>
      ) : null}
    </div>
  );
}
