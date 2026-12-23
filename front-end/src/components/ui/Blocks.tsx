import { createContext, ReactNode, useEffect, useId, useRef, useState } from "react";
import { Presence } from "./Presence";
import Link from "next/link";
import { Icon } from "./Icon";
import { TITLE } from "@/lib/rbac";

/** Standardised delta indicator under a KPI. */
export function Delta({ tone, text, dir }: { tone: "good" | "bad" | "flat"; text: string; dir?: "up" | "down" | "" }) {
  const cls = tone === "good" ? "up" : tone === "bad" ? "down" : "flat";
  const ico = dir === "up" ? "trendup" : dir === "down" ? "trenddown" : "";
  return <div className={`d ${cls}`}>{ico ? <Icon name={ico} /> : null}<span>{text}</span></div>;
}
export const KPI_TONE: Record<string, [string, string]> = {
  accent: ["var(--accent-ink)", "var(--accent-weak)"], good: ["var(--ok-ink)", "var(--ok-bg)"], bad: ["var(--bad-ink)", "var(--bad-bg)"],
  warn: ["var(--warn-ink)", "var(--warn-bg)"], info: ["var(--info-ink)", "var(--info-bg)"], neutral: ["var(--ink-2)", "var(--surface-2)"],
};
export function Kpi({ icon, label, value, tone = "neutral", sub, ...rest }: { icon: string; label: string; value: string | number; tone?: string; sub?: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  const T = KPI_TONE[tone] || KPI_TONE.neutral;
  return (
    <div className="kpi" {...rest}>
      <div className="kpi-top"><span className="kpi-ico" style={{ color: T[0], background: T[1] }}><Icon name={icon} /></span><span className="kpi-lbl">{label}</span></div>
      <div className="v">{String(value)}</div>
      {sub == null || sub === "" ? null : typeof sub === "string" ? <div className="kpi-sub">{sub}</div> : sub}
    </div>
  );
}
export interface Col { t: string; r?: boolean }
/** Generic table. `rows` are <tr> elements. Wraps in a horizontally scrolling container with an edge-shadow affordance. */
export function Table({ cols, children, minw, label }: { cols: Col[]; children: ReactNode; minw?: number; /** B4: names the scrolling region ("Rate limits, scrollable"), so two tables on a page are told apart. */ label?: string }) {
  const mw = minw || (cols.length > 4 ? cols.length * 118 : 0);
  const last = cols[cols.length - 1]; const actsLast = !!last && (!last.t || last.t === "Actions");
  // a region that scrolls must be reachable by keyboard (WCAG 2.1.1); one that fits is not an extra tab stop
  const ref = useRef<HTMLDivElement>(null); const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const check = () => setScrolls(el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} className="tbl-wrap" tabIndex={scrolls ? 0 : undefined} role={scrolls ? "region" : undefined} aria-label={scrolls ? `${label || "Table"}, scrollable` : undefined} style={mw ? ({ ["--tmw" as string]: `${mw}px` } as React.CSSProperties) : undefined}>
      {/* F-32: when the table scrolls sideways (phones), an Actions column at the end sticks to the right edge, so Approve, Reject or Reset MFA
          stay in view instead of off-screen. The table keeps its table semantics (no card layout). */}
      <table className={`tbl${scrolls && actsLast ? " act-sticky" : ""}`}>
        <thead><tr>{cols.map((c, i) => <th key={i} scope="col" className={c.r ? "r" : ""}>{c.t || <span className="vh">Actions</span>}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
/** Page scaffold: title/subtitle come from the module registry (TITLE) unless overridden. */
/* Record and form pages (those with `back`) show who else has the record open. */
/** The page header's action area, where a form's actions are placed (FormActions). */
export const PageActsSlot = createContext<HTMLElement | null>(null);
/** An explanation kept out of the way: an (i) button whose text shows on hover, on keyboard focus and on a tap (the tap focuses it); Escape
 *  puts it away. The text is the button's description, so a screen reader reads it with the button. `end`: open towards the start, for a
 *  button near the right edge. */
export function InfoTip({ label = "About this", end, below, children }: { label?: string; end?: boolean; /** Opens under the icon, ending at its right edge: for a narrow card at the edge of the page. */ below?: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <span className={`infotip${end ? " end" : ""}${below ? " below" : ""}`}>
      <button type="button" className="infotip-b" aria-label={label} aria-describedby={id} onKeyDown={(e) => { if (e.key === "Escape") e.currentTarget.blur(); }}><Icon name="info" /></button>
      <span role="tooltip" id={id} className="infotip-t">{children}</span>
    </span>
  );
}
export function Page({ mod, title, sub, acts, back, status, eyebrow, rid, subShown, children }: { mod?: string; /** Module pages keep the line that says what the page is for behind an (i) beside the title; `subShown` keeps it in view (the Overview's posture line, which is the page's news, not its description). A record or form page (one with `back`) always shows its line. */ subShown?: boolean; /** Record pages: the record's own ID, shown as a tag beside the title; the title then runs to two lines at most (the full title is its tooltip). The line under the title carries only what the Details card does not. */ rid?: string; title?: string; sub?: ReactNode; acts?: ReactNode; /** A small line above the title (the date on the Overview). */ eyebrow?: string; /** Record pages: a link back to the list, shown above the title. */ back?: { href: string; label: string }; /** Record pages: the status chip, shown beside the title. */ status?: ReactNode; children: ReactNode }) {
  const [t, s] = mod ? TITLE[mod] || ["", ""] : ["", ""];
  const T = title ?? t, S = sub ?? s;
  const hideSub = !back && !subShown; // a module page: the description sits behind the (i)
  // R29: a form's actions (Cancel, Save, Create) render here, in the header that stays in view while the form scrolls
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [hasFormActs, setHasFormActs] = useState(false);
  useEffect(() => { if (!slot) return; const check = () => setHasFormActs(!!slot.querySelector(".form-acts-top")); check(); const mo = new MutationObserver(check); mo.observe(slot, { childList: true }); return () => mo.disconnect(); }, [slot]);
  return (
    <PageActsSlot.Provider value={slot}>
    <div className="page">
      <div className="page-head">
        {back ? <Link className="back-round" href={back.href} aria-label={`Back to ${back.label}`} title={`Back to ${back.label}`}><Icon name="back" /></Link> : null}
        <div className="pt">{eyebrow ? <div className="page-eyebrow">{eyebrow}</div> : null}{rid ? <div className="rec-head"><span className="tag num rec-id">{rid}</span><h1 className="rec-title" title={T}>{T}</h1>{status}</div> : status ? <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}><h1>{T}</h1>{status}</div> : hideSub && S ? <div className="page-title"><h1>{T}</h1><InfoTip label={`About ${T}`}>{S}</InfoTip></div> : <h1>{T}</h1>}{S && !hideSub ? <div className="sub">{S}</div> : null}</div>
        <div className="acts" ref={setSlot} hidden={!acts && !hasFormActs}>{acts}</div>
      </div>
      {back ? <Presence /> : null}
      {children}
    </div>
    </PageActsSlot.Provider>
  );
}
/** C1-C4: the one grid for side-by-side cards (dashboard panels, connector cards, account cards, settings sections). Up to `cols` cards per
 *  row, all one width, with the shared gap; cards in a row stretch to the same height; a short last row grows to fill the width, so no card
 *  is left alone beside an empty gap. Below the narrowest card width (--card-min) it wraps to fewer columns. */
/** `capped` (dashboard panels): each card body stops at --panel-max and scrolls inside, so one long list cannot stretch the whole row and leave
 *  its neighbours mostly blank (C4). */
export function CardGrid({ cols = 3, capped, label, tour, children }: { cols?: 2 | 3 | 4; capped?: boolean; label?: string; tour?: string; children: ReactNode }) {
  return <div className="cgrid" data-cols={cols} data-capped={capped ? "" : undefined} role={label ? "group" : undefined} aria-label={label} data-tour={tour}>{children}</div>;
}
/** F5: one settings row. Title and description on the left; the control column on the right, at a fixed width and aligned to the title,
 *  holding the current status first and the action under it. On a narrow screen the control goes under the text. */
export function SettingsRow({ title, control, children, id }: { title: string; control: ReactNode; children?: ReactNode; id?: string }) {
  return (
    <div className="set-row" role="group" aria-labelledby={id}>
      <div className="set-txt"><div className="set-t" id={id}>{title}</div>{children}</div>
      <div className="set-ctl">{control}</div>
    </div>
  );
}
/** An empty list or panel: icon, title and one line. `compact` is the one-line form inside a card or under a short note. */
export function Empty({ icon = "search", title, children, action, compact }: { icon?: string; title: string; children?: ReactNode; action?: ReactNode; compact?: boolean }) {
  if (compact) return <div className="empty compact" role="status"><div className="ei"><Icon name={icon} /></div><div><h4>{title}</h4>{children ? <p>{children}</p> : null}</div>{action}</div>;
  return <div className="empty"><div className="ei"><Icon name={icon} /></div><h4>{title}</h4>{children ? <p>{children}</p> : null}{action}</div>;
}

/** Props that make a non-button element keyboard-operable (Enter / Space), for rows and cards that the prototype made clickable with onclick. */
export function activate(fn: () => void) {
  return {
    role: "button" as const, tabIndex: 0, onClick: fn,
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(); } },
  };
}

/** C1 (B2-61): structured facts (version, owner, approval date, region) as labelled pairs instead of a middle-dot string. Pairs wrap whole. */
export function Facts({ items, className }: { items: [string, ReactNode][]; className?: string }) {
  const shown = items.filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== false);
  if (!shown.length) return null;
  return <dl className={`facts${className ? " " + className : ""}`}>{shown.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}
