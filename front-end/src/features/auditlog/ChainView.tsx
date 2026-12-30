import { useState } from "react";
import { Chip, Icon, Table, When } from "@/components/ui";
import { WS_AUDIT, entryInstant, wsLastHash } from "@/lib/audit";
import { API_ON } from "@/lib/rbac";
import { CHECKPOINT_DEMO_NOTE, DEMO_HASH_NOTE, checkExportedHead, checkSignedCheckpoint, checkedText, linkState, type chainStatus } from "@/features/auditlog/services/auditlog";
import { uiMessage } from "@/lib/grcSod";
import { CheckpointInput } from "@/components/kit/CheckpointInput";

/** GAP-069: checks the chain against the head an earlier export, evidence package or engagement report recorded (kept outside Selvara). */
function CheckHead({ can }: { can: boolean }) {
  const [n, setN] = useState(""); const [hash, setHash] = useState(""); const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ ok: boolean; text: string } | null>(null);
  const go = async () => {
    setBusy(true); setOut(null);
    try { const r = await checkExportedHead(n, hash); setOut({ ok: r.intact, text: r.text }); }
    catch (e) { setOut({ ok: false, text: API_ON ? uiMessage(e) : e instanceof Error ? e.message : "Could not check the chain" }); }
    finally { setBusy(false); }
  };
  return (
    <div className="card" data-tour="auditlog-head-check"><div className="c-head"><h2>Check an exported head</h2></div><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <p className="field help" style={{ margin: 0, maxWidth: "none" }}>Every export, evidence package and engagement report records the chain head it was taken from (entry number and hash). Keep it outside Selvara. Entering it here checks that the log still contains that entry with that hash, which shows whether entries were removed or rewritten since. The check is recorded in the log.</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-end" }}>
        <div className="field" style={{ margin: 0, maxWidth: 160 }}><label htmlFor="headN">Entry number</label><input className="input num" id="headN" inputMode="numeric" autoComplete="off" value={n} onChange={(e) => { setN(e.target.value); setOut(null); }} aria-describedby="headOut" /></div>
        <div className="field" style={{ margin: 0, flex: "1 1 260px", maxWidth: 560 }}><label htmlFor="headHash">Hash</label><input className="input num" id="headHash" autoComplete="off" spellCheck={false} value={hash} onChange={(e) => { setHash(e.target.value); setOut(null); }} aria-describedby="headOut" /></div>
        <button className="btn btn-secondary sm" disabled={!can || busy || !n.trim() || !hash.trim()} onClick={go}><Icon name="check" />Check</button>
      </div>
      <p id="headOut" role="status" className="field help" style={{ margin: 0, maxWidth: "none", display: out ? "flex" : "none", gap: 6, color: out?.ok ? "var(--ok-ink)" : "var(--bad-ink)" }}>{out ? <><Icon name={out.ok ? "check" : "alert"} />{out.text}</> : null}</p>
    </div></div>
  );
}

/** LOG-05: checks a signed checkpoint the platform stored or emailed. The server verifies the signature, then only this company's line;
 *  other companies' lines are never checked here or shown. The demonstration build has no key, so it says so instead of imitating it. */
function CheckCheckpoint({ can }: { can: boolean }) {
  const [text, setText] = useState(""); const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ ok: boolean; text: string } | null>(null);
  const go = async () => {
    setBusy(true); setOut(null);
    try {
      const r = await checkSignedCheckpoint(text);
      if (!("kid" in r)) setOut({ ok: false, text: r.message });
      else if (!r.line) setOut({ ok: false, text: r.message ?? "This checkpoint has no line for your company." });
      else setOut({ ok: r.intact, text: `Signature valid (key ${r.kid}, made ${r.createdAt.slice(0, 16).replace("T", " ")} UTC). ${r.line.label}: ${r.line.text}` });
    } catch (e) { setOut({ ok: false, text: uiMessage(e) }); }
    finally { setBusy(false); }
  };
  return (
    <div className="card"><div className="c-head"><h2>Check a signed checkpoint</h2></div><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {API_ON ? (
        <>
          <p className="field help" style={{ margin: 0, maxWidth: "none" }}>Selvara signs the head of every audit log once a day with a key kept outside its database, and keeps the signed checkpoint outside the database too. With a checkpoint from Selvara, this checks its signature and then that your company&apos;s log still contains the entry it names, unchanged and verifiable up to it. Only your company&apos;s line is checked or shown. The check is recorded in the log.</p>
          <CheckpointInput id="wsCheckpoint" value={text} onChange={(v) => { setText(v); setOut(null); }} describedBy="cpOut" />
          <div><button className="btn btn-secondary sm" disabled={!can || busy || !text.trim()} onClick={go}><Icon name="shieldcheck" />Check checkpoint</button></div>
          <p id="cpOut" role="status" className="field help" style={{ margin: 0, maxWidth: "none", display: out ? "flex" : "none", gap: 6, color: out?.ok ? "var(--ok-ink)" : "var(--bad-ink)" }}>{out ? <><Icon name={out.ok ? "check" : "alert"} />{out.text}</> : null}</p>
        </>
      ) : <p className="field help" role="note" style={{ margin: 0, maxWidth: "none", display: "flex", gap: 6 }}><Icon name="help" />{CHECKPOINT_DEMO_NOTE}</p>}
    </div></div>
  );
}

/** Hashes in the links table: 8 characters (the full value is in the cell's title). */
const short = (h: string) => (h && h.length > 8 ? h.slice(0, 8) + "…" : h);

/** How each state of the chain looks: always an icon and words, never colour alone. */
const STATE = {
  unchecked: { bg: "var(--surface-2)", ink: "var(--ink-2)", icon: "clock", title: "Not verified yet", cls: "neutral", chip: "clock", word: "Not verified yet" },
  intact: { bg: "var(--ok-bg)", ink: "var(--ok-ink)", icon: "check", title: "Chain intact", cls: "ok", chip: "check", word: "Intact" },
  broken: { bg: "var(--bad-bg)", ink: "var(--bad-ink)", icon: "alert", title: "Chain broken — tampering detected", cls: "bad", chip: "x", word: "Broken" },
} as const;
const LINK = { sealed: <Chip cls="ok" icon="check">Sealed</Chip>, broken: <Chip cls="bad" icon="x">Broken</Chip>, unchecked: <Chip cls="neutral" icon="clock">Not checked yet</Chip> };

/** Prototype: wsChainView. The algorithm row says FNV-1a (the source said "SHA-256 (demo)", which was inaccurate; see checklist). */
/** `can`: a Company Admin. Someone who only reads the log sees the state of the chain, without the checks (each one is recorded in the log). */
export function ChainView({ chain, onVerify, can }: { chain: ReturnType<typeof chainStatus>; onVerify: () => void; can: boolean }) {
  const look = STATE[chain.state]; const checked = API_ON && chain.state !== "unchecked" ? checkedText(chain) : "";
  const genesis = WS_AUDIT.length ? (API_ON ? WS_AUDIT[0].prev.slice(0, 16) + "…" : WS_AUDIT[0].prev) : "—";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="card" style={{ boxShadow: "none", background: look.bg, borderColor: "transparent" }}>
        <div className="c-body" style={{ display: "flex", flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
          <Icon name={look.icon} style={{ color: look.ink }} />
          <div style={{ flex: "1 1 240px", minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: "var(--type-title-lg-size)", color: look.ink }} role="status">{look.title}</div>
            <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--ink-2)", overflowWrap: "anywhere" }}>{checked ? `${checked}.` : chain.state === "unchecked" ? (can ? "Verify the chain to check its entries." : "A Company Admin verifies the chain.") : `${WS_AUDIT.length} entries sealed.`} Anchored head: <span className="num">{wsLastHash()}</span></div>
          </div>
          {can ? <button className="btn btn-primary sm" onClick={onVerify}><Icon name="check" />Verify chain</button> : null}
        </div>
      </div>
      <p className="field help" style={{ margin: 0, maxWidth: "none" }}>{API_ON ? `The server seals every entry with SHA-256 over its fields and the previous entry's hash, per company, and the database refuses any change or deletion.${can ? " Verify chain asks the database to recompute the whole chain." : ""}` : DEMO_HASH_NOTE}</p>
      {can ? <><CheckHead can={can} /><CheckCheckpoint can={can} /></> : null}
      <div className="panels" style={{ gridTemplateColumns: "1.5fr 1fr", alignItems: "stretch" }}>
        <div className="card"><div className="c-head"><h2>How the chain of evidence works</h2></div><div className="c-body"><ul style={{ margin: 0, paddingLeft: 18, lineHeight: "var(--type-leading-list)", color: "var(--ink-2)", fontSize: "var(--type-body-sm-size)" }}>
          <li>Each workspace event records the time, actor, action, target and category, and the GDPR Article 30 processing activity it belongs to.</li>
          <li>Each entry is sealed by hashing its fields plus the previous entry&apos;s hash, so any later edit or deletion breaks every hash after it.</li>
          <li>The log is append-only. Verifying walks the chain from the genesis hash to the newest entry and checks that it is the head the log keeps, so removing the newest entries is detected too.</li>
        </ul></div></div>
        <div className="card"><div className="c-head"><h2>Chain summary</h2></div><div className="c-body"><dl className="meta-grid">
          <dt>Status</dt><dd><Chip cls={look.cls} icon={look.chip}>{look.word}</Chip></dd>
          {API_ON ? <><dt>Entries checked</dt><dd className="num">{chain.checked ?? "Not known"}</dd><dt>Added since</dt><dd className="num">{chain.since ?? "Not known"}</dd></> : <><dt>Entries sealed</dt><dd className="num">{WS_AUDIT.length}</dd></>}<dt>Genesis hash</dt><dd className="num">{genesis}</dd>
          <dt>Anchored head</dt><dd className="num">{API_ON ? wsLastHash().slice(0, 16) + "…" : wsLastHash()}</dd><dt>Algorithm</dt><dd>{API_ON ? "SHA-256 (server, per company)" : "FNV-1a 32-bit (demo, not cryptographic)"}</dd>
        </dl></div></div>
      </div>
      <div className="card"><div className="c-head"><h2>Chain links</h2><span className="tag" style={{ marginLeft: "auto" }}>{WS_AUDIT.length} entries</span></div>
        <div className="c-body flush scroll" style={{ padding: 0 }}>
          <Table cols={[{ t: "#" }, { t: "Link" }, { t: "Time" }, { t: "Actor" }, { t: "Action" }, { t: "Target" }, { t: "Prev hash" }, { t: "Entry hash" }]} minw={820}>
            {WS_AUDIT.map((l, i) => ({ l, i })).reverse().map(({ l, i }) => (
              <tr key={l.seq}>
                <td className="num" style={{ color: "var(--muted)" }}>{l.seq}</td>
                <td>{LINK[linkState(l, i)]}</td>
                <td className="num" style={{ color: "var(--muted)" }}><When at={entryInstant(l)} stack /></td>
                <td className="strong" style={{ whiteSpace: "nowrap" }}>{l.actor}</td><td className="num">{l.action}</td><td>{l.target}</td>
                <td className="num" title={l.prev} style={{ color: "var(--muted)", fontSize: "var(--type-caption-size)" }}>{short(l.prev)}</td><td className="num" title={l.hash} style={{ fontSize: "var(--type-caption-size)" }}>{short(l.hash)}</td>
              </tr>
            ))}
          </Table>
        </div></div>
    </div>
  );
}
