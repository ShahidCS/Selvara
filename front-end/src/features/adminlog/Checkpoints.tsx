import { useEffect, useState } from "react";
import { Chip, DataTable, Icon, Skeleton, type DTColumn } from "@/components/ui";
import { apiMessage } from "@/components/kit/serverRequests";
import { CheckpointInput } from "@/components/kit/CheckpointInput";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { downloadText } from "@/lib/format";
import * as svc from "@/services/platform";

/* LOG-05 (Admin Console, Audit Logs): the signed audit checkpoints the daily job stored outside the database, and checking one. The server
   checks the signature against its public keys before it reads any chain, then every head in the database. Both are recorded in the
   platform log. */

/** Intact, deleted with its company at the end of its contract (expected), or anything else (a failure). Never colour alone. */
const resultChip = (l: svc.CheckpointLine) => (l.label === "Intact" ? <Chip cls="ok" icon="check">{l.label}</Chip>
  : l.label === "Deleted" ? <Chip cls="neutral" icon="dot">{l.label}</Chip> : <Chip cls="bad" icon="alert">{l.label}</Chip>);

/** Stored checkpoints: one a day, newest first, each downloadable (recorded as adminlog.checkpoint.downloaded). */
export function CheckpointList({ close }: { close: () => void }) {
  const L = useLayer();
  const [res, setRes] = useState<Awaited<ReturnType<typeof svc.listCheckpoints>> | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.listCheckpoints().then((x) => { if (on) setRes(x); }, (e) => { if (on) setErr(apiMessage(e, "Could not load the checkpoints")); }); return () => { on = false; }; }, []);
  const download = async (day: string) => {
    try { const f = await svc.getCheckpoint(day); const ok = downloadText(f.fileName, f.content, "application/json"); L.toast(ok ? `Checkpoint ${day} downloaded (recorded in the platform log)` : "Download is not available in this browser", ok); }
    catch (e) { L.toast(apiMessage(e, "Could not download the checkpoint"), false); }
  };
  type Row = { date: string; bytes: number };
  const cols: DTColumn<Row>[] = [
    { key: "date", header: "Day (UTC)", value: (r) => r.date, locked: true, render: (r) => <span className="num strong">{r.date}</span> },
    { key: "bytes", header: "Size", value: (r) => r.bytes, align: "end", render: (r) => <span className="num">{(r.bytes / 1024).toFixed(1)} KB</span> },
  ];
  const s = res?.setup;
  return (
    <>
      <p className="field help" style={{ marginTop: 0, maxWidth: "none" }}>Once a day the purge job signs the head of every audit chain (the platform&apos;s and each company&apos;s) with a key the database never sees, and stores the checkpoint here and by email. A checkpoint shows later whether any chain was rewritten up to the heads it names, even by someone who controls the database.</p>
      {err ? <p role="alert" className="field help errmsg"><Icon name="alert" /><span>{err}</span></p> : null}
      {s ? (
        <dl className="meta-grid lstart" style={{ margin: "0 0 12px" }}>
          <dt>Signing key</dt><dd>{s.signing ? <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><Chip cls="ok" icon="check">Set</Chip><span className="num">{s.kid}</span></span> : <Chip cls="warn" icon="alert">Not set: no checkpoint is made</Chip>}</dd>
          <dt>Verification keys</dt><dd>{s.publicKeys.length ? <span className="num">{s.publicKeys.join(", ")}</span> : <Chip cls="warn" icon="alert">None: checkpoints cannot be verified</Chip>}{s.signing && !s.signingKeyListed ? <div style={{ color: "var(--bad-ink)", display: "flex", gap: 6, marginTop: 4 }}><Icon name="alert" />The signing key&apos;s public key is not among them.</div> : null}</dd>
          <dt>Email copy</dt><dd>{s.email ? <span className="num">{s.email}</span> : "Not set"}</dd>
          <dt>Storage</dt><dd>{s.storage ? "Private bucket, platform/audit-checkpoints/" : <Chip cls="warn" icon="alert">Not configured</Chip>}</dd>
        </dl>
      ) : null}
      {res ? <DataTable<Row> id="audit-checkpoints" label="Stored audit checkpoints" rows={res.checkpoints} rowKey={(r) => r.date} columns={cols} emptyText="No checkpoint has been stored yet."
        rowActions={(r) => [{ label: "Download", run: () => void download(r.date) }]} />
        : err ? null : <Skeleton />}
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Close</button></LayerFoot>
    </>
  );
}

/** Verify a checkpoint: signature first (refused = nothing checked), then each head, reported per scope. */
export function VerifyCheckpoint({ close }: { close: () => void }) {
  const L = useLayer(); const [text, setText] = useState(""); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const [out, setOut] = useState<svc.CheckpointVerification | null>(null);
  const go = async () => {
    setBusy(true); setErr(""); setOut(null);
    try {
      const r = await svc.verifyCheckpoint(text); setOut(r);
      L.toast(!("lines" in r) ? "Checkpoint refused" : r.intact ? "Every chain still contains its checkpoint head" : "Checkpoint check FAILED", "lines" in r && r.intact);
    } catch (e) { setErr(apiMessage(e, "Could not verify the checkpoint")); }
    finally { setBusy(false); }
  };
  const cols: DTColumn<svc.CheckpointLine>[] = [
    { key: "scope", header: "Scope", value: (l) => l.companyRef, locked: true, render: (l) => <span className="strong">{l.companyRef}</span> },
    { key: "scopeId", header: "Scope ID", nowrap: true, value: (l) => (l.scope === "platform" ? "" : l.scope), emptyWhen: (l) => l.scope === "platform", render: (l) => (l.scope === "platform" ? <span style={{ color: "var(--muted)" }}>—</span> : <span className="num">{l.scope}</span>) },
    { key: "n", header: "Entry", value: (l) => l.n, align: "end", render: (l) => <span className="num">{l.n}</span> },
    { key: "result", header: "Result", value: (l) => l.label, render: resultChip },
    { key: "detail", header: "Detail", value: (l) => l.text, grow: true, render: (l) => l.text },
    { key: "hash", header: "Hash", value: (l) => l.hash, defaultHidden: true, render: (l) => <span className="num" style={{ fontSize: "var(--type-caption-size)" }}>{l.hash}</span> },
  ];
  const lines = out && "lines" in out ? out.lines : null; const deleted = lines ? lines.filter((l) => l.label === "Deleted").length : 0;
  return (
    <>
      <p className="field help" style={{ marginTop: 0, maxWidth: "none" }}>The server checks the signature against this environment&apos;s public keys first: an unknown key or a changed document is refused and nothing else is checked. Then it checks, for every chain the checkpoint names, that the chain still contains that entry with that hash and verifies up to it. The check is recorded in the platform log.</p>
      <CheckpointInput id="acp-json" value={text} onChange={(v) => { setText(v); setOut(null); setErr(""); }} describedBy="acp-err acp-out" />
      <p className="field help errmsg" id="acp-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <div id="acp-out" role="status">
        {out && !("lines" in out) ? <p className="field help" style={{ display: "flex", gap: 6, color: "var(--bad-ink)", maxWidth: "none" }}><Icon name="x" />{out.message}{out.kid ? ` (key ${out.kid})` : ""}</p> : null}
        {out && "lines" in out ? (
          <p className="field help" style={{ display: "flex", gap: 6, color: out.intact ? "var(--ok-ink)" : "var(--bad-ink)", maxWidth: "none" }}><Icon name={out.intact ? "check" : "alert"} />
            {`Signature valid (key ${out.kid}, ${out.environment}, made ${out.createdAt.slice(0, 16).replace("T", " ")} UTC). ${out.lines.filter((l) => l.contained).length} of ${out.lines.length} chain${out.lines.length === 1 ? "" : "s"} intact up to the checkpoint.`}
            {deleted ? ` ${deleted} deleted with a closed company: check each against its closure (Customers, Closures).` : ""}</p>
        ) : null}
      </div>
      {lines ? <DataTable<svc.CheckpointLine> id="audit-checkpoint-lines" label="Checkpoint result per chain" rows={lines} rowKey={(l) => l.scope} columns={cols} searchText={(l) => `${l.companyRef} ${l.scope} ${l.label}`}
        filters={[{ key: "result", label: "Result", options: Array.from(new Set(lines.map((l) => l.label))).sort(), get: (l) => l.label }]} /> : null}
      <LayerFoot>
        <button className="btn btn-secondary" onClick={close}>Close</button>
        <button className="btn btn-primary" disabled={busy || !text.trim()} onClick={go}>Verify</button>
      </LayerFoot>
    </>
  );
}
