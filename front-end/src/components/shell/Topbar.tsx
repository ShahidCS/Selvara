import { useEffect } from "react";
import { articleById } from "@/data/helpArticles";
import { startTour, tourHere } from "@/components/kit/Tour";
import { ElevationChip, ServerElevationChip } from "@/components/kit/admin/ElevationChip";
import { AiMark, Icon } from "@/components/ui";
import { approvalsWaiting } from "@/lib/approvalsWaiting";
import { appStore, persist, setModState, useApp, useData, useModVersion } from "@/lib/store";
import { API_ON, TITLE, landingPath, roleOf, allowedSpaces, modAllowed } from "@/lib/rbac";
import { isDemoAccount } from "@/lib/session";
import { signOut, switchCompany } from "@/services/authApi";
import { sodMessage } from "@/lib/approvalFlow";
import { useRouter } from "next/router";
import { notificationsFor, unreadCount } from "@/lib/notifications";
import { CUSTOMERS } from "@/lib/platform";
import { useGo, useRoute } from "@/lib/route";
import { useRecordName } from "@/lib/recordName";
import { ACCOUNT_HOME, accountLabel } from "@/lib/accountSections";
import { useLayer } from "./LayerProvider";
import Link from "next/link";
import { NotificationsBody } from "./NotificationsPanel";

import { refreshNotices, useNoticeFeed } from "@/services/notices";
import { openShortcuts } from "./Shortcuts";
import { canUseAi } from "@/lib/aiUse";

/** Labels for the last breadcrumb segment of a form page (`/ws/policies/P-1/edit`, `/ws/controls/C-1/exception`, `/ws/controls/test/new`). */
/** The Help centre's pages by name: Ask a question, My questions, or the article's title. */
const helpCrumb = (p: string) => (p === "ask" ? "Ask a question" : p === "questions" ? "My questions" : articleById(p)?.title ?? p);
const SUB_LABEL: Record<string, string> = { edit: "Edit", exception: "Request exception", new: "New", reassess: "Reassess", waiver: "Waiver", import: "Import", answer: "Add answer" };
/** The pages of Incidents (and the report form in My Work) that are no record. */
const INCIDENT_PAGES: Record<string, string> = { rules: "Notification rules", decisions: "Breach decisions", "report-incident": "Report an incident" };
const THEME_NAME: Record<string, string> = { auto: "Auto (follows your device)", light: "Light", dark: "Dark" };
/** The approvals pill has its own icon (UI review v0.4 B2), not the AI mark, in the 28px slot the pill's padding is drawn around. */
const APPR_ICON = { width: 28, height: 28, display: "inline-grid", placeItems: "center", flex: "0 0 auto" } as const;

export function Topbar() {
  const route = useRoute(); const go = useGo(); const L = useLayer(); const router = useRouter(); const recordName = useRecordName(route.mod, route.param);
  useData(); useModVersion(); // the unread badge follows data and read state
  const theme = useApp((s) => s.theme); const density = useApp((s) => s.density); const roleId = useApp((s) => s.role);
  const collapsed = useApp((s) => s.collapsed); const mobOpen = useApp((s) => s.mobOpen);
  const company = useApp((s) => s.company); const companies = useApp((s) => s.companies);
  const me = roleOf(roleId);
  // the Help centre and Your account belong to no space: platform staff see them in the Admin Console's terms
  const space = route.space === "admin" || (route.space === "auth" && !me.spaces.includes("ws")) ? "admin" : "ws";
  const feed = useNoticeFeed();
  // production (phase 4a): the server's feed and its unread count, refreshed every minute while the shell is open; the demo derives its own
  const unread = API_ON ? feed.unread : unreadCount(notificationsFor(roleId, space));
  useEffect(() => {
    if (!API_ON) return;
    void refreshNotices();
    const t = window.setInterval(() => { if (document.visibilityState === "visible") void refreshNotices(); }, 60_000);
    return () => window.clearInterval(t);
  }, [roleId, company?.ref]);
  const canAsk = canUseAi(roleId);
  const [title] = TITLE[route.mod] || [route.mod];
  // phase 4f (review section 8.1): the breadcrumb's root is the person's own start page, never a module their role does not open
  const homeHref = landingPath(roleId, space);
  // the company area is named after the company (production: the session's company; demo: the persona's seeded company)
  const companyName = (API_ON ? company?.name : me.tenant ? CUSTOMERS[me.tenant]?.name : null) || "Your company";
  const themeIcon = theme === "dark" ? "moon" : theme === "light" ? "sun" : "auto";

  const nextTheme = theme === "auto" ? "light" : theme === "light" ? "dark" : "auto";
  const cycleTheme = () => {
    const t = nextTheme;
    appStore.set({ theme: t }); persist(); L.toast("Theme: " + THEME_NAME[t]);
  };
  /** Production: another company the person belongs to. The page reloads at the new role's landing page so nothing from the previous company stays. */
  const doSwitch = async (ref: string) => {
    L.closeLayer();
    try { await switchCompany(ref); window.location.assign(landingPath(appStore.get().role, "ws")); } catch (e) { L.toast(sodMessage(e, "Could not switch company"), false); }
  };
  /** Production: the server ends the session first; the page says so while it waits (at most SIGN_OUT_WAIT_MS), then opens the sign-in page. */
  const doSignOut = () => {
    L.closeLayer();
    if (API_ON) L.toast("Signing out…", "info");
    void signOut().then(() => router.replace("/login"));
  };
  const roleMenu = (ev: React.MouseEvent) => {
    L.popover(ev, (close) => (
      <div style={{ maxWidth: 280, maxHeight: "70vh", overflow: "auto" }}>
        <div className="ph" style={{ display: "flex", flexDirection: "column", gap: 2 }}><b style={{ fontWeight: 600, color: "var(--ink)" }}>{me.person}</b><span>{me.name}{isDemoAccount() ? " · Demo account" : ""}</span>{API_ON && company ? <span>{company.name}</span> : null}</div>
        {API_ON && companies.length > 1 ? (
          <>
            <div className="div" />
            <div className="ph" id="co-h">Switch company</div>
            <div role="group" aria-labelledby="co-h">
              {companies.map((c) => (
                <button key={c.ref} role="menuitemradio" aria-checked={c.ref === company?.ref} disabled={c.ref === company?.ref} onClick={() => void doSwitch(c.ref)}>
                  <Icon name={c.ref === company?.ref ? "check" : "blank"} />{c.name}
                </button>
              ))}
            </div>
          </>
        ) : null}
        <div className="div" />
        {modAllowed(roleId, "ws", "work") ? <button role="menuitem" onClick={() => { close(); go("/ws/work"); }}><Icon name="user" />My work</button> : null}
        {/* WS1: Settings › Your account (profile, security, out of office and delegation) */}
        <button role="menuitem" onClick={() => { close(); go(ACCOUNT_HOME); }}><Icon name="user" />Your account</button>
        <button role="menuitemcheckbox" aria-checked={density === "compact"} onClick={() => { const d = density === "compact" ? "comfortable" : "compact"; appStore.set({ density: d }); persist(); close(); L.toast("Density: " + (d === "compact" ? "Compact" : "Comfortable")); }}><Icon name={density === "compact" ? "check" : "blank"} />Compact density</button>
        <button role="menuitem" aria-label={`Theme: ${THEME_NAME[theme] ?? theme}. Change theme`} onClick={() => { close(); cycleTheme(); }}><Icon name={themeIcon} />Theme: {THEME_NAME[theme] ?? theme}</button>
        <button role="menuitem" onClick={() => { close(); openShortcuts(L); }}><Icon name="grid" />Keyboard shortcuts</button>
        <div className="div" />
        <button role="menuitem" onClick={doSignOut}><Icon name="back" />Sign out</button>
      </div>
    ));
  };
  const waiting = approvalsWaiting(roleId);
  const showTour = tourHere(route);
  /** R4: help for this page, the shortcuts and (from the Help centre release) searchable articles. */
  const helpMenu = (ev: React.MouseEvent) => L.popover(ev, (close) => (
    <>
      {showTour ? <button role="menuitem" onClick={() => { close(); startTour(route.mod); }}><Icon name="play" />Take the tour of this page</button> : null}
      <button role="menuitem" onClick={() => { close(); openShortcuts(L); }}><Icon name="grid" />Keyboard shortcuts</button>
      <button role="menuitem" onClick={() => { close(); go("/help"); }}><Icon name="search" />Help centre</button>
      {space === "ws" ? <button role="menuitem" onClick={() => { close(); go("/help/ask"); }}><Icon name="message" />Ask Selvara support</button> : null}
    </>
  ), { label: "Help" });
  const openNotifications = () => L.openDrawer("Notifications", undefined, (close) => <NotificationsBody space={space} go={go} close={close} L={L} />);

  return (
    <header id="topbar">
      <button className="icon-btn hamburger" aria-label="Open menu" title="Open menu" aria-expanded={mobOpen} aria-controls="sidebar" onClick={() => appStore.set({ mobOpen: true })}><Icon name="menu" /></button>
      <button className="icon-btn collapse-btn" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={`${collapsed ? "Expand" : "Collapse"} sidebar (⌘B)`} aria-expanded={!collapsed} aria-controls="sidebar" onClick={() => { appStore.set((s) => ({ collapsed: !s.collapsed })); persist(); }}><Icon name="rows" /></button>
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link href={homeHref}>{space === "admin" ? "Admin Console" : companyName}</Link>
        {route.mod === "billing" && route.param && CUSTOMERS[route.param] ? (
          <>
            <span className="sep"><Icon name="chevron" /></span><Link href="/admin/billing">Billing</Link>
            <span className="sep"><Icon name="chevron" /></span><span className="cur" aria-current="page">{CUSTOMERS[route.param].name}</span>
          </>
        ) : (
          route.param ? (
            <>
              <span className="sep"><Icon name="chevron" /></span><Link href={route.mod === "auth" ? ACCOUNT_HOME : route.space === "auth" ? `/${route.mod}` : `/${route.space}/${route.mod}`}>{title}</Link>
              <span className="sep"><Icon name="chevron" /></span>
              {route.sub && route.mod !== "help" ? <><Link href={route.param === "test" ? `/${route.space}/${route.mod}` : `/${route.space}/${route.mod}/${encodeURIComponent(route.param)}`}>{route.param === "test" ? "Tests" : route.param}</Link><span className="sep"><Icon name="chevron" /></span><span className="cur" aria-current="page">{SUB_LABEL[route.sub] ?? route.sub}</span></>
                : <span className="cur" aria-current="page">{route.mod === "help" ? helpCrumb(route.param) : INCIDENT_PAGES[route.param] && ["incidents", "work"].includes(route.mod) ? INCIDENT_PAGES[route.param] : route.mod === "auth" ? accountLabel(route.param) ?? route.param : route.param === "new" || route.param === "import" || route.param === "answer" ? SUB_LABEL[route.param] : recordName ?? "Details"}</span>}
            </>
          ) : <><span className="sep"><Icon name="chevron" /></span><span className="cur" aria-current="page">{title}</span></>
        )}
      </nav>
      <div className="spacer" />
      <div role="search" aria-label="Site" style={{ display: "contents" }}>
      <button className="top-search" onClick={L.openPalette} aria-label="Jump to a module (Command or Ctrl K)" title="Jump to a module (⌘K)"><Icon name="search" /><span className="ph">Jump to module…</span><span className="kbd">⌘K</span></button>
      </div>
      {space === "admin" ? (API_ON ? <ServerElevationChip /> : <ElevationChip />) : null}
      {canAsk ? <button className="icon-btn ask-ai" aria-label="Ask AI (Command or Ctrl J)" title="Ask AI (⌘J)" onClick={() => { setModState("assistant.from", window.location.pathname); go("/ws/assistant"); }}><AiMark size={20} /></button> : null}
      <button className="icon-btn nbell" aria-label={unread ? `Notifications, ${unread > 9 ? "9+" : unread} unread` : "Notifications"} title="Notifications" aria-haspopup="dialog" onClick={openNotifications}>
        <Icon name="bell" />{unread ? <span className="nbadge" aria-hidden="true">{unread > 9 ? "9+" : unread}</span> : null}
      </button>
      {waiting && route.space === "ws" ? <button className="appr-pill" onClick={() => go("/ws/work?tab=tasks")} aria-label={`${waiting} approval${waiting === 1 ? "" : "s"} waiting for you`}><span aria-hidden="true" style={APPR_ICON}><Icon name="check" width={18} height={18} /></span><span className="appr-t">{waiting} approval{waiting === 1 ? "" : "s"} waiting</span></button> : null}
      <button className="icon-btn" aria-label="Help" title="Help" aria-haspopup="menu" onClick={helpMenu}><Icon name="help" /></button>
      <div className="top-div" aria-hidden="true" />
      {/* the button's name is its own hidden text: a narrow bar and large text show the avatar only (portal.css hides .tu-who). Not an aria-label (WCAG 2.5.3) */}
      <button className="top-user" aria-haspopup="menu" aria-expanded="false" onClick={roleMenu}>
        <span className="avatar" aria-hidden="true">{me.initials}</span>
        <span className="vh">{`Account: ${me.person}, ${me.name}`}</span>
        <span className="tu-who" aria-hidden="true"><b>{me.person}</b><span>{me.name}</span></span>
        <Icon name="chevd" className="tu-chev" />
      </button>
    </header>
  );
}
export { allowedSpaces };
