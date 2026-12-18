import { SETTINGS_KEYS, settingsHome } from "./SettingsMenu";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/router";
import Link from "next/link";
import { BrandMark, Icon } from "@/components/ui";
import { appStore, getModState, persist, setModState, useApp, useData, useModVersion } from "@/lib/store";
import { API_ON, NAV, allowedSpaces, modAllowed, roleOf } from "@/lib/rbac";
import { countFor } from "@/lib/counts";
import { SUBNAV, subNavFor } from "@/lib/subnav";
import { useGo, useRoute } from "@/lib/route";
import { useAnchorWatch } from "@/hooks/useAnchorWatch";
import { landingPath } from "@/lib/rbac";

/** Tooltip / sub-menu flyout for the collapsed rail. Portal-positioned (position: fixed), so it is never clipped. */
function NavTip({ tip, onEnter, onLeave, go, hide }: { tip: { anchor: HTMLElement; label: string; parent?: string } | null; onEnter: () => void; onLeave: () => void; go: (p: string) => void; hide: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const route = useRoute();
  useModVersion();
  const place = useCallback(() => {
    if (!tip || !ref.current) { setPos(null); return; }
    const a = tip.anchor.getBoundingClientRect(); const tb = ref.current.getBoundingClientRect();
    let top = Math.round(a.top + a.height / 2 - tb.height / 2);
    top = Math.max(8, Math.min(top, window.innerHeight - tb.height - 8));
    setPos({ left: Math.round(a.right + 10), top });
  }, [tip]);
  useEffect(place, [place]);
  // the rail scrolls, or the window changes size, while it is shown: it stays beside its item
  useAnchorWatch(!!tip, () => tip?.anchor ?? null, place);
  const role = useApp((x) => x.role);
  const sn = tip?.parent ? subNavFor(tip.parent, role) : null;
  const cur = sn ? getModState(sn.stateKey, sn.initial) : null;
  const onMod = !!tip?.parent && route.mod === tip.parent;
  return (
    <div id="navtip" ref={ref} className={`${tip && pos ? "show" : ""}${sn ? " flyout" : ""}`}
      role={tip ? (sn ? "menu" : "tooltip") : undefined} aria-hidden={tip ? undefined : true} onMouseEnter={onEnter} onMouseLeave={onLeave}
      style={{ left: pos?.left ?? -999, top: pos?.top ?? -999, pointerEvents: sn && tip ? "auto" : "none" }}>
      {tip ? (sn ? (
        <>
          <div className="ft-h">{tip.label}</div>
          {sn.items.map(([tk, tl]) => (
            <button key={tk} role="menuitem" className={`ft-i${onMod && cur === tk ? " active" : ""}`}
              onClick={() => { setModState(sn.stateKey, tk); appStore.set({ navOpen: tip.parent! }); hide(); if (!onMod) go(`/${route.space}/${tip.parent}`); }}>
              <span className="fd" />{tl}
            </button>
          ))}
        </>
      ) : tip.label) : null}
    </div>
  );
}

export function Sidebar() {
  const go = useGo();
  const router = useRouter();
  const route = useRoute();
  useData(); // nav counts follow DATA
  useModVersion(); // sub-nav highlight follows module tabs
  const s = useApp((x) => x);
  // the Help centre and Your account belong to no space: show the person's own (platform staff have only the Admin Console)
  const space = route.space === "admin" || (route.space === "auth" && !allowedSpaces(s.role).includes("ws")) ? "admin" : "ws";
  const spaces = allowedSpaces(s.role);
  type Tip = { anchor: HTMLElement; label: string; parent?: string };
  const tipKey = `${s.collapsed}|${route.mod}`;
  const [tipState, setTipState] = useState<{ tip: Tip; key: string } | null>(null);
  const tip = tipState && tipState.key === tipKey ? tipState.tip : null;
  const setTip = (t: Tip | null) => setTipState(t ? { tip: t, key: tipKey } : null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastMod = useRef<string | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const scrollTop = useRef(0);
  const hide = () => { clearTimeout(timer.current); setTip(null); };

  // accordion auto-opens the active module (and closes a stale one) only when the route changes
  useEffect(() => {
    if (route.mod !== lastMod.current) {
      lastMod.current = route.mod;
      appStore.set({ navOpen: SUBNAV[route.mod] ? route.mod : null });
    }
  }, [route.mod]);
  useEffect(() => { if (navRef.current) navRef.current.scrollTop = scrollTop.current; });
  useEffect(() => { clearTimeout(timer.current); }, [s.collapsed, route.mod]); // cancel a pending flyout; a shown one is dropped by tipKey
  // mobile drawer: focus moves into it on open (the active module, or the close button) and stays inside until it closes; then it goes back to the
  // menu button. While closed it is visibility:hidden below the mobile breakpoint (portal.css), so its links are out of the tab order.
  const asideRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!s.mobOpen) return;
    const el = asideRef.current; if (!el) return;
    const prev = document.activeElement as HTMLElement | null;
    const id = requestAnimationFrame(() => { (el.querySelector<HTMLElement>(".nav-item.active") || el.querySelector<HTMLElement>(".sb-close"))?.focus(); });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = Array.from(el.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"]),a[href]')).filter((x) => x.offsetParent !== null);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1], a = document.activeElement as HTMLElement | null;
      if (!a || !el.contains(a)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && a === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(id); document.removeEventListener("keydown", onKey);
      const a = document.activeElement;
      if (!a || a === document.body || el.contains(a)) (prev?.isConnected ? prev : document.querySelector<HTMLElement>(".hamburger"))?.focus();
    };
  }, [s.mobOpen]);

  const groups = (NAV[space] || []).map((g) => ({ g: g.g, items: g.items.filter((it) => modAllowed(s.role, space, it[0])) })).filter((g) => g.items.length);
  // every group starts open, so each module the role can use is in view; a group the person closes stays closed for the session
  const groupOpen = (g: { g: string; items: readonly (readonly unknown[])[] }) => (g.g in s.groupsOpen ? s.groupsOpen[g.g] !== false : true);
  useEffect(() => {
    if (!router.isReady) return; // asPath is a placeholder until hydrated
    const missing = groups.filter((g) => !(g.g in appStore.get().groupsOpen));
    if (missing.length) appStore.set((x) => ({ groupsOpen: { ...x.groupsOpen, ...Object.fromEntries(missing.map((g) => [g.g, true])) } }));
  });

  const show = (anchor: HTMLElement) => {
    if (!s.collapsed) return;
    const parent = anchor.getAttribute("data-parent") || undefined; const label = anchor.getAttribute("data-tip") || "";
    clearTimeout(timer.current); timer.current = setTimeout(() => setTip({ anchor, label, parent }), 90);
  };
  const onOver = (e: React.MouseEvent) => {
    const it = (e.target as HTMLElement).closest(".nav-item,.space-switch .icon-btn") as HTMLElement | null;
    if (!it || !s.collapsed || tip?.anchor === it) return; show(it);
  };
  const onOut = (e: React.MouseEvent) => {
    const to = e.relatedTarget as Node | null; const el = document.getElementById("navtip");
    if (el && to instanceof Node && (el === to || el.contains(to))) return;
    const it = (e.target as HTMLElement).closest(".nav-item,.space-switch .icon-btn");
    if (it) { clearTimeout(timer.current); timer.current = setTimeout(() => { if (el && el.matches(":hover")) return; setTip(null); }, 120); }
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = Array.from((e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(".nav-item, .subnav.open .subitem")).filter((el) => el.offsetParent !== null);
    const i = rows.indexOf(document.activeElement as HTMLElement); if (i < 0) return; e.preventDefault();
    rows[e.key === "ArrowDown" ? Math.min(i + 1, rows.length - 1) : Math.max(i - 1, 0)].focus();
  };

  const switchSpace = (sp: "ws" | "admin") => {
    if (space === sp || !spaces.includes(sp)) return;
    appStore.set({ groupsOpen: {} }); persist();
    go(sp === "admin" ? "/admin/customers" : "/ws/overview");
  };
  /** The link navigates; this opens its sections (a modified click opens a new tab, and the open sections here are harmless). */
  const openMod = (key: string) => { appStore.set({ navOpen: key }); lastMod.current = null; };
  const toggleParent = (key: string) => { appStore.set({ navOpen: s.navOpen === key ? null : key }); hide(); };
  const navSub = (key: string, tab: string) => {
    const sn = SUBNAV[key]; setModState(sn.stateKey, tab); appStore.set({ navOpen: key }); hide();
    if (route.mod !== key) { lastMod.current = null; go(`/${space}/${key}`); }
  };
  const toggleGroup = (g: string, cur: boolean) => appStore.set({ groupsOpen: { ...s.groupsOpen, [g]: !cur } });
  const other = space === "admin" ? "Company" : "Admin Console";

  return (
    <>
      <aside ref={asideRef} id="sidebar" aria-label="Primary" onMouseOver={onOver} onMouseOut={onOut} onKeyDown={onKey}
        onFocus={(e) => { const it = (e.target as HTMLElement).closest(".nav-item") as HTMLElement | null; if (it && s.collapsed) { clearTimeout(timer.current); setTip({ anchor: it, label: it.getAttribute("data-tip") || "", parent: it.getAttribute("data-parent") || undefined }); } }}
        onBlur={() => { if (s.collapsed) hide(); }}>
        <div className="sb-top">
          <div className="sb-logo">
            <BrandMark />
            <span>Selvara</span>
          </div>
          <button className="icon-btn sb-close" aria-label="Close menu" title="Close menu" onClick={() => appStore.set({ mobOpen: false })}><Icon name="x" /></button>
        </div>
        {spaces.length > 1 ? (
          <div className="space-switch">
            {s.collapsed ? (
              <button className="icon-btn" style={{ width: "100%", height: 36 }} aria-label={`Switch to ${other}`} data-tip={`Switch to ${other}`} onClick={() => switchSpace(space === "admin" ? "ws" : "admin")}>
                <Icon name={space === "admin" ? "frameworks" : "customers"} />
              </button>
            ) : (
              <div className="seg" role="tablist" aria-label="Company or Admin Console">
                <button role="tab" aria-selected={space === "ws"} onClick={() => switchSpace("ws")}><Icon name="frameworks" /><span className="seg-txt">Company</span></button>
                <button role="tab" aria-selected={space === "admin"} onClick={() => switchSpace("admin")}><Icon name="customers" /><span className="seg-txt">Admin Console</span></button>
              </div>
            )}
          </div>
        ) : null}
        <nav ref={navRef} className="sb-nav scroll" aria-label={space === "admin" ? "Admin Console" : "Company"} onScroll={(e) => { scrollTop.current = (e.target as HTMLElement).scrollTop; }}>
          {groups.length === 0 ? (
            <div className="empty" style={{ padding: "24px 12px" }}><div className="ei"><Icon name="shieldcheck" /></div><p>{API_ON ? "Nothing to show here yet for your role. More of Selvara appears here as each part moves to live company data." : "This role has no modules in this space."}</p></div>
          ) : groups.map((g) => {
            if (space === "ws" && g.g === "Settings") {
              // R37: the company's settings are one page with its own menu; the sidebar keeps a single entry, without a group heading
              const home = settingsHome(s.role); if (!home) return null;
              const active = SETTINGS_KEYS.includes(route.mod);
              return (
                <div key={g.g} className="grp grp-solo"><div className="grp-items">
                  <Link href={`/ws/${home}`} className={`nav-item ${active ? "active" : ""}`} data-tip="Settings" aria-current={active ? "page" : undefined}><Icon name="team" className="ico" /><span className="lbl">Settings</span></Link>
                </div></div>
              );
            }
            const open = groupOpen(g);
            return (
              <div key={g.g} className={`grp ${open ? "" : "closed"}`}>
                <button className="grp-title" onClick={() => toggleGroup(g.g, open)} aria-expanded={open}>{g.g}<Icon name="chevd" className="chev" /></button>
                <div className="grp-items">
                  {g.items.map(([key, label, icon]) => {
                    const active = key === route.mod; const c = API_ON ? (key === "work" ? countFor("work") : 0) : countFor(key); /* WS9: My Work's badge is the server's in production (open tasks + policies to acknowledge); the others come from the demonstration data */ const sn = subNavFor(key, s.role);
                    if (sn) {
                      const opened = s.navOpen === key; const subId = "subnav-" + key; const curTab = getModState(sn.stateKey, sn.initial);
                      return (
                        <div key={key} className={`nav-parent ${opened ? "open" : ""}`}>
                          {/* phase 4f (review section 8.1): a module is a link (open in a new tab, middle-click, the address on hover); its sections open with the chevron */}
                          <Link href={`/${space}/${key}`} className={`nav-item ${active ? "active" : ""}`} data-tip={c ? `${label} (${c} need attention)` : label} data-parent={key} aria-current={active ? "page" : undefined} onClick={() => openMod(key)}>
                            <Icon name={icon} className="ico" /><span className="lbl">{label}</span>{c ? <span className="cnt" title={`${c} need attention`}>{c}<span className="vh"> need attention</span></span> : null}
                          </Link>
                          <button className="nav-chev" aria-label={`${opened ? "Hide" : "Show"} ${label} sections`} aria-expanded={opened} aria-controls={subId} onClick={(e) => { e.stopPropagation(); toggleParent(key); }}><Icon name="chevd" /></button>
                          <div className={`subnav ${opened ? "open" : ""}`} id={subId} role="group" aria-label={label} inert={!opened} aria-hidden={opened ? undefined : true}>
                            <div className="subnav-in"><div className="subnav-pad">
                              {sn.items.map(([tk, tl]) => {
                                const sa = active && curTab === tk;
                                return (
                                  <button key={tk} className={`subitem ${sa ? "active" : ""}`} aria-current={sa ? "true" : undefined} tabIndex={opened ? 0 : -1} onClick={() => navSub(key, tk)}>
                                    <span className="sdot" /><span className="slbl">{tl}</span>
                                  </button>
                                );
                              })}
                            </div></div>
                          </div>
                        </div>
                      );
                    }
                    return (
                      <Link key={key} href={`/${space}/${key}`} className={`nav-item ${active ? "active" : ""}`} data-tip={c ? `${label} (${c} need attention)` : label} aria-current={active ? "page" : undefined}>
                        <Icon name={icon} className="ico" /><span className="lbl">{label}</span>{c ? <span className="cnt" title={`${c} need attention`}>{c}<span className="vh"> need attention</span></span> : null}
                      </Link>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>
      </aside>
      <NavTip tip={tip} onEnter={() => clearTimeout(timer.current)} onLeave={hide} go={go} hide={hide} />
    </>
  );
}
export { landingPath, roleOf };
