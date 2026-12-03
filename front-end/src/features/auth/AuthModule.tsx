import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/router";
import { Icon, Page } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { AUTH_TABS, type AuthView } from "./authLogic";
import { AuthCard, Challenge, Create, Mfa, PanelApi, Reset, SetPassword, SignIn } from "./AuthPanels";
import { ProfileSection, SecuritySection } from "./YourAccount";
import { DelegationSection } from "./DelegationSection";
import { API_ON } from "@/lib/rbac";
import { accountLabel, accountRedirect, accountSectionsFor, type AccountSection } from "@/lib/accountSections";
import { useRoute } from "@/lib/route";
import { useApp } from "@/lib/store";

/** WS1: Settings › Your account (/auth/<section>): Profile, Security and, for admins and owners, Out of office & delegation; the demonstration
 *  build adds the sign-in previews. The Settings menu moves between the sections (a row of tabs below 1440px). Old addresses go to their
 *  section: /auth to Security, /auth#tours to Profile's Guided tours (lib/accountSections.ts). C6: the cards sit straight on the page. */
export default function AuthModule() {
  const { param } = useRoute(); const router = useRouter(); const role = useApp((s) => s.role);
  // on a full page load the router knows the real address only once it is ready (before that it holds the page's pattern)
  const to = router.isReady ? accountRedirect(param, typeof window === "undefined" ? "" : window.location.hash) : null;
  useEffect(() => { if (to) void router.replace(to); }, [to, router]);
  if (!router.isReady || to) return null;
  const section = param as AccountSection;
  const offered = accountSectionsFor(role, !API_ON).some((s) => s.key === section);
  return (
    <Page mod="auth" eyebrow="Your account" title={accountLabel(section) ?? "Your account"} sub={SUB[section]}>
      <div className="scroll">
        {!offered ? <NotOffered section={section} />
          : section === "profile" ? <ProfileSection />
          : section === "security" ? <SecuritySection />
          : section === "delegation" ? <DelegationSection />
          : <Gallery />}
      </div>
    </Page>
  );
}

/** Each section's line under its title. */
const SUB: Record<AccountSection, string> = {
  profile: "Your name, your time zone and guided tours",
  security: "Two-step verification, password, sessions and their rules, recovery codes and security activity",
  delegation: "Hand your approvals to another admin or owner while you are away",
  previews: "The sign-in screens, in the words people see",
};

/** A section this person is not offered (deny by default): say why instead of an empty page. */
function NotOffered({ section }: { section: AccountSection }) {
  return (
    <p className="banner info" role="status" style={{ margin: 0 }}>
      {section === "delegation" ? "Delegating approvals is for company admins and owners, who can be named as approvers." : "This section is not available here."}
    </p>
  );
}

/** Demonstration build: previews of the sign-in screens in the real sign-in's words (prototype REND.auth). DEMO ONLY: nothing is sent or stored.
 *  Every panel is its own component keyed by view, so password / OTP / phone state is discarded whenever the view changes or the page unmounts. */
function Gallery() {
  const L = useLayer();
  const [view, setView] = useState<AuthView>("signin"); const [mfa, setMfa] = useState<string | null>(null);
  const after = useRef<null | (() => void)>(null);
  useEffect(() => { const f = after.current; after.current = null; f?.(); }, [view, mfa]);
  const onTab = AUTH_TABS.some((t) => t[0] === view);
  const go = (v: AuthView, focus?: () => void) => {
    after.current = focus || (() => document.getElementById("authtab-" + v)?.focus()); // prototype: authGo focuses the tab
    setView(v); if (v !== "mfa") setMfa(null);
  };
  const api: PanelApi = { go, toast: (m) => L.toast(m) };
  const tabKey = (e: React.KeyboardEvent) => {
    const k = AUTH_TABS.map((t) => t[0]); let i = k.indexOf(view); if (i < 0) i = 0;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") i = (i + 1) % k.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") i = (i - 1 + k.length) % k.length;
    else if (e.key === "Home") i = 0; else if (e.key === "End") i = k.length - 1; else return;
    e.preventDefault(); go(k[i] as AuthView);
  };
  const pickMfa = (m: string) => { after.current = () => (document.querySelector("#authBody form input, #authBody .btn-primary") as HTMLElement | null)?.focus(); setMfa(m); };
  const lab = onTab ? { "aria-labelledby": "authtab-" + view } : { "aria-label": view === "resetpw" ? "Set a new password" : "Two-factor authentication" };
  return (
    <>
      <div>
        <div className="tabs" role="tablist" aria-label="Sign-in screens" onKeyDown={tabKey}>
          {AUTH_TABS.map((t) => {
            const sel = view === t[0]; const rove = sel || (!onTab && t[0] === AUTH_TABS[0][0]);
            return <button key={t[0]} className="tab" role="tab" id={"authtab-" + t[0]} aria-controls="authBody" aria-selected={sel} tabIndex={rove ? 0 : -1} onClick={() => go(t[0] as AuthView)}>{t[1]}</button>;
          })}
        </div>
      </div>
      <div id="authBody" className="stack" role="tabpanel" tabIndex={0} {...lab}>
        <AuthCard>
          {/* A2-30: a preview is marked as one, so it is not mistaken for something that acts on your account */}
          <p className="field help" style={{ margin: "0 0 14px" }}><Icon name="eye" /> Preview of a sign-in screen, in the words the real sign-in uses. Nothing here changes your account.</p>
          {view === "signin" ? <SignIn key="signin" api={api} />
            : view === "challenge" ? <Challenge key="challenge" api={api} />
            : view === "create" ? <Create key="create" api={api} />
            : view === "password" ? <SetPassword key="password" api={api} pfx="ap" />
            : view === "resetpw" ? <SetPassword key="resetpw" api={api} pfx="rp" />
            : view === "mfa" ? <Mfa key={"mfa" + (mfa || "")} api={api} method={mfa} pick={pickMfa} />
            : <Reset key="reset" api={api} />}
        </AuthCard>
      </div>
    </>
  );
}
