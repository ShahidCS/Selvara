import { localGreeting } from "@/lib/greeting";
import { useEffect, type KeyboardEvent, type ReactNode } from "react";
import { useRouter } from "next/router";
import { Icon, KpiStrip, KpiTile, Page } from "@/components/ui";
import { useApp, useData, useModState } from "@/lib/store";
import { useGo } from "@/lib/route";
import { useLayer } from "@/hooks/useLayer";
import { AccessRequestForm, VendorRequestForm } from "./RequestModals";
import { API_ON, modAllowed } from "@/lib/rbac";
import { getMe } from "@/lib/audit";
import { DELEGATION } from "@/lib/delegation";
import { hasRole } from "@/lib/sod";
import AccountSecurity from "./AccountSecurity";
import { DelegationCard } from "./DelegationCard";
import MyRemarks from "./MyRemarks";
import MyTasks, { useActionable } from "./MyTasks";
import PublishedPolicies from "./PublishedPolicies";
import { workSummary } from "@/lib/actionable";
import { EvidenceRequestPage } from "./EvidenceRequestPage";
import { ER_ID } from "@/lib/evidenceRequests";
import { useRoute } from "@/lib/route";


/** The tabs of My Work. Tasks is first and the default; the others need the `me` permission (the personal part of the page, formerly
 *  "My Workspace" at /ws/me, which now opens the Policies tab). Delegation is only for the roles that can hold an approver slot. */
export type WorkTab = "tasks" | "policies" | "security" | "delegation";
const TABS: [WorkTab, string][] = [["tasks", "Tasks"], ["policies", "Policies"], ["security", "Account security"], ["delegation", "Delegation"]];
export const WORK_TAB_KEY = "work.tab";
const isTab = (v: unknown): v is WorkTab => TABS.some((t) => t[0] === v);

/** `?tab=policies` on the address (an old /ws/me link, a notification) selects that tab. */
const queryTab = (asPath: string): string | null => {
  const q = asPath.split("#")[0].split("?")[1];
  return q ? new URLSearchParams(q).get("tab") : null;
};

/** My Work: the greeting and counts, then Tasks, Policies, Account security and Delegation. Deny by default: a tab the role may not see is not offered. */
export default function WorkModule() {
  const { param } = useRoute();
  if (param && ER_ID.test(param)) return <EvidenceRequestPage id={param} />; // WS4: a request's page, /ws/work/ER-n
  return <WorkHome />;
}
function WorkHome() {
  useData();
  const role = useApp((s) => s.role);
  const router = useRouter();
  const L = useLayer(); const go = useGo();
  const personal = modAllowed(role, "ws", "me");
  const tabs = TABS.filter(([k]) => k === "tasks" || (personal && (k !== "delegation" || hasRole(role, ...DELEGATION.ROLES))));
  const [stored, setStored] = useModState<string>(WORK_TAB_KEY, "tasks");
  const q = queryTab(router.asPath);
  // a deep link wins and is remembered; stored state is never trusted blindly
  useEffect(() => { if (isTab(q) && q !== stored) setStored(q); }, [q, stored, setStored]);
  const want = isTab(q) ? q : stored;
  const tab: WorkTab = tabs.some((t) => t[0] === want) ? (want as WorkTab) : "tasks";
  const pick = (k: WorkTab) => {
    setStored(k);
    if (q !== null) void router.replace("/ws/work", undefined, { shallow: true }); // the address no longer pins a tab once the person picks one
  };
  const tabKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const n = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : d ? (i + d + tabs.length) % tabs.length : -1;
    if (n < 0) return; e.preventDefault();
    pick(tabs[n][0]); document.getElementById(`work-tab-${tabs[n][0]}`)?.focus();
  };
  const body: ReactNode = tab === "policies" ? <PublishedPolicies />
    : tab === "security" ? (API_ON ? <YourAccountLink /> : <AccountSecurity />)
    : tab === "delegation" ? <DelegationCard />
    : <>
        <WorkSummary />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "stretch" }}>
          <MyTasks role={role} />
          {API_ON || !personal ? null : <MyRemarks role={role} />}
        </div>
      </>;
  // the member banner explains what a member cannot do; a role that manages the team (company admin) does not need it
  const member = personal && !modAllowed(role, "ws", "team");
  const greeting = useGreeting(role);
  return (
    <Page mod="work" sub={personal ? greeting : undefined} acts={
      <>
        <button className="btn btn-secondary" onClick={() => L.openModal("Request access", (close) => <AccessRequestForm close={close} />)}><Icon name="access" />Request access</button>
        <button className="btn btn-secondary" onClick={() => L.openModal("Request a new vendor", (close) => <VendorRequestForm close={close} />)}><Icon name="vendors" />Request a new vendor</button>
        <button className="btn btn-primary" onClick={() => go("/ws/overview")}><Icon name="overview" />Overview</button>
      </>}>
      {member ? (
        <div className="banner info">
          {/* one line per role: an owner or analyst creates and decides things, so the member wording would understate what they can do */}
          {hasRole(role, "owner") ? <><strong>Owner access.</strong> You manage the controls, policies and risks you own and decide the approvals assigned to you. Settings and team management are for company admins.</>
            : hasRole(role, "analyst") ? <><strong>Risk analyst access.</strong> You work on risks, issues and controls. Settings and team management are for company admins.</>
            : <><strong>Member access.</strong> You can read published policies{API_ON ? "" : ", add remarks on policies you are invited to,"} and acknowledge policies. Only a policy&apos;s creator can edit it; settings and team management are for company admins.</>}
        </div>
      ) : null}
      {tabs.length > 1 ? (
        <div className="tabs" role="tablist" aria-label="My Work sections" style={{ flexWrap: "nowrap", alignSelf: "flex-start" }}>
          {tabs.map(([k, label], i) => (
            <button key={k} className="tab" role="tab" id={`work-tab-${k}`} aria-controls="work-panel" aria-selected={tab === k} tabIndex={tab === k ? 0 : -1}
              style={{ whiteSpace: "nowrap", flex: "0 0 auto" }} onKeyDown={(e) => tabKey(e, i)} onClick={() => pick(k)}>{label}</button>
          ))}
        </div>
      ) : null}
      <div id="work-panel" className="scroll" {...(tabs.length > 1 ? { role: "tabpanel", "aria-labelledby": `work-tab-${tab}` } : {})} tabIndex={0}
        style={{ flex: "1 1 auto", display: "flex", flexDirection: "column", gap: 14 }}>
        {body}
      </div>
    </Page>
  );
}

/** "Good Morning, Priya. You have 3 open tasks and 2 policies to acknowledge": from the same object as the cards, My tasks, the pill and the
 *  badge (WS9, lib/actionable.ts), so they always agree. */
function useGreeting(role: string): string {
  const me = getMe(); const a = useActionable(role);
  const first = me.name.split(" ")[0];
  // the shell renders only on the client (after hydration), so the local hour is safe to read here
  return `${localGreeting()}, ${first}. ${workSummary(a.counts)}`;
}

/** Production: account security lives on Your account (/auth), which re-checks the password before a change. */
function YourAccountLink() {
  const go = useGo();
  return (
    <section className="card" aria-labelledby="work-sec-h">
      <div className="c-head"><h2 id="work-sec-h">My account security</h2></div>
      <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <p className="field help" style={{ margin: 0 }}>Your sign-in history, two-step verification, sessions, password and recovery codes are on Your account.</p>
        <div><button className="btn btn-secondary sm" onClick={() => go("/auth")}>Open Your account</button></div>
      </div>
    </section>
  );
}

/** The old address of the personal page (/ws/me, "My Workspace"): it now opens My Work on the Policies tab. */
export function MeRedirect() {
  const router = useRouter();
  useEffect(() => { void router.replace("/ws/work?tab=policies"); }, [router]);
  return null;
}

/** WS9: the summary cards, counted from the same lists as My tasks, the header pill and the sidebar badge. */
function WorkSummary() {
  const role = useApp((s) => s.role); const k = useActionable(role).counts;
  return (
    <KpiStrip label="Your work summary">
      <KpiTile label="Open tasks" value={k.open} caption="Assigned to you or waiting for your decision" />
      <KpiTile label="Overdue" value={k.overdue} delta={k.overdue ? { tone: "bad", text: "Past due" } : undefined} caption="Past their due date" />
      <KpiTile label="Due this week" value={k.dueWeek} caption="Due in the next 7 days" />
      <KpiTile label="Decisions waiting" value={k.decisions} caption="Reviews and approvals you can decide" />
      <KpiTile label="Policies to acknowledge" value={k.policies} caption="Read and acknowledge" />
    </KpiStrip>
  );
}
