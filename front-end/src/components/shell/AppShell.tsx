import { SETTINGS_KEYS, SettingsFrame } from "./SettingsMenu";
import { ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { useKeepFocus } from "@/hooks/useKeepFocus";
import { useRouter } from "next/router";
import Head from "next/head";
import { installTabKeys } from "@/lib/tabKeys";
import { appStore, loadPersisted, persist, setModState, useApp, useData } from "@/lib/store";
import { restoreSession, signOut } from "@/lib/session";
import { acct } from "@/lib/accountSecurity";
import { changedSince, clearResume, keepForResume, keptDialog, keptFieldsHere, noteSaved, peekResume, restoreDialog, restoreFields, resumeWaitsFor, snapshot, watchTyping } from "@/lib/sessionEnd";
import { loadWorkspace, openWorkspace, recordVersionFor, wsMeta } from "@/services/ws";
import { companyChange } from "@/lib/pageCompany";
import { IdentityHost, StepUpHost } from "@/components/kit/StepUp";
import { ClosingBanner } from "@/components/kit/ClosingBanner";
import { DelegationBanners } from "@/components/kit/DelegationBanners";
import { accountLabel } from "@/lib/accountSections";
import { confirmSession, watchCompany } from "@/services/authApi";
import { loadDemoZones } from "@/services/timeZone";
import { API_MODE, onChangeSaved, onSessionEnded } from "@/services/http";
import { getWelcome, welcomeText } from "@/lib/accountSecurity";
import { brandAttr } from "@/lib/brand";
import { TEAM_SETTINGS } from "@/services/team";
import { ROLES, TITLE, allowedSpaces, landingPath, modAllowed } from "@/lib/rbac";
import { parseRoute, useGo } from "@/lib/route";
import { useRecordName } from "@/lib/recordName";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";
import { TabBar } from "./TabBar";
import { LayerProvider, useLayer } from "./LayerProvider";
import { Empty, Icon, PageSkeleton } from "@/components/ui";
import { openShortcuts } from "./Shortcuts";
import { TourHost, startTour, tourHere, tourRunning } from "@/components/kit/Tour";
import { tourFor } from "@/data/tours";
import { loadTourPrefs, resetTourPrefs, shouldAutoStart, useTourPrefs } from "@/lib/tours";
import { useLargeText } from "@/hooks/useLargeText";
import { useOnline } from "@/hooks/useOnline";
import { PageBoundary } from "./PageBoundary";
import { CompanyChanged } from "./CompanyChanged";
import { CompanyLink } from "./CompanyLink";
import { KeepFresh } from "./KeepFresh";
import { companyOfLink } from "@/lib/companyLink";
import { canUseAi } from "@/lib/aiUse";

/** Demo: the browser checks its session (expiry, ended elsewhere) when the frame mounts and every 30 seconds. A8: the page and any open form
 *  are read BEFORE the check, so they can be kept if the session turns out to have ended; the sign-in page then says why, and the same person
 *  comes back to this page with the form filled in. Both checks keep why: the session can already have ended when the frame mounts (a
 *  workspace page reloaded after the limit, or the workspace opened again from a page outside it), and that check used to sign out without
 *  keeping it, so the sign-in page said nothing. */
function checkDemoSession() {
  if (!appStore.get().signedIn) { restoreSession(); return; }
  const before = snapshot(); const cur = acct().current;
  restoreSession();
  if (appStore.get().signedIn) return;
  const ss = acct().sessions.find((x) => x.id === cur);
  keepForResume(before, ss?.revokedAt ? `revoked:${ss.revokedWhy || ""}` : ss?.expiresAt && ss.expiresAt <= Date.now() ? (ss.demo ? "demo-limit" : "limit") : "ended");
}

function Frame({ children }: { children: ReactNode }) {
  const router = useRouter(); const go = useGo(); const L = useLayer();
  const s = useApp((x) => x);
  const loadError = useSyncExternalStore(wsMeta.subscribe, () => wsMeta.get().error, () => "");
  const wsLoading = useSyncExternalStore(wsMeta.subscribe, () => !!wsMeta.get().loading, () => false);
  const wsReady = useSyncExternalStore(wsMeta.subscribe, () => !!wsMeta.get().ready, () => false);
  const route = parseRoute(router.asPath); const recordName = useRecordName(route.mod, route.param);
  // production: only the first load of a company and role replaces the page with its skeleton. A refresh after a change keeps the page as it is
  // (an answer, what is typed, the tab and the scroll position stay), but nothing in it can be used until the records are the new ones. A page
  // opened while a refresh runs waits for it, so it never starts from the old records.
  const address = router.asPath.split(/[?#]/)[0]; const [shown, setShown] = useState(address);
  if (!wsLoading && shown !== address) setShown(address);
  const loading = API_MODE === "http" && route.space === "ws" && wsLoading; const waiting = loading && (!wsReady || shown !== address); const refreshing = loading && !waiting;
  useKeepFocus(refreshing);
  const online = useOnline();

  // hydrate persisted role/theme/collapsed once on the client
  // mock mode: the browser restores and checks the session (expiry, ended elsewhere); production: the server confirms its HttpOnly session cookie
  // production: nothing acts on the role this browser remembered (it may be an older role, or another account's) until the server has confirmed
  // the session and sent the real role and company: no redirect, no data request, no page
  const [confirmed, setConfirmed] = useState(API_MODE !== "http");
  // production: whether the server has answered that first check at all (yes or no). Until it has, this browser does not know whether it is
  // signed in, so it must not send anyone to the sign-in page: a redirect made on the remembered "signed out" raced the server's "signed in"
  // and could leave a signed-in person on the sign-in form.
  const [answered, setAnswered] = useState(API_MODE !== "http");
  useEffect(() => installTabKeys(), []); // arrow keys on every tab bar
  // both first checks keep why the session ended, as the later ones do: in production a 401 to this tab while it was signed in (the page and
  // the person are read before it signs out, so the sign-in page says why)
  useEffect(() => { loadPersisted(ROLES.map((r) => r.id)); if (API_MODE === "http") void confirmSession(() => keepForResume(snapshot(recordVersionFor), "ended")).then((ok) => { setConfirmed(ok); setAnswered(true); }); else { checkDemoSession(); loadDemoZones(); } }, []);
  useEffect(() => {
    if (API_MODE === "http") return;
    const iv = setInterval(() => { if (appStore.get().signedIn) checkDemoSession(); }, 30_000);
    return () => clearInterval(iv);
  }, []);
  // production: a 401 from the API means the server ended the session (idle or absolute limit, or ended elsewhere)
  useEffect(() => {
    if (API_MODE !== "http") return;
    onSessionEnded(() => { if (!appStore.get().signedIn) return; keepForResume(snapshot(recordVersionFor), "ended"); signOut(false); });
    onChangeSaved(noteSaved);
    return () => { onSessionEnded(null); onChangeSaved(null); };
  }, []);
  useEffect(() => watchTyping(), []);
  // after signing in again: the kept form values go back into the same page once its form has rendered
  const path = router.asPath;
  useEffect(() => {
    // the store, not only this render: when the frame mounts on a session that has ended, the check above signs out and keeps why in the same
    // commit, and this render still says signed in; reading the record here would delete what the sign-in page needs
    if (!s.signedIn || !confirmed || !appStore.get().signedIn) return;
    const here = window.location.pathname + window.location.search;
    if (!resumeWaitsFor(here)) { if (peekResume()) clearResume(); return; }
    // the fields appear once the page's records have loaded (up to 30 seconds); a few may only appear after another one is filled in
    let tries = 0, more = 0, n = 0, t = 0, unlike = 0, changed = false;
    const back = (what: string) => L.toast(changed ? `${what} The record was changed since: check each field before you save.` : `${what} Check ${what.startsWith("What") ? "it" : "them"}, then save.`, "info", { ms: changed ? 9000 : 7000 });
    // text typed in a dialog waits until the person opens the same dialog again on this page
    const typedHere = "What you typed here before is back.";
    const reopened = () => {
      changed = changedSince(recordVersionFor); const r = restoreDialog(here); unlike = r === "other" ? unlike + 1 : 0;
      if (r === "back") back(typedHere);
      // a moment for the dialog to load; then the person decides, for this may be about another record
      else if (unlike === 5) L.toast(`What you typed in “${keptDialog(here)}” before is kept, but this dialog shows something else now.`, "info", { ms: 12_000, action: { label: "Fill it in here", run: () => { if (restoreDialog(here, true) === "back") back(typedHere); } } });
      if (keptDialog(here) === null) window.clearInterval(t);
    };
    const fields = () => {
      tries += 1;
      if (!more && peekResume()?.fields && !keptFieldsHere() && tries < 300) return;
      more += 1; changed ||= changedSince(recordVersionFor); const last = more >= 10 || tries >= 300;
      n += restoreFields(here, last);
      if (!last && resumeWaitsFor(here)) return;
      window.clearInterval(t); const dialog = keptDialog(here);
      if (n) back("Your unsaved changes are back.");
      else if (dialog !== null) L.toast(`What you typed in “${dialog}” is kept. Open it again to get it back.`, "info", { ms: 9000 });
      if (dialog !== null) t = window.setInterval(reopened, 300);
    };
    t = window.setInterval(fields, 100);
    return () => window.clearInterval(t);
  }, [s.signedIn, confirmed, path, L]);
  // signed out: every shell route goes to the sign-in page (DEMO ONLY: the real API must authenticate every request, see lib/session.ts)
  useEffect(() => { if (answered && s.hydrated && !s.signedIn) router.replace("/login"); }, [answered, s.hydrated, s.signedIn, router]);
  // Production: load the company's workspace records once signed in, and again whenever the company or role changes (company switch).
  const companyRef = s.company?.ref ?? null;
  useEffect(() => { if (API_MODE === "http" && confirmed && s.hydrated && s.signedIn) void openWorkspace(); }, [confirmed, s.hydrated, s.signedIn, s.role, companyRef]);
  // production: another tab moved the session to another company (ACC-13): the page says so (CompanyChanged) and keeps what it shows. When the
  // session comes back to this page's company before its first records had loaded, they load now.
  useEffect(() => watchCompany(), []);
  const moved = useSyncExternalStore(companyChange.subscribe, () => !!companyChange.get().now, () => false);
  useEffect(() => { if (!moved && wsMeta.get().loading && !wsMeta.get().ready) void loadWorkspace(); }, [moved]);
  // guided tours: the person's preference (their account in production), then a module's tour starts by itself on its main page when the
  // preference says so. Not under browser automation (end-to-end tests), unless a test opts in.
  const tours = useTourPrefs();
  useEffect(() => { if (s.hydrated && s.signedIn) void loadTourPrefs(); else resetTourPrefs(); }, [s.hydrated, s.signedIn, s.role, companyRef]);
  const tourPage = tourHere(route);
  useEffect(() => {
    if (!tours.loaded || !s.signedIn || !tourPage) return;
    const t = tourFor(route.mod, appStore.get().role); if (!t || !shouldAutoStart(t.key, t.version)) return; // the role group's variant, seen once per group
    let automated = false; try { automated = navigator.webdriver && localStorage.getItem("selvara.tours.e2e") !== "1"; } catch { automated = navigator.webdriver; }
    if (automated) return;
    const at = window.location.pathname;
    const timer = window.setTimeout(() => {
      // never over a dialog, a drawer or another tour, and only if the person is still on the same page
      if (window.location.pathname !== at || tourRunning() || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (route.space === "auth" || (allowedSpaces(appStore.get().role).includes(route.space) && modAllowed(appStore.get().role, route.space, route.mod))) startTour(route.mod);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [tours.loaded, s.signedIn, s.role, tourPage, route.space, route.mod, route.param]);
  // after sign-in: when and where the previous sign-in was, and failed attempts since (shown once; also on the account page)
  useEffect(() => {
    const w = getWelcome(); if (!s.signedIn || !w || w.shown) return;
    w.shown = true; L.toast(welcomeText(w), "info", { ms: 8000 }); // A5 (A2-24): the welcome is information, not an error
  }, [s.signedIn, L]);
  // theme -> <html data-theme>
  useEffect(() => { document.documentElement.setAttribute("data-theme", s.theme); }, [s.theme]);
  // workspace colour -> <html data-brand> (workspace only: the Admin Console, sign-in and vendor portal stay on the platform colour)
  useData();
  const brand = route.space === "ws" ? brandAttr(TEAM_SETTINGS.brand) : null;
  useEffect(() => {
    const root = document.documentElement;
    if (brand) root.setAttribute("data-brand", brand); else root.removeAttribute("data-brand");
    return () => root.removeAttribute("data-brand"); // leaving the shell (for example to the vendor portal) leaves no tenant colour behind
  }, [brand]);
  // density -> <html data-density>
  useEffect(() => { document.documentElement.setAttribute("data-density", s.density); }, [s.density]);
  // the browser's text size above its default -> <html data-text="large"> (EDGE-13: labels wrap, counts sit beside their icon)
  const largeText = useLargeText();
  useEffect(() => {
    const root = document.documentElement;
    if (largeText) root.setAttribute("data-text", "large"); else root.removeAttribute("data-text");
    return () => root.removeAttribute("data-text");
  }, [largeText]);
  // print is always the light theme on white, whatever the screen theme is (restored afterwards)
  useEffect(() => {
    const root = document.documentElement; let prev: string | null = null;
    const before = () => { prev = root.getAttribute("data-theme"); root.setAttribute("data-theme", "light"); };
    const after = () => { if (prev !== null) root.setAttribute("data-theme", prev); prev = null; };
    window.addEventListener("beforeprint", before); window.addEventListener("afterprint", after);
    return () => { window.removeEventListener("beforeprint", before); window.removeEventListener("afterprint", after); };
  }, []);
  // route change closes the mobile sidebar and resets scroll (prototype: go()/route())
  useEffect(() => {
    appStore.set({ mobOpen: false });
    const m = document.getElementById("content"); if (m) { m.scrollTop = 0; m.focus({ preventScroll: true }); }
  }, [router.asPath]);
  // whether the person may open this page now: by their role, or by a duty while it lasts
  const allowed = route.space === "auth" || (allowedSpaces(s.role).includes(route.space) && modAllowed(s.role, route.space, route.mod));
  // a link that names another company: the page offers the switch, or is not found (lib/companyLink.ts)
  const linked = API_MODE === "http" && confirmed ? companyOfLink(router.asPath, companyRef, s.companies) : null; const elsewhere = !!linked;
  // RBAC guard: redirect disallowed space/module to the role's landing page
  useEffect(() => {
    if (!confirmed || !s.hydrated || !s.signedIn || route.space === "auth" || elsewhere) return;
    if (!TITLE[route.mod] && route.mod !== "billing") return; // renders Not Found
    if (!allowed) {
      const land = landingPath(s.role, route.space);
      if (router.asPath.replace(/\/$/, "") !== land) {
        // say why instead of moving silently (the route guard is display only: every service refuses on its own)
        const name = TITLE[route.mod]?.[0];
        if (name) L.toast(`Your role does not open ${name}.`, "info");
        router.replace(land);
      }
    }
  }, [confirmed, s.hydrated, s.signedIn, s.role, allowed, elsewhere, route.space, route.mod, router, L]);
  // global shortcuts: Cmd/Ctrl+K palette, +J AI Assistant, +B collapse, +/ shortcut list, Escape closes mobile sidebar
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); L.openPalette(); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") { e.preventDefault(); appStore.set((x) => ({ collapsed: !x.collapsed })); persist(); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") { if (canUseAi(appStore.get().role)) { e.preventDefault(); setModState("assistant.from", window.location.pathname); go("/ws/assistant"); } }
      else if ((e.metaKey || e.ctrlKey) && e.key === "/") { e.preventDefault(); openShortcuts(L); }
      else if (e.key === "Escape" && appStore.get().mobOpen) appStore.set({ mobOpen: false });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [L, go]);

  if (!s.hydrated || !s.signedIn) return null;
  const known = linked ? !!linked.company : !!TITLE[route.mod] || route.mod === "billing" || route.space === "auth";
  // "Page not found" goes back to the role's own landing page (an Admin Console role cannot open the workspace overview)
  const home = landingPath(s.role, route.space);
  const homeLabel = (TITLE[home.split("/")[2] ?? ""] || ["your start page"])[0];
  // C2 (A2-6): every page has its own browser title, so tabs can be told apart and a screen reader announces the change
  const pageName = !known ? "Page not found" : route.mod === "auth" ? "Your account" : route.mod === "help" ? "Help centre" : (TITLE[route.mod] || [route.mod])[0];
  const paramName = route.mod === "auth" ? accountLabel(route.param) : recordName; // WS1: Your account's section by its name
  const docTitle = `${paramName && known ? `${paramName} – ` : ""}${pageName} – Selvara`;
  return (
    <div id="app" className={`${s.collapsed ? "collapsed" : ""}${s.mobOpen ? " mobonly-open" : ""}`}>
      <Head><title>{docTitle}</title></Head>
      <a href="#content" className="vh skip" onClick={(e) => { e.preventDefault(); document.getElementById("content")?.focus(); }}>Skip to content</a>
      <Sidebar />
      <Topbar />
      <main id="content" tabIndex={-1} inert={refreshing} aria-busy={loading || undefined}>
        {/* production: a module whose records could not be loaded says so, instead of looking empty */}
        {API_MODE === "http" && loadError && route.space === "ws" ? (
          <div className="banner warn load-error" role="alert"><Icon name="alert" aria-hidden="true" /><span>{loadError}</span>
            <button className="btn btn-secondary sm" onClick={() => window.location.reload()}>Reload</button></div>
        ) : null}
        {/* GAP-077: a closing company's admins and owners may only read and export, until the end of the export window */}
        {s.closing && route.space === "ws" ? <ClosingBanner exportUntil={s.closing.exportUntil} role={s.role} /> : null}
        {/* WS1: an active delegation, given or covered, on every page (not on the delegation section itself, which shows it) */}
        {route.space !== "admin" && !(route.mod === "auth" && route.param === "delegation") ? <DelegationBanners /> : null}
        {/* A1: offline, what is on screen stays; the banner says what still works */}
        {!online ? (
          <div className="banner warn offline" role="status"><Icon name="alert" aria-hidden="true" />
            <span>{API_MODE === "http" ? "You’re offline. What’s on screen stays; saving and opening other pages resume when you reconnect." : "You’re offline. You can keep working on what’s on screen; pages you haven’t opened yet load when you reconnect."}</span></div>
        ) : null}
        {!known ? (
          <div className="page"><Empty icon="alert" title="Page not found" action={<button className="btn btn-primary" onClick={() => go(home)}>Back to {homeLabel}</button>}>That route doesn&apos;t exist or has moved.</Empty></div>
        ) : linked?.company ? <CompanyLink company={linked.company} here={s.company?.name ?? "this company"} path={linked.path} home={() => go(home)} />
          : !confirmed || (s.hydrated && !allowed) ? null
          : waiting ? <PageSkeleton kind={route.param ? "record" : "register"} label="Loading your records" />
          : <PageBoundary resetKey={route.space + "/" + route.mod + "/" + (route.param || "")}>{(route.space === "ws" && SETTINGS_KEYS.includes(route.mod)) || route.mod === "auth" ? <SettingsFrame mod={route.mod} section={route.mod === "auth" ? route.param : null}>{children}</SettingsFrame> : children}</PageBoundary>}
      </main>
      <TabBar />
      <div id="scrim-sb" onClick={() => appStore.set({ mobOpen: false })} />
      <TourHost />
    </div>
  );
}
/** Standalone pages follow the theme the person chose in this browser, not only the device setting (vendor portal, public Trust Center).
 *  The sign-in pages are the exception (owner's decision 2026-12-24): nobody is signed in there, so they always follow the device's light
 *  or dark setting ("auto"), whatever a person chose in this browser before. The chosen theme comes back with the workspace. */
const DEVICE_THEME = ["/login", "/sso"];
export const standaloneTheme = (pathname: string, chosen: string): string => (DEVICE_THEME.some((p) => pathname === p || pathname.startsWith(p + "/")) ? "auto" : chosen);
function StandaloneTheme({ pathname }: { pathname: string }) {
  const theme = standaloneTheme(pathname, useApp((x) => x.theme));
  useEffect(() => { if (!appStore.get().hydrated) loadPersisted(ROLES.map((r) => r.id)); }, []);
  useEffect(() => { document.documentElement.setAttribute("data-theme", theme); }, [theme]);
  return null;
}
/** Routes rendered WITHOUT the app chrome (external users have no workspace role, sidebar or role switcher). */
const STANDALONE = ["/vendor-portal", "/login", "/trust", /* SSO phase S2b: the identity provider's return */ "/sso"];
const noop = () => () => {};
export function AppShell({ children }: { children: ReactNode }) {
  const { pathname } = useRouter();
  // The standalone pages render in the browser, like the workspace: the server's HTML is the empty container only. Their
  // components use React style props, which the browser applies after the page loads (allowed by CSP style-src 'self');
  // style attributes in the server's HTML would be blocked. The build fails if a page's HTML carries one (scripts/check-html.mjs).
  const client = useSyncExternalStore(noop, () => true, () => false);
  if (STANDALONE.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
    // body is overflow:hidden in the portal CSS, so the standalone container scrolls itself (#standalone in portal.css)
    return <LayerProvider><StandaloneTheme pathname={pathname} /><div id="standalone">{client ? children : null}</div></LayerProvider>;
  }
  return <LayerProvider><Frame>{children}</Frame><IdentityHost />{API_MODE === "http" ? <><StepUpHost /><CompanyChanged /><KeepFresh /></> : null}</LayerProvider>;
}
