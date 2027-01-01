import { useEffect, type KeyboardEvent, type ReactNode } from "react";
import { useRouter } from "next/router";
import { Icon, IconAction, KpiStrip, KpiTile, Page } from "@/components/ui";
import { useApp, useData, useModState } from "@/lib/store";
import { useGo } from "@/lib/route";
import { useLayer } from "@/hooks/useLayer";
import { AccessRequestForm, VendorRequestForm } from "./RequestModals";
import { modAllowed } from "@/lib/rbac";
import { hasRole } from "@/lib/sod";
import { SECURITY_PATH, accountPathForWorkTab } from "@/lib/accountSections";
import MyRemarks from "./MyRemarks";
import MyTasks, { useActionable } from "./MyTasks";
import { YourAiSystems } from "./OwnedDialogs";
import PublishedPolicies from "./PublishedPolicies";
import { EvidenceRequestPage } from "./EvidenceRequestPage";
import { ER_ID } from "@/lib/evidenceRequests";
import { useRoute } from "@/lib/route";
import { INC_ID, reportBlock } from "@/lib/incidents";
import { sweepDemoIncidents } from "@/services/incidents";
import { IncidentPage, ReportIncidentPage } from "@/features/incidents";

/** The tabs of My Work: Tasks (first and the default) and Policies, which needs the `me` permission (the personal part of the page, formerly
 *  "My Workspace" at /ws/me, which now opens the Policies tab). WS1: Account security and Delegation moved to Settings › Your account; their
 *  old links (?tab=security, ?tab=delegation, /ws/work/security, /ws/work/delegation) open the section there (lib/accountSections.ts). */
export type WorkTab = "tasks" | "policies";
const TABS: [WorkTab, string][] = [["tasks", "Tasks"], ["policies", "Policies"]];
export const WORK_TAB_KEY = "work.tab";
const isTab = (v: unknown): v is WorkTab => TABS.some((t) => t[0] === v);

/** `?tab=policies` on the address (an old /ws/me link, a notification) selects that tab. */
const queryTab = (asPath: string): string | null => {
  const q = asPath.split("#")[0].split("?")[1];
  return q ? new URLSearchParams(q).get("tab") : null;
};

const REPORT_INCIDENT = "report-incident", TO_WORK = { href: "/ws/work", label: "My Work" };
/** My Work: the counts, then Tasks and Policies. Deny by default: a tab the role may not see is not offered. */
export default function WorkModule() {
  const { param } = useRoute(); const router = useRouter();
  // WS1: an old link to the former Account security or Delegation tab opens its section of Your account
  const hash = typeof window === "undefined" ? "" : window.location.hash.slice(1);
  const moved = !router.isReady ? null : accountPathForWorkTab(param) ?? accountPathForWorkTab(queryTab(router.asPath)) ?? accountPathForWorkTab(hash);
  useEffect(() => { if (moved) void router.replace(moved); }, [moved, router]);
  if (moved) return null;
  if (param && ER_ID.test(param)) return <EvidenceRequestPage key={param} id={param} />; // WS4: a request's page, /ws/work/ER-n
  if (param === REPORT_INCIDENT) return <ReportIncidentPage back={TO_WORK} from="work" />;
  if (param && INC_ID.test(param)) return <IncidentPage key={param} id={param} back={TO_WORK} />; // for people without the module: the record they are named on, or their own report
  return <WorkHome />;
}
function WorkHome() {
  useData();
  const role = useApp((s) => s.role);
  const router = useRouter();
  const L = useLayer(); const go = useGo();
  const personal = modAllowed(role, "ws", "me");
  useEffect(() => { sweepDemoIncidents(); }, []); // incidents: the demonstration gives its reminders when somebody opens My Work, as the server does
  const tabs = TABS.filter(([k]) => k === "tasks" || personal);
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
    : <>
        <WorkSummary />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "stretch" }}>
          <MyTasks role={role} />
          <YourAiSystems />
          {personal ? <MyRemarks /> : null}
        </div>
      </>;
  // the member banner explains what a member cannot do; a role that manages the team (company admin) does not need it
  const member = personal && !modAllowed(role, "ws", "team");
  return (
    <Page mod="work" sub={ABOUT} acts={
      <>
        {reportBlock(role) ? null : <button className="btn btn-secondary" data-tour="work-incident" onClick={() => go(`/ws/work/${REPORT_INCIDENT}`)}><Icon name="alert" />Report an incident</button>}
        <IconAction icon="access" label="Request access" tour="work-requests" onClick={() => L.openModal("Request access", (close) => <AccessRequestForm close={close} />)} />
        <IconAction icon="vendors" label="Request a new vendor" onClick={() => L.openModal("Request a new vendor", (close) => <VendorRequestForm close={close} />)} />
        {/* a role without the Overview (a Billing admin) is not offered a page it cannot open */}
        {modAllowed(role, "ws", "overview") ? <button className="btn btn-primary" onClick={() => go("/ws/overview")}><Icon name="overview" />Overview</button> : null}
      </>}>
      {member ? (
        <div className="banner info">
          {/* one line per role: an owner or analyst creates and decides things, so the member wording would understate what they can do */}
          {hasRole(role, "owner") ? <><strong>Owner access.</strong> You manage the controls, policies and risks you own and decide the approvals assigned to you. Settings and team management are for company admins.</>
            : hasRole(role, "analyst") ? <><strong>Risk analyst access.</strong> You work on risks, issues and controls, and assess vendors. Settings and team management are for company admins.</>
            : <><strong>Member access.</strong> You can read published policies, acknowledge them, and send remarks or concerns to their owners. Only a policy&apos;s creator can edit it; settings and team management are for company admins.</>}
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

/** What the page is for, behind the (i) beside the title (the counts are in the summary tiles, from lib/actionable.ts). */
const ABOUT = "Your open tasks, decisions waiting for you and policies to acknowledge.";

/** The old address of the personal page (/ws/me, "My Workspace"): it now opens My Work on the Policies tab; its former security section
 *  (/ws/me#security) opens Your account › Security (WS1). */
export function MeRedirect() {
  const router = useRouter();
  useEffect(() => { void router.replace(window.location.hash === "#security" ? SECURITY_PATH : "/ws/work?tab=policies"); }, [router]);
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
