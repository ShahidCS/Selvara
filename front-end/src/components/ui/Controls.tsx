import { Children, Fragment, useEffect, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { CHOICE_EVENT, RESTORE_EVENT } from "@/lib/restoreEvent";

/** Toggle switch (`role="switch"`). The label is always visible text; the state is also written (On or Off) so it never rests on position or colour alone. */
export function Switch({ checked, onChange, label, id, disabled, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; id?: string; disabled?: boolean; hint?: string }) {
  return (
    <div className="sw-row">
      <span className="sw-txt"><span id={id ? id + "-l" : undefined}>{label}</span>{hint ? <span className="sw-hint">{hint}</span> : null}</span>
      <button type="button" role="switch" id={id} aria-checked={checked} aria-labelledby={id ? id + "-l" : undefined} aria-label={id ? undefined : label} disabled={disabled}
        className="sw" onClick={() => onChange(!checked)}>
        <span className="sw-knob" aria-hidden="true" /><span className="sw-state">{checked ? "On" : "Off"}</span>
      </button>
    </div>
  );
}

/** Segmented control for choosing one value (`radiogroup`). Arrow keys move and select; only the selected segment is in the tab order.
 *  Use `tablist` instead when the control switches panels of content. */
export function Segmented<V extends string>({ value, options, onChange, label }: { value: V; options: { value: V; label: ReactNode; text?: string }[]; onChange: (v: V) => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return; e.preventDefault();
    const n = (i + d + options.length) % options.length;
    onChange(options[n].value);
    (ref.current?.querySelectorAll<HTMLElement>('[role="radio"]')[n])?.focus();
  };
  return (
    <div className="seg" role="radiogroup" aria-label={label} ref={ref}>
      {options.map((o, i) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} aria-label={o.text} tabIndex={o.value === value ? 0 : -1} onClick={() => onChange(o.value)} onKeyDown={(e) => move(e, i)}>{o.label}</button>
      ))}
    </div>
  );
}

/** Loading placeholder: shimmering blocks in a busy live region. Replace it with the real content when data resolves. */
export function Skeleton({ rows = 3, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div className="skeleton" aria-busy="true" aria-live="polite">
      <span className="vh">{label}</span>
      <div className="skel sk-line" style={{ width: "40%" }} />
      {Array.from({ length: rows }, (_, i) => <div key={i} className="skel sk-row" />)}
    </div>
  );
}

export interface ListboxOption { value: string; label: string; /** Shown but not choosable, with the reason (G3: a role that cannot be assigned here). */ disabled?: string }
/** G1: the shared single-choice list, for use in modals and forms instead of a native <select>. The list opens in the page flow directly
 *  under the field, so it never covers the dialog's title or content. Keyboard: Enter, Space or ArrowDown opens; ArrowUp/ArrowDown, Home and
 *  End move; Enter or Space chooses; Esc or Tab closes (Esc does not close the dialog while the list is open). A disabled option shows why. */
export function Listbox({ id, label, value, options, onChange, describedBy, invalid, disabled, className, title, focusFirst, placeholder }: { id: string; /** Accessible name. Leave out when a <label htmlFor={id}> names the field (SelectList does). */ label?: string; value: string; options: ListboxOption[]; onChange: (v: string) => void; describedBy?: string; invalid?: boolean; disabled?: boolean; className?: string; title?: string; /** data-focus: the dialog focuses this field first. */ focusFirst?: boolean; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const found = options.findIndex((o) => o.value === value);
  const cur = Math.max(0, found);
  const [act, setAct] = useState(cur);
  const btn = useRef<HTMLButtonElement>(null); const list = useRef<HTMLUListElement>(null);
  useEffect(() => { if (open) list.current?.focus(); }, [open]);
  // the choice kept when a session ended comes back like a typed text does (lib/sessionEnd.ts), if the list still offers it
  useEffect(() => {
    const el = btn.current; if (!el) return;
    const back = (e: Event) => { const o = options.find((x) => x.value === (e as CustomEvent<unknown>).detail); if (o && !o.disabled && !disabled && o.value !== value) flushSync(() => onChange(o.value)); };
    el.addEventListener(RESTORE_EVENT, back); return () => el.removeEventListener(RESTORE_EVENT, back);
  });
  const show = () => { setAct(cur); setOpen(true); };
  const close = (refocus = true) => { setOpen(false); if (refocus) btn.current?.focus(); };
  const pick = (i: number) => { const o = options[i]; if (!o || o.disabled) return; btn.current?.dispatchEvent(new CustomEvent(CHOICE_EVENT, { bubbles: true })); onChange(o.value); close(); };
  const step = (from: number, d: 1 | -1) => { let i = from; for (let n = 0; n < options.length; n++) { i = (i + d + options.length) % options.length; if (!options[i].disabled) return i; } return from; };
  const onBtnKey = (e: KeyboardEvent) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); show(); } };
  const onListKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setAct((a) => step(a, 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setAct((a) => step(a, -1)); }
    else if (e.key === "Home") { e.preventDefault(); setAct(step(options.length - 1, 1)); }
    else if (e.key === "End") { e.preventDefault(); setAct(step(0, -1)); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(act); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "Tab") close(false);
  };
  const chosen = found >= 0 ? options[found] : null;
  const shown = chosen?.label || placeholder || "";
  return (
    <div className="lb" data-lb-open={open ? "" : undefined}>
      <button ref={btn} type="button" id={id} data-lb-value={value} className={`input lb-btn${invalid ? " bad" : ""}${className ? " " + className : ""}`} aria-haspopup="listbox" aria-expanded={open} aria-controls={`${id}-list`} aria-label={label ? `${label}: ${shown}` : undefined}
        aria-describedby={describedBy} disabled={disabled} title={title} data-focus={focusFirst ? "" : undefined} onClick={() => (open ? close() : show())} onKeyDown={onBtnKey}>
        <span className="lb-v">{shown}</span><svg className="lb-chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
      </button>
      {open ? (
        <ul ref={list} id={`${id}-list`} className="lb-list" role="listbox" aria-label={label} aria-labelledby={label ? undefined : id} tabIndex={-1} aria-activedescendant={`${id}-o${act}`} onKeyDown={onListKey} onBlur={(e) => { if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node)) setOpen(false); }}>
          {options.map((o, i) => (
            <li key={o.value} id={`${id}-o${i}`} role="option" aria-selected={o.value === value} aria-disabled={o.disabled ? true : undefined} data-active={i === act ? "" : undefined}
              onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)} onMouseEnter={() => !o.disabled && setAct(i)}>
              <span className="lb-ol">{o.label}</span>{o.disabled ? <span className="lb-why">{o.disabled}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** G1: drop-in for a native <select> inside dialogs: the same props (value, onChange with e.target.value, id, disabled, aria-describedby) and
 *  the same <option> children, rendered as the shared Listbox, so the list opens under the field and never covers the dialog. Name it with a
 *  <label htmlFor={id}> as before. Each <option>'s value (or its text) and disabled are kept. */
type OptEl = { props: { value?: string | number; children?: ReactNode; disabled?: boolean } };
const textOf = (n: ReactNode): string => (n === null || n === undefined || typeof n === "boolean" ? "" : Array.isArray(n) ? n.map(textOf).join("") : typeof n === "object" ? textOf((n as { props?: { children?: ReactNode } }).props?.children) : String(n));
/** A4 (C2-34): the <option> elements inside `children`, expanding fragments and small option components (`<ScaleOpts />`, a function that
 *  returns options and uses no hooks), so a list built from a component is not empty. Class components and anything else are skipped. */
export function optionElements(children: ReactNode, depth = 0): OptEl[] {
  if (depth > 4) return [];
  return Children.toArray(children).flatMap((c) => {
    if (!c || typeof c !== "object" || !("props" in c)) return [];
    const el = c as unknown as OptEl & { type: unknown };
    if (typeof el.type === "string") return [el]; // an <option> (any host element counts, as before)
    if (el.type === Fragment) return optionElements(el.props.children, depth + 1);
    if (typeof el.type === "function" && !(el.type as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent)
      return optionElements((el.type as (p: unknown) => ReactNode)(el.props), depth + 1);
    return [];
  });
}
export function SelectList({ id, value, onChange, children, disabled, className, title, "aria-describedby": describedBy, "aria-label": ariaLabel, "aria-invalid": invalid, "data-focus": focus }: {
  id: string; value: string | number; onChange?: (e: { target: { value: string } }) => void; children: ReactNode; disabled?: boolean; className?: string; title?: string;
  "aria-describedby"?: string; "aria-label"?: string; "aria-invalid"?: boolean | "true" | "false"; "data-focus"?: boolean | string;
}) {
  const options: ListboxOption[] = optionElements(children).map((el) => {
    const label = textOf(el.props.children);
    return { value: el.props.value !== undefined ? String(el.props.value) : label, label: label || "—", disabled: el.props.disabled ? "Not available" : undefined };
  });
  return <Listbox id={id} label={ariaLabel} value={String(value)} options={options} disabled={disabled} className={className} title={title} describedBy={describedBy}
    invalid={invalid === true || invalid === "true"} focusFirst={focus !== undefined && focus !== false} onChange={(v) => onChange?.({ target: { value: v } })} />;
}

/** EDGE-11: a button whose action takes time (a save over a slow connection). While the action runs it is disabled and busy, and a second click
 *  (also one in the same render, through a ref) does nothing, so a slow save is never sent twice. */
/** Runs `fn` unless a run is already in flight (the flag is a ref, so it holds within one render); reports busy on and off. */
export async function oneAtATime(flag: { current: boolean }, fn: () => unknown, busy: (on: boolean) => void = () => {}): Promise<void> {
  if (flag.current) return; flag.current = true; busy(true);
  try { await fn(); } finally { flag.current = false; busy(false); }
}
export function BusyButton({ onClick, children, className = "btn btn-primary", busyLabel, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & { onClick: () => unknown; busyLabel?: string }) {
  const [busy, setBusy] = useState(false); const inFlight = useRef(false);
  const run = () => oneAtATime(inFlight, onClick, setBusy);
  return <button type="button" {...rest} className={className} data-busy-owner="" disabled={busy || rest.disabled} aria-busy={busy || undefined} onClick={run}>{busy && busyLabel ? busyLabel : children}</button>;
}
