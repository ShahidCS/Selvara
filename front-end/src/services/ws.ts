/* Production (API mode) workspace data: loads the company's records from the server into the in-memory dataset the screens already read
 * (DATA, the framework edits and the four-eyes requests), so every module keeps its full behaviour (production programme, decision D7). The
 * server decides what a person may see; this only copies it in. Writes go through wsPost/wsPatch/wsUpload, which reload the data afterwards.
 * Nothing here runs in the demonstration build. */
import type { OffboardingRun } from "@/lib/offboard";
import { guardedWrite } from "@/lib/submitGuard";
import { DATA, FRAMEWORK_REQS, FW_ID, refreshFrameworkCounts } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { fwEdits, touchFw } from "@/lib/frameworks";
import { approvals, type Approval } from "@/lib/approvals";
import { delegations } from "@/lib/delegation";
import { setAcks, setFeedback } from "@/lib/me";
import type { Actionable } from "@/lib/actionable";
import type { IncidentsData } from "@/lib/incidentApi";
import { ACCESS_REQUESTS, ACCESS_REVIEWS, VENDOR_REQS } from "@/lib/requests";
import { RISK_ENT, RISK_LIVE_AUDITS, RISK_PARTIES, RISK_SNAPSHOTS } from "@/lib/risk";
import { riskNormRows, setAcceptRules, setAppetite } from "@/lib/riskData";
import { sectionsOf } from "@/lib/trustSections";
import { ANSWER_LIB, COMPANY_DOMAINS, KB_DOCS, SCHED_PACKS, STANDARD_TERMS, TRUST, TRUST_FAQ, TRUST_SUBPROC, TRUST_UPDATES } from "@/lib/trustData";
import { API_ON, TITLE, allowedSpaces, modAllowed, setDutyMods } from "@/lib/rbac";
import { roleOpens } from "@/lib/exportPolicy";
import { SERVER_KINDS } from "@/lib/rulesWs";
import type { VendorPreset, VendorQuestion } from "@/lib/vendorPolicy";
import { ROPA_KINDS } from "@/lib/ropaRegister";
import { appStore, bumpData, createStore } from "@/lib/store";
import { heldVersion } from "@/lib/recordHold";
import { recordIdIn } from "@/lib/recordPath";
import { G6, g6Settings } from "@/lib/g6";
import { clearG7, g7 } from "@/lib/g7";
import { ApiError, apiFetch, API_BASE, isCompanyMoved, netFetch, UPLOAD_TIMEOUT_MS } from "./http";
import { refreshRole } from "./authApi";
import { clearNotices, refreshNotices } from "./notices";
import { erMeta } from "./evidenceRequests";
import { resetVendorRules, setVendorRulesFromServer } from "./vendorSettings";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface WsMember { id: string; name: string; role: string; /** the signed-in person (GET ws/members) */ self?: boolean }
/** The company's active members (owner and assignee pickers), and what the server says about optional services. */
/** Group 4 data the screens read beside DATA: the vendor's contacts and questionnaires, what was sent to a Vendor-role member, and the Trust
 *  Center's public page. */
export interface WsVendorQ { id: string; vendorId: string; vendor: string; contact: string; contactId: string; customer: string; questions: { q: string; required: boolean }[]; answers: string[]; status: string; sentBy: string; at: string; submittedAt?: string; note?: string; /** how many of the company's own questions (custom vendor questions add-on) it was sent with */ custom?: number; /** sent to a member: each answer's revision, by position */ marks?: { rev?: number }[];
  /** GAP-047: cancelled by an admin or owner, with a reason. */ cancelledBy?: string; cancelledAt?: string; cancelReason?: string;
  /** The preset of the vendor's tier when it was sent, and that tier (owner decision of 2026-12-06; missing on one sent before). */ preset?: VendorPreset; tier?: string;
  /** Sent by email and answered in the standalone vendor portal (group 8b). `questions`: its own copy of the questions it was sent with. */
  portal?: { email: string; /** how many colleagues of the contact are helping now */ colleagues?: number; due: string; expiresAt: number; linkLive: boolean; version: number; clarify: string[]; history: { version: number; at: number }[]; questions?: VendorQuestion[]; preset?: VendorPreset;
    readiness: { unanswered: number; noEvidence: number; clar: number; ready: boolean }; items: Record<string, { answer: string; comment: string; file: { name: string; /** WS2 */ can?: import("@/lib/fileAccess").FileCan } | null; /** a "Yes" sent without the file it needs, because files could not be accepted */ noFile?: boolean }> } }
/** The Trust Center as a member outside administration sees it (an admin's copy is the preview). A section the company does not publish is
 *  absent (security fix F1-02); documents under NDA are only counted until granted. */
export interface WsTrustPublic { company: string; chatbot: boolean; faq?: { q: string; a: string }[]; subprocessors?: { name: string; purpose: string; region: string }[]; updates?: { at: string; title: string }[];
  controls?: [string, string][]; documents?: { id: string; name: string; access: string; file: boolean; open: boolean; type?: string; can?: import("@/lib/fileAccess").FileCan }[]; ndaCount?: number;
  account: { company: string; nda: string; access: string[]; /** the day their documents end */ until?: string } | null; /** phase 3c: the NDA wording in force and its version */ ndaTerms?: { version: number; text: string }; /** BP-022: the company's own privacy notice ("" for none) */ privacyUrl?: string; myRequests: { resource: string; status: string; at: string }[]; subscribed: boolean }
/** Group 5: auditors who can be given access, and the company audit log's verification and evidence packages. */
export interface WsAuditLog { firstBad: number | null; verifiedAt: string | null; verifiedBy?: string; /** the entries the last verification read (missing: not known) */ checked?: number; packages: { id: string; at: string; by: string; entries: number; sha: string }[];
  /** GAP-072: the company's RoPA activities by the reference activity each was adopted from (the log's suggested "RoPA activity" column) */ ropa?: { id: string; template: string | null; status: string }[] }
/** A vendor portal contact as admins and owners see them: the vendors they answer for, whether an authenticator app is set up, a pending reset. */
export interface WsPortalContact { email: string; vendors: string[]; mfa: boolean; resetPending: string | null }
export const g4Meta = createStore<{ contacts: { id: string; name: string }[]; vendorQs: WsVendorQ[]; /** email is set up (the vendor portal can be used) */ mail?: boolean; /** how many days a questionnaire link works (the company's setting) */ linkDays?: number;
  /** Vendor portal contacts (admins and owners). */ portalContacts?: WsPortalContact[];
  /** The anonymous public Trust Center page (group 8b), for admins and owners. */ trustPage?: { on: boolean; ref: string; since: string; by: string; pending: string | null; mail: boolean } | null;
  /** Phase 3c: the company's NDA in force and its versions, for admins and owners. */ trustNda?: { version: number; text: string; sha256: string; at: string; by: string; approvedBy?: string; /** BP-035: an approved version that starts later */ next?: { version: number; starts: string; again: boolean; approvedBy: string; sha256: string } | null; /** BP-035: the request waiting for a decision */ pending?: string | null; versions: { version: number; at: string; by: string; sha256: string }[] } | null;
  /** BP-022: the company's privacy notice link, for admins and owners. */ trustPrivacyUrl?: string;
  /** The pending request to show the live control status (F1-02), for admins and owners. */ trustSectionsPending?: string | null; assigned: WsVendorQ[]; trustPublic: WsTrustPublic | null; /** the Incidents module's rules, deciders, tiles and register (GET ws/data/incidents); null: not loaded, or the role does not open it */ incidents: IncidentsData | null; subscribers: number;
  auditors: { id: string; name: string }[]; auditlog: WsAuditLog;
  /** GAP-021: the register's snapshots management may share with an engagement (not sent to an auditor). */ riskSnapshots?: { id: string; at: string; count: number; scope: string; hash: string }[] }>({ contacts: [], vendorQs: [], assigned: [], trustPublic: null, incidents: null, subscribers: 0, auditors: [], auditlog: { firstBad: null, verifiedAt: null, packages: [] }, riskSnapshots: [] });
export const wsMeta = createStore<{ members: WsMember[]; library: any[]; filesConfigured: boolean; loaded: Record<string, boolean>; error: string; /** WS9: what is waiting for the person (GET ws/data/actionable), the one list behind every count */ actionable: Actionable | null; /** C2: true while the records are being fetched. */ loading?: boolean; /** The records of this company and role are on screen: a load then only refreshes them, and the page stays (components/shell/AppShell.tsx). */ ready?: boolean; /** WS5: the company's upload limit in bytes, as the server last sent it (0: not yet known, 4 MB is shown) */ uploadMax?: number; /** paging phase 1a: offboardings one run did not finish (People, admins and owners) */ offboarding?: OffboardingRun[] }>({ members: [], library: [], filesConfigured: false, loaded: {}, error: "", actionable: null });
const fill = (arr: any[], items: any[]) => { arr.length = 0; arr.push(...items); };
const setDelegations = (list: any[]) => delegations.set({ list: list.map((x) => ({ ...x, fromRoleId: "", toRoleId: "" })) });

/** The modules whose data lives on the server, in the order they are loaded. Each group of the programme adds its own. */
const LOADERS: Record<string, (b: any, loaded?: Readonly<Record<string, boolean>>) => void> = {
  frameworks(b) {
    const state: Record<string, any> = b.state || {};
    const custom: any[] = b.custom || [];
    for (const c of custom) FRAMEWORK_REQS[c.id] = { g: [["", "General"]], r: c.reqs };
    const reqCount = (id: string) => FRAMEWORK_REQS[id]?.r.length ?? 0;
    DATA.frameworks = [...b.library, ...custom.map((c) => ({ id: c.id, name: c.name, kind: c.kind, region: c.region, version: c.version, custom: true }))]
      .map((f) => ({ ...f, pct: 0, gaps: 0, controls: reqCount(f.id), audit: state[f.id]?.audit || "Not scheduled", _stamps: state[f.id]?._stamps })); // WS7: when its scope or mappings last changed
    for (const f of DATA.frameworks) FW_ID[f.id] = f.name;
    const E = fwEdits.get();
    E.SCOPE = {}; E.SNOOZE = {}; E.NA = {}; E.MOD = {}; E.REQ_CTRL = {};
    for (const f of DATA.frameworks) { // a company starts with every framework out of scope; nothing is ever seeded by hashing
      const s = state[f.id] || {};
      E.SCOPE[f.id] = s.scope === true; E.SNOOZE[f.id] = !!s.snooze; E.NA[f.id] = s.na || {}; E.MOD[f.id] = s.mod || {}; E.REQ_CTRL[f.id] = s.reqCtrl || {};
    }
    touchFw();
  },
  controls(b) {
    DATA.controls = b.controls; DATA.tests = b.tests; DATA.archivedControls = b.archivedControls ?? []; DATA.archivedTests = b.archivedTests ?? [];
    wsMeta.set({ library: b.library || [] });
    setApprovals("controls", b.approvals);
  },
  policies(b) {
    DATA.policies = b.policies; setAcks(appStore.get().who || "", b.acks || {});
    setApprovals("policies", b.approvals); setDelegations(b.delegations || []); // owner decision 2026-12-06: a review's request too
  },
  /** My Work's Policies tab and (WS1) Your account's delegation section and banners: published policies (also for roles without the Policies module), acknowledgements, delegations. */
  me(b) {
    if (!modAllowed(appStore.get().role, "ws", "policies")) DATA.policies = b.published;
    setAcks(appStore.get().who || "", b.acks || {}); setDelegations(b.delegations || []); setFeedback(b.feedback || []); // WS6: the person's own remarks and concerns
  },
  people(b) { DATA.people = b.people; setApprovals("people", b.approvals); wsMeta.set({ offboarding: Array.isArray(b.offboarding) ? b.offboarding : [] }); },
  access(b) { DATA.access = b.grants; fill(ACCESS_REQUESTS, b.requests); fill(ACCESS_REVIEWS, b.reviews); setApprovals("access", b.approvals); },
  evidence(b) {
    DATA.evidence = b.evidence;
    wsMeta.set({ filesConfigured: !!b.filesConfigured, ...(b.uploadMax ? { uploadMax: b.uploadMax } : {}) });
    setApprovals("evidence", b.approvals);
  },
  /** The risk register, its interested parties and snapshots; enterprise roll-ups are not kept in production yet. */
  risk(b) {
    setAppetite(b.appetite); setAcceptRules(b.acceptRules); DATA.risks = riskNormRows(b.risks); fill(RISK_PARTIES, b.parties); fill(RISK_SNAPSHOTS, b.snapshots); fill(RISK_ENT, []); fill(RISK_LIVE_AUDITS, b.liveAudits ?? []);
    setApprovals("risk", b.approvals);
  },
  issues(b) { DATA.issues = b.issues; setApprovals("issues", b.approvals); },
  reports(b) { DATA.reports = b.reports.map((x: any) => ({ ...x })); fill(SCHED_PACKS, b.schedules); fill(COMPANY_DOMAINS, b.domains ?? []); setApprovals("reports", b.approvals); },
  /** WS9: GET ws/data/actionable (see PATHS). */
  work(b) { wsMeta.set({ actionable: b }); },
  vendors(b) { DATA.vendors = b.vendors; fill(VENDOR_REQS, b.requests); setApprovals("vendors", b.approvals); g4Meta.set({ contacts: b.contacts, vendorQs: b.questionnaires, mail: !!b.mail, linkDays: b.linkDays, portalContacts: b.portalContacts ?? [] }); setVendorRulesFromServer(b.settings); },
  questionnaires(b) {
    DATA.questionnaires = b.questionnaires; fill(ANSWER_LIB, b.answers); fill(KB_DOCS, b.docs); setApprovals("questionnaires", b.approvals);
    g4Meta.set({ assigned: b.assigned }); if (b.filesConfigured) wsMeta.set({ filesConfigured: true, ...(b.uploadMax ? { uploadMax: b.uploadMax } : {}) });
  },
  trust(b) {
    DATA.trust = b.resources; const p = b.public; g4Meta.set({ trustPublic: p, subscribers: b.subscribers ?? 0, trustPage: b.publicPage ?? null, trustSectionsPending: b.sectionsPending ?? null, trustNda: b.nda ?? null, trustPrivacyUrl: b.privacyUrl ?? "" });
    fill(TRUST_FAQ, p.faq ?? []); fill(TRUST_SUBPROC, p.subprocessors ?? []); fill(TRUST_UPDATES, p.updates ?? []);
    // admins and owners get the company's choice; anyone else only sees which sections were sent
    TRUST.sections = b.sections ?? sectionsOf({ faq: !!p.faq, subprocessors: !!p.subprocessors, updates: !!p.updates, documents: !!p.documents, controls: !!p.controls });
    TRUST.accounts = b.accounts ?? []; TRUST.requests = b.requests ?? []; TRUST.decisions = b.decisions ?? []; TRUST.blocked = b.blocked ?? []; TRUST.chats = b.chats ?? [];
    TRUST.chatbot = b.chatbot ?? p.chatbot; TRUST.activity = b.activity ?? []; TRUST.modeHist = b.modeHist ?? [];
    if (b.approvals) setApprovals("trust", b.approvals);
    if (b.filesConfigured) wsMeta.set({ filesConfigured: true, ...(b.uploadMax ? { uploadMax: b.uploadMax } : {}) });
  },
  commitments(b) {
    DATA.commitments = b.commitments; fill(STANDARD_TERMS, b.terms);
  },
  /** The notification rules (with their versions: a change sends the one on screen), who decides a breach, the tiles and the register. The list is read a
   *  page at a time, and a record when it is opened (services/incidents.ts). */
  incidents(b) { g4Meta.set({ incidents: b }); DATA.incidentRules = b.rules; },
  audits(b) { DATA.audits = b.audits; DATA.auditStages = b.stages; g4Meta.set({ auditors: b.auditors, riskSnapshots: b.riskSnapshots ?? [] }); },
  /** The company's real audit log (newest 500), its verification and the evidence packages. */
  auditlog(b) {
    fill(WS_AUDIT, (b.entries as any[]).slice().reverse());
    const v = b.verification; // the last verification (verifying recomputes the whole chain, so it runs only when asked)
    g4Meta.set({ auditlog: { firstBad: v?.firstBad ?? null, verifiedAt: v?.at ?? null, verifiedBy: v?.by, checked: v?.entries, packages: b.packages ?? [], ropa: b.ropa ?? [] } });
    setApprovals("auditlog", b.ropaApprovals ?? []); // GAP-072: the RoPA register's requests (Audit Logs › RoPA approvals)
  },
  /** AI governance: the register (systems carry their derived lifecycle, obligations and pending markers) and discovered AI. */
  ai(b) { DATA.ai = b.systems; fill(G6.shadow, b.shadow); setApprovals("ai", b.approvals); },
  /** The AI Assistant: the company's AI setting, agents, their runs and MCP grants. Questions and answers are never loaded (not stored). */
  assistant(b) {
    g6Settings.set({ s: b.settings }); fill(G6.agents, b.agents); fill(G6.runs, b.runs); fill(G6.mcp, b.mcp);
    setApprovals("assistant", b.approvals);
  },
  /** API keys (prefixes only), webhooks, custom tests and the event stream. */
  api(b) {
    fill(G6.keys, b.keys); fill(G6.hooks, b.hooks); fill(G6.tests, b.tests); fill(G6.events, b.events); fill(G6.webhookEvents, b.webhookEvents); G6.revealMinutes = b.revealMinutes ?? 60;
    setApprovals("api", b.approvals);
  },
  /** Integrations: the connectors the platform offers, the company's connections (checks, matched accounts) and the sync history. */
  integrations(b) { g7.set({ providers: b.providers, connections: b.connections, runs: b.runs }); setApprovals("integrations", b.approvals); },
  /** Posture figures of the modules the person cannot open (scores and statuses only, no titles or owners). Loaded last: a module whose full
   *  records loaded (`loaded`: by role, or by the Internal Auditor duty) keeps them. */
  overview(b, loaded = {}) {
    if (b.frameworks && !loaded.frameworks) LOADERS.frameworks(b.frameworks);
    if (b.controls && !loaded.controls) DATA.controls = b.controls;
    if (b.risks && !loaded.risk) DATA.risks = riskNormRows(b.risks);
    if (b.issues && !loaded.issues) DATA.issues = b.issues;
    if (b.vendors && !loaded.vendors) DATA.vendors = b.vendors;
    if (b.audits && !loaded.audits) DATA.audits = b.audits.map((a: any) => ({ ...a, findings: a.findings ?? [] })); // the figures hold no findings: an empty list
  },

};
/** A loader whose route is not named after its module: My Work reads what is waiting for the person (WS9). */
const PATHS: Record<string, string> = { work: "actionable" };
/** The requests each module's answer lists, by their kind. */
const APPROVAL_KINDS: Record<string, readonly string[]> = {
  controls: ["control.exception", "control.restore"], policies: ["policy.emergency", "policy.approve"], people: ["mfa-reset-member", "password-recovery-member", "offboard"], access: ["access-request"], evidence: ["evidence.delete"],
  risk: ["risk.board-evidence", "risk.import"], issues: ["issue.close"], incidents: ["incident.close", "incident.breach", "incident.rule"], reports: ["report.distribution", "report.domain"],
  vendors: ["vendor.request.critical", "vendor.gate", "vendor.tier", "vendor.waiver", "vendor.portal.mfa-reset"], questionnaires: ["q.send", "q.publish"],
  trust: ["trust.publish", "trust.public-page", "trust.section-controls", "trust.nda"], auditlog: ROPA_KINDS, ai: ["ai.guardrail", "ai.archive"],
  assistant: ["ai.enable", "ai.mask", "assistant.agent.enable", "assistant.agent.autonomy", "assistant.agent.recertify", "assistant.mcp.grant"], api: ["api.key", "api.webhook"], integrations: ["integration.connect"],
};
function setApprovals(mod: string, list: Approval[]) {
  const kinds = APPROVAL_KINDS[mod] ?? [];
  approvals.set((s) => ({ list: [...list, ...s.list.filter((a) => !kinds.includes(a.kind))] }));
}

/** Shown once a duty has ended: the modules it opened are closed and empty from this load on. */
export const DUTIES_CHANGED = "Your duties have changed. The menu shows what you can open now.";
let inflight: Promise<void> | null = null;
let loadedFor = "";
/** Empties what one module's answer filled. */
const EMPTY: Record<string, () => void> = {
  frameworks() { DATA.frameworks = []; },
  controls() { DATA.controls = []; DATA.tests = []; DATA.archivedControls = []; DATA.archivedTests = []; wsMeta.set({ library: [] }); },
  policies() { DATA.policies = []; },
  people() { DATA.people = []; wsMeta.set({ offboarding: [] }); },
  access() { DATA.access = []; fill(ACCESS_REQUESTS, []); fill(ACCESS_REVIEWS, []); },
  evidence() { DATA.evidence = []; },
  risk() { DATA.risks = []; fill(RISK_PARTIES, []); fill(RISK_SNAPSHOTS, []); fill(RISK_ENT, []); fill(RISK_LIVE_AUDITS, []); },
  issues() { DATA.issues = []; },
  reports() { DATA.reports = []; fill(SCHED_PACKS, []); fill(COMPANY_DOMAINS, []); },
  work() { wsMeta.set({ actionable: null }); },
  vendors() { DATA.vendors = []; fill(VENDOR_REQS, []); g4Meta.set({ contacts: [], vendorQs: [], portalContacts: [] }); resetVendorRules(); },
  questionnaires() { DATA.questionnaires = []; fill(ANSWER_LIB, []); fill(KB_DOCS, []); g4Meta.set({ assigned: [] }); },
  trust() {
    DATA.trust = []; fill(TRUST_FAQ, []); fill(TRUST_SUBPROC, []); fill(TRUST_UPDATES, []);
    TRUST.accounts = []; TRUST.requests = []; TRUST.decisions = []; TRUST.blocked = []; TRUST.chats = []; TRUST.activity = []; TRUST.modeHist = [];
    g4Meta.set({ trustPublic: null, subscribers: 0, trustPage: null, trustNda: null, trustPrivacyUrl: "", trustSectionsPending: null });
  },
  commitments() { DATA.commitments = []; fill(STANDARD_TERMS, []); },
  incidents() { g4Meta.set({ incidents: null }); DATA.incidents = []; DATA.incidentRules = []; },
  audits() { DATA.audits = []; g4Meta.set({ auditors: [], riskSnapshots: [] }); },
  auditlog() { fill(WS_AUDIT, []); g4Meta.set({ auditlog: { firstBad: null, verifiedAt: null, packages: [] } }); },
  ai() { DATA.ai = []; fill(G6.shadow, []); },
  assistant() { g6Settings.set({ s: null }); fill(G6.agents, []); fill(G6.runs, []); fill(G6.mcp, []); },
  api() { fill(G6.keys, []); fill(G6.hooks, []); fill(G6.tests, []); fill(G6.events, []); fill(G6.webhookEvents, []); },
  integrations: clearG7,
};
/** A module the server does not open for this person (any more): nothing of it stays in the page. */
const emptyModule = (mod: string) => { EMPTY[mod]?.(); setApprovals(mod, []); };
/** Empties every server-backed collection (another company or role: nothing of the previous one may remain on screen). */
function clearAll() {
  for (const mod of Object.keys(EMPTY)) emptyModule(mod);
  DATA.evidenceRequests = []; setAcks("", {}); setFeedback([]); delegations.set({ list: [] });
  approvals.set((s) => ({ list: s.list.filter((a) => !SERVER_KINDS.includes(a.kind)) }));
  wsMeta.set({ members: [], library: [], loaded: {}, actionable: null, ready: false });
  clearNotices();
}
/** The shell opened the workspace (a sign-in, another company or role): the page waits for the records, whatever was on screen before. */
export function openWorkspace(): Promise<void> { wsMeta.set({ ready: false }); return loadWorkspace(); }
/** Loads every server module the person's role may open. Safe to call often: concurrent calls share one load. */
export function loadWorkspace(): Promise<void> {
  if (!API_ON || !API_BASE) return Promise.resolve();
  if (inflight) return inflight;
  // platform staff (Admin Console only) have no company workspace: nothing to load, and asking would only be refused
  if (!allowedSpaces(appStore.get().role).includes("ws")) { clearAll(); loadedFor = ""; wsMeta.set({ error: "" }); bumpData(); return Promise.resolve(); }
  inflight = (async () => {
    wsMeta.set({ loading: true });
    const role = appStore.get().role; const key = `${appStore.get().company?.ref ?? ""}|${role}`;
    if (key !== loadedFor) { clearAll(); loadedFor = key; }
    let moved = false;
    /** ACC-13: the session is in another company now: nothing more is read, and what is on screen stays (the shell says so and offers a reload). */
    const stop = (e: unknown) => { if (isCompanyMoved(e)) { moved = true; throw e; } };
    try {
      const members = await apiFetch<WsMember[]>("/ws/members").catch((e: unknown) => { stop(e); return [] as WsMember[]; });
      let loaded: Record<string, boolean> = {}; let failed: string[] = []; let why = ""; let duties = false; let refused = false;
      // each module on its own: one that fails (a server error, a missing setting) must not leave every other module empty
      const mods = Object.keys(LOADERS);
      for (let k = 0; k < mods.length; k++) {
        const mod = mods[k]; if (!modAllowed(role, "ws", mod)) continue;
        try { LOADERS[mod](await apiFetch<any>(`/ws/data/${PATHS[mod] ?? mod}`), loaded); loaded[mod] = true; }
        catch (e) {
          stop(e);
          if (e instanceof ApiError && e.status === 403) {
            if (!roleOpens(role, mod)) { // opened by a duty that has since ended: what the duty opened is emptied and closed, and the load starts again with what the role opens
              setDutyMods([]); for (const m of mods) if (!modAllowed(role, "ws", m)) emptyModule(m);
              loaded = {}; failed = []; why = ""; duties = true; k = -1; continue;
            }
            emptyModule(mod); refused = true;
          }
          failed.push(TITLE[mod]?.[0] ?? mod); if (!why && e instanceof ApiError && e.status > 0 && e.status < 500) why = e.message;
        }
      }
      // the role this page knows no longer opens a module: the server says what the role is now, and the load below starts again for it
      if (refused) { await refreshRole(); if (appStore.get().role !== role) failed = []; }
      // WS4: evidence requests (not a module of their own: the request pages are under My Work, an external auditor's under Evidence; the
      // server sends only what the person may see, an auditor the people they may ask by name and reference, and a company admin the
      // external auditors who may be added to a request: follow-up 3)
      if (["admin", "owner", "analyst", "employee", "auditor"].includes(role.replace(/\d+$/, ""))) {
        try { const b = await apiFetch<any>("/ws/data/evidence-requests"); DATA.evidenceRequests = b.requests; erMeta.set({ reminderDays: b.reminderDays, overdueAt: b.overdueAt ?? "end-of-day", assignees: b.assignees ?? [], auditors: b.auditors ?? [] }); loaded.requests = true; }
        catch (e) { stop(e); failed.push("Evidence requests"); if (!why && e instanceof ApiError && e.status > 0 && e.status < 500) why = e.message; }
      }
      refreshFrameworkCounts();
      wsMeta.set({ members, loaded, error: failed.length ? `Could not load ${failed.join(", ")}${why ? ` (${why})` : ""}. Reload the page to try again.` : duties ? DUTIES_CHANGED : "" });
    } catch (e) {
      if (!moved) wsMeta.set({ error: e instanceof ApiError && e.status > 0 && e.status < 500 ? e.message : "Could not load your workspace. Reload the page to try again." });
    } finally {
      inflight = null;
      if (moved) wsMeta.set({ loading: !wsMeta.get().ready }); // a first load that stopped shows no records at all, not an empty company
      else { wsMeta.set({ loading: false, ready: true }); bumpData(); void refreshNotices(); /* phase 4a: a change may have told someone; the bell follows */ }
    }
    // the company or role changed while loading: load again for the current one (the first result is replaced)
    if (`${appStore.get().company?.ref ?? ""}|${appStore.get().role}` !== key) await loadWorkspace();
  })();
  return inflight;
}

/** After a change: a load already under way may have read the data before the change was made (the reload after a previous change, two
 *  quick clicks), so wait for it and load once more; the same before a notice opens its record. Changes made while that load runs share the next one. */
export async function loadFresh(): Promise<void> {
  if (inflight) await inflight.catch(() => undefined);
  await loadWorkspace();
}

/** Sensitive changes (MFA resets, offboarding) need the password confirmed in the last few minutes: the prompt (components/kit/StepUp.tsx)
 *  asks once, then the change is sent again. */
export const STEP_UP = "Confirm your password first.";
export const stepUp = createStore<{ answer: ((ok: boolean) => void) | null }>({ answer: null });
const askPassword = () => new Promise<boolean>((resolve) => stepUp.set({ answer: (ok) => { stepUp.set({ answer: null }); resolve(ok); } }));
/** EDGE-18: the version this screen holds of the record named in the path (lib/recordPath.ts), when exactly one loaded record has that id;
 *  the server refuses the change (409) if the record has changed since. */
export function recordVersionFor(path: string, data: Record<string, unknown> = DATA as unknown as Record<string, unknown>): number | null {
  const id = decodeURIComponent(recordIdIn(path.split("?")[0].split("/").filter(Boolean))); if (!id) return null; const hold = heldVersion(id); // text typed from an older version still open on the page (lib/recordHold.ts)
  const found = new Set<number>();
  for (const v of Object.values(data)) if (Array.isArray(v)) for (const r of v) if (r && typeof r === "object" && (r as { id?: unknown }).id === id && typeof (r as { _v?: unknown })._v === "number") found.add((r as { _v: number })._v);
  if (!found.size) return hold; // a record kept outside DATA (a connection)
  if (found.size !== 1) return null;
  const now = [...found][0]; return Math.min(now, hold ?? now);
}
const withVersion = (path: string, init: RequestInit): RequestInit => {
  const v = recordVersionFor(path); if (v === null) return init;
  return { ...init, headers: { ...(init.headers as Record<string, string> | undefined), "X-Record-Version": String(v) } };
};
/** EDGE-11: the whole change (password prompt, retry and reload included) counts as one write for the button that started it. */
const send = <T,>(path: string, init0: RequestInit): Promise<T> => guardedWrite(() => sendOnce<T>(path, init0));
const sendOnce = async <T,>(path: string, init0: RequestInit): Promise<T> => {
  let out: T; const init = withVersion(path, init0);
  try { out = await apiFetch<T>(path, init); }
  catch (e) {
    if (!(e instanceof ApiError && e.status === 403 && e.message === STEP_UP) || !(await askPassword())) throw e;
    out = await apiFetch<T>(path, init);
  }
  await loadFresh(); return out;
};
/** A change on the server, then a reload of the workspace data so every screen shows the result. */
export const wsPost = <T,>(path: string, body: unknown = {}) => send<T>(path, { method: "POST", body: JSON.stringify(body) });
export const wsDelete = <T,>(path: string) => send<T>(path, { method: "DELETE" });
export const wsPatch = <T,>(path: string, body: unknown) => send<T>(path, { method: "PATCH", body: JSON.stringify(body) });
/** Uploads a file's bytes (the server checks type, size and content). */
export function wsUpload<T>(path: string, file: File): Promise<T> { return guardedWrite(() => uploadOnce<T>(path, file)); }
async function uploadOnce<T>(path: string, file: File): Promise<T> {
  const v = recordVersionFor(path);
  const res = await netFetch(`${API_BASE}${path}${path.includes("?") ? "&" : "?"}name=${encodeURIComponent(file.name)}`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/octet-stream", Accept: "application/json", ...(v === null ? {} : { "X-Record-Version": String(v) }) }, body: file,
  }, UPLOAD_TIMEOUT_MS);
  if (!res.ok) { let m = `${res.status} ${res.statusText}`; let code: string | undefined; try { const j = await res.json(); if (j && typeof j.error === "string") m = j.error; if (j && typeof j.code === "string") code = j.code; } catch { /* no JSON */ } throw new ApiError(res.status, m, code); }
  const out = (res.status === 204 ? undefined : await res.json()) as T; await loadFresh(); return out;
}
