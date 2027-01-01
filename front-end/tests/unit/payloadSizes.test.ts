import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COOKIE, handle, queryOf, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, PAGE_DEFAULT, PAGE_MAX } from "@/server/ws/store";
import { QUERY_DATASETS, type QueryAnswer } from "@/server/ws/query";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { needsStepUp } from "@/lib/exportDatasets";
import { EXPORT_MAX_BYTES, EXPORT_TOO_LARGE } from "@/lib/exportPolicy";

/* Paging phase 0: the payload-size harness. Every `GET ws/data/<module>` route is answered for a company admin (who sees the most) after its
   main record kinds are filled with realistic synthetic records, 1,000 of each (always) and 5,000 of each (PAYLOAD_5000=1, a manual run), and
   the JSON answer is measured. A route answering more than 4.5 MB at 1,000 records fails the test: that is Vercel's limit on a function's
   response, beyond which the screen gets an error instead of its data. PAYLOAD_REPORT=<file> writes the Markdown table
   (docs/architecture/PAYLOAD_SIZES.md is that table from a manual run of both sizes). Synthetic people, companies and text only. */
const LIMIT = 4.5 * 1024 * 1024;
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
const T0 = 1_800_000_000_000; const DAY = 86_400_000;

/* ---------- synthetic text and people ---------- */
const WORDS = ["access", "review", "quarterly", "control", "evidence", "owner", "vendor", "policy", "encryption", "backup", "incident", "response", "logging",
  "network", "segmentation", "privileged", "accounts", "retention", "training", "awareness", "supplier", "assessment", "change", "management", "monitoring",
  "configuration", "baseline", "vulnerability", "patching", "recovery", "continuity", "classification", "handling", "approval", "exception", "register"];
/** Deterministic text of about `n` characters. */
const say = (i: number, n: number) => { const out: string[] = []; let len = 0, k = i * 7 + 3; while (len < n) { const w = WORDS[k % WORDS.length]; out.push(w); len += w.length + 1; k = (k * 31 + 11) % 9973; } const s = out.join(" ").slice(0, n); return s.charAt(0).toUpperCase() + s.slice(1); };
const FIRST = ["Alex", "Blair", "Casey", "Drew", "Emery", "Finley", "Gray", "Harper", "Indy", "Jordan", "Kai", "Logan", "Morgan", "Noel", "Parker", "Quinn", "Reese", "Sage", "Taylor", "Val"];
const LAST = ["Avery", "Brooks", "Chen", "Diaz", "Ellis", "Fischer", "Garcia", "Hart", "Ito", "Jensen", "Kim", "Lopez", "Morgan", "Nair", "Okafor", "Park", "Quint", "Rossi", "Silva", "Tan"];
const name = (i: number) => `${FIRST[i % 20]} ${LAST[Math.floor(i / 20) % 20]}`;
const uid = (i: number) => `00000000-0000-4000-8000-${String(100000 + (i % 400)).padStart(12, "0")}`;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const iso = (ms: number) => new Date(ms).toISOString();
const SYSTEMS = ["Payroll", "CRM", "Data Warehouse", "Wiki", "Source Control", "Cloud Console", "Ticketing", "HR System", "Billing System", "Email", "VPN", "Identity Admin"];
const LEVELS = ["Read", "Write", "Read", "Admin", "Write"];
const at = (i: number) => T0 - 400 * DAY + i * 60_000;
const att = (i: number, k: number) => ({ id: `f${i}-${k}`, name: `${say(i + k, 24).replace(/ /g, "-").toLowerCase()}.pdf`, size: "184 KB", bytes: 188_416, by: name(i), byId: uid(i), at: iso(at(i)), path: `tenant/EV-${i}/f${i}-${k}.pdf`, sha256: "a".repeat(64), type: "application/pdf", scan: { status: "Clean", engine: "synthetic", at: iso(at(i)) } });
const hist = (i: number, n: number) => Array.from({ length: n }, (_, k) => ({ ts: day(at(i) + k * DAY), by: name(i + k), a: say(i + k, 70) }));

/* ---------- one record of each kind (the shapes the server writes) ---------- */
/** `n`: the number of main records (a review holds a tenth of the grants: the privileged accounts). */
type Gen = (i: number, n?: number) => Record<string, unknown>;
const GEN: Record<string, Gen> = {
  grant: (i) => ({ id: `G-${i}`, userId: uid(i), user: name(i), system: SYSTEMS[i % 12], level: LEVELS[i % 5], status: "Active", granted: iso(at(i)), source: `request AR-${i}` }),
  contractor: (i) => ({ id: `C-${i}`, name: name(i + 7), role: "Contractor", dept: ["Finance", "Engineering", "Sales", "Support", "Legal", "IT"][i % 6], contractor: true, addedBy: name(1), addedAt: at(i) }),
  "access-request": (i) => ({ id: `AR-${i}`, user: name(i), userId: uid(i), requester: name(i), requesterId: uid(i), system: SYSTEMS[i % 12], level: LEVELS[i % 5], reason: say(i, 80),
    status: i % 5 ? "Approved" : "Pending", stage: "", ...(i % 5 ? { decidedBy: name(i + 1), decisionReason: say(i + 1, 60) } : {}), at: at(i) }),
  "access-review": (i, n = 1000) => ({ id: `REV-${i}`, name: `Quarterly access review ${i}`, scope: "All accounts", status: i % 4 ? "Complete" : "Open", createdBy: name(1), createdById: uid(1), at: at(i),
    accounts: Array.from({ length: Math.max(1, Math.round(n / 10)) }, (_, k) => ({ id: `REV-${i}-${k + 1}`, grantId: `G-${k + 1}`, userId: uid(k), user: name(k), system: SYSTEMS[k % 12], level: LEVELS[k % 5], decision: i % 4 ? "Keep" : "", ...(i % 4 ? { decidedBy: name(2), decidedById: uid(2) } : {}) })) }),
  control: (i) => ({ id: `CTL-${i}`, title: say(i, 48), domain: ["Governance", "Identity & Access", "Operations", "Cryptography", "Logging"][i % 5], owner: name(i), ownerId: uid(i), status: ["Pass", "Needs evidence", "Fail"][i % 3],
    map: { "iso27001-2022": [`A.5.${(i % 37) + 1}`, `A.8.${(i % 34) + 1}`], soc2: [`CC6.${(i % 8) + 1}`] }, custom: true, ...(i % 3 === 0 ? { attestation: { by: name(i), byId: uid(i), at: iso(at(i)), note: say(i, 90) } } : {}) }),
  test: (i) => ({ id: `T-${i}`, name: say(i, 40), source: "Manual", controls: [`CTL-${i}`, `CTL-${i + 1}`], logic: say(i, 140), result: ["Pass", "Fail", "Needs data"][i % 3], cadence: "Quarterly", last: `${day(at(i))} 09:00 UTC`,
    items: Array.from({ length: 3 }, (_, k) => ({ item: say(i + k, 40), result: k ? "Pass" : "Fail" })), note: say(i, 60) }),
  evidence: (i) => ({ id: `EV-${i}`, name: say(i, 40), type: "PDF", updated: day(at(i)), by: name(i), byId: uid(i), note: say(i, 100), ver: 2, attachments: [att(i, 1), att(i, 2)],
    history: [{ ver: 1, at: iso(at(i)), by: name(i), byId: uid(i), note: say(i, 50) }, { ver: 2, at: iso(at(i) + DAY), by: name(i), byId: uid(i), note: say(i + 1, 50) }],
    review: { status: ["Accepted", "Pending review", "Rejected"][i % 3], by: name(i + 1), byId: uid(i + 1), at: iso(at(i) + 2 * DAY), note: say(i, 40) }, controls: [`CTL-${i}`], requestIds: [] }),
  "evidence-request": (i) => ({ id: `ER-${i}`, title: `${say(i, 30)} for CTL-${i}`, controlId: `CTL-${i}`, controlTitle: say(i, 48), fw: null, ref: null, requester: name(1), requesterId: uid(1), assignee: name(i), assigneeId: uid(i),
    due: day(at(i) + 30 * DAY), dueAt: at(i) + 31 * DAY, dueTime: null, instructions: say(i, 220), types: ["pdf", "png"], status: ["Accepted", "Submitted", "Open", "Overdue"][i % 4], evidenceIds: [`EV-${i}`], drafts: [],
    submissions: [{ n: 1, at: iso(at(i) + 5 * DAY), by: name(i), byId: uid(i), evidenceId: `EV-${i}`, ver: 1, files: [{ id: `f${i}-1`, name: "export.pdf" }], note: say(i, 60) }], rejection: null, cancelled: null,
    events: [{ status: "Open", at: iso(at(i)), by: name(1) }, { status: "Submitted", at: iso(at(i) + 5 * DAY), by: name(i) }], notified: { reminder: null, overdue: null } }),
  risk: (i) => ({ id: `RK-${i}`, title: say(i, 50), desc: say(i, 240), cat: ["Cyber", "Operational", "Compliance", "Third party"][i % 4], team: "Security", jur: "Global", register: "Information Security", owner: name(i), ownerId: uid(i),
    l: 3, i: 4, cl: 2, ci: 3, rl: 2, ri: 2, status: ["Open", "In review", "Accepted", "Closed"][i % 4], treat: "Mitigate", review: "Approved", linked: [`CTL-${i}`, `CTL-${i + 1}`], identified: day(at(i)), reviewed: day(at(i) + 90 * DAY),
    history: hist(i, 4), actions: [{ text: say(i, 60), owner: name(i), ownerId: uid(i), due: day(at(i) + 60 * DAY), done: false }, { text: say(i + 1, 60), owner: name(i + 1), ownerId: uid(i + 1), due: day(at(i) + 90 * DAY), done: true }],
    lastEditedBy: name(i), lastEditedById: uid(i) }),
  "risk-snapshot": (i) => ({ id: `RS-${i}`, at: `${day(at(i))} 10:00`, count: 120, scope: "All risks", hash: "b".repeat(12), sha256: "b".repeat(64), by: name(1), byId: uid(1), content: Array.from({ length: 120 }, (_, k) => ({ id: `RK-${k}`, title: say(k, 50) })) }),
  vendor: (i) => ({ id: `V-${i}`, name: `${say(i, 14)} ${i}`, cat: ["SaaS", "Infrastructure", "Payments", "Consulting"][i % 4], tier: ["High", "Medium", "Low"][i % 3], score: 60 + (i % 40), status: "Active", gate: "Approved",
    nextReview: day(at(i) + 365 * DAY), certs: [{ id: `c${i}-1`, type: "ISO/IEC 27001", expires: day(at(i) + 300 * DAY), recordedBy: name(i) }, { id: `c${i}-2`, type: "SOC 2 Type II", expires: day(at(i) + 200 * DAY), recordedBy: name(i) }],
    findings: [{ id: `vf${i}`, title: say(i, 40), sev: "Medium", status: "Open", by: name(i), at: day(at(i)) }], monitoring: [], apps: [{ name: say(i, 12), users: 40, sanctioned: true }],
    reassessments: [{ at: day(at(i)), by: name(i), recordedBy: name(i), score: 70, outcome: say(i, 40) }], requestedBy: name(i), requestedById: uid(i), approvedBy: name(i + 1), data: true,
    ...(i % 5 === 0 ? { logo: `data:image/png;base64,${"iVBORw0KGgo".padEnd(8000, "A")}` } : {}) }), // one in five with a 128px logo (about 6 KB)
  "vendor-request": (i) => ({ id: `VR-${i}`, name: `${say(i, 14)} ${i}`, cat: "SaaS", reason: say(i, 120), requester: name(i), requesterId: uid(i), data: true, crit: "Medium", at: day(at(i)), status: i % 3 ? "Approved" : "Pending" }),
  "vendor-questionnaire": (i) => ({ id: `VQ-${i}`, vendorId: `V-${i}`, vendor: `${say(i, 14)} ${i}`, contact: name(i), contactId: uid(i), customer: "Acme Test Co", questions: Array.from({ length: 12 }, (_, k) => ({ q: say(k, 70), required: k < 6 })),
    answers: Array.from({ length: 12 }, (_, k) => say(i + k, 90)), status: i % 2 ? "Submitted" : "Sent", sentBy: name(1), sentById: uid(1), at: day(at(i)) }),
  issue: (i) => ({ id: `ISS-${i}`, title: say(i, 50), sev: ["High", "Medium", "Low"][i % 3], status: ["Open", "In progress", "Closed"][i % 3], owner: name(i), ownerId: uid(i), dueDate: day(at(i) + 45 * DAY), createdBy: name(1), createdById: uid(1),
    tasks: Array.from({ length: 3 }, (_, k) => ({ text: say(i + k, 50), done: k === 0 })), rootCause: say(i, 160), corrective: say(i + 1, 160), linkedControls: [`CTL-${i}`], linkedRisks: [`RK-${i}`], source: "Internal audit" }),
  policy: (i) => { const body = say(i, 1500); return { id: `POL-${i}`, name: `${say(i, 30)} policy`, status: "Active", ver: "1.0", owner: name(i), ownerId: uid(i), creator: name(i), creatorId: uid(i), review: day(at(i) + 365 * DAY), body,
    versions: [{ ver: "1.0", name: `${say(i, 30)} policy`, status: "Published", body, note: say(i, 60), cycle: 12, author: name(i), authorId: uid(i), editors: [name(i)], editorIds: [uid(i)], lastEditor: name(i), lastEditorId: uid(i), createdAt: day(at(i)),
      approver: name(i + 1), approverId: uid(i + 1), approverRole: "admin", approvedBy: name(i + 1), approvedById: uid(i + 1), approvedAt: day(at(i) + DAY), approvalReason: say(i, 40), effective: day(at(i) + 2 * DAY), publishedBy: name(i), publishedById: uid(i), publishedAt: day(at(i) + 2 * DAY) }],
    changeLog: Array.from({ length: 4 }, (_, k) => ({ at: day(at(i) + k * DAY), ver: "1.0", by: name(i), action: say(k, 30), reason: say(i + k, 50) })), exceptions: [], mappedControls: [`CTL-${i}`] }; },
  "policy-ack": (i) => ({ policyId: `POL-${(i % 50) + 1}`, userId: uid(i), name: name(i), ver: "1.0", at: iso(at(i)) }),
  questionnaire: (i) => ({ qid: `Q-${i}`, name: `${say(i, 20)} security questionnaire`, total: 40, answered: 40, status: "Complete", dueDate: day(at(i) + 20 * DAY), author: name(i), authorId: uid(i), editors: [{ id: uid(i), name: name(i) }],
    questions: Array.from({ length: 40 }, (_, k) => say(k, 70)), answers: Array.from({ length: 40 }, (_, k) => ({ n: k + 1, q: say(k, 70), a: say(i + k, 160), source: "library", at: at(i) })) }), // 40 questions (a short one)
  answer: (i) => ({ id: `ANS-${i}`, q: say(i, 80), a: say(i + 1, 260), verified: i % 4 !== 0, uses: i % 9, author: name(i), authorId: uid(i), verifiedBy: name(i + 1), verifiedById: uid(i + 1) }),
  "ai-system": (i) => ({ id: `AI-${i}`, name: `${say(i, 16)} model ${i}`, purpose: say(i, 120), tier: "Limited", status: "Approved", owner: name(i), ownerId: uid(i), basis: say(i, 60), added: day(at(i)), lastReview: day(at(i)), nextReview: day(at(i) + 365 * DAY),
    surface: "Internal", model: "Synthetic LM", provider: "Example AI", dataReached: say(i, 50), autonomy: "Suggests only", users: "Employees", tools: say(i, 40), discovered: "Register", guardrail: say(i, 80), euClass: "Limited risk", euRationale: say(i, 120),
    euState: { state: "Confirmed", draftBy: name(i), draftById: uid(i), by: name(i + 1), byId: uid(i + 1), at: day(at(i)) },
    fria: { status: "Done", date: day(at(i)), by: name(i), byId: uid(i), summary: say(i, 200), review: "Approved", submittedBy: name(i), submittedById: uid(i), approvedBy: name(i + 1), approvedById: uid(i + 1), version: 1 }, friaVersions: [],
    bias: { status: "Tested", last: day(at(i)), result: say(i, 40), by: name(i) }, oversight: [say(i, 40), say(i + 1, 40)], signals: [], registeredBy: name(i), registeredById: uid(i) }),
  "ai-shadow": (i) => ({ id: `SH-${i}`, name: `${say(i, 12)} ${i}`, users: 3 + (i % 40), source: "Okta", status: "Open", firstSeen: day(at(i)) }),
  "agent-run": (i) => ({ id: `RUN-${i}`, agentId: `AG-${(i % 5) + 1}`, agent: "Overdue evidence nudger", at: at(i), change: say(i, 60), draft: say(i, 400), recipients: [uid(i), uid(i + 1)], decision: ["Approved & applied", "Rejected", "Pending"][i % 3],
    requestedBy: "System", requestedById: "", decidedBy: name(i), decidedReason: say(i, 40), records: [`ER-${i}`, `ER-${i + 1}`] }),
  incident: (i) => ({ id: `INC-${i}`, title: say(i, 80), reportTitle: say(i, 80), description: say(i, 600), status: i % 5 ? "Closed" : "Investigating", severity: ["Critical", "High", "Medium", "Low"][i % 4], type: "Other", reporterId: uid(i + 1), reporter: name(i + 1), reportedAt: at(i), noticedAt: at(i), awareAt: at(i),
    leadId: uid(i), lead: name(i), ledIds: [uid(i)], restricted: i % 6 === 0, accessIds: [uid(i + 2)], personalData: "yes", assessment: { dataKinds: say(i, 200), people: say(i, 100) }, impact: say(i, 300), rootCause: say(i, 300), lessons: say(i, 300), links: [], nextDueAt: i % 5 ? null : T0 + 5 * DAY, needsDecision: false,
    ...(i % 5 ? { closedAt: at(i) + DAY, closedBy: name(i + 1), closedById: uid(i + 1), outcome: say(i, 200), outcomeKind: "Resolved" } : {}) }),
  "incident-decision": (i) => ({ id: `INC-${i}.d1`, incidentId: `INC-${i}`, at: at(i), deciderId: uid(i + 1), decider: name(i + 1), as: "admin", setting: "duty", outcome: { breach: true, authority: true, people: false, customers: true }, reasons: say(i, 600), severity: "High", type: "Other", awareAt: at(i) }),
  "incident-notice": (i) => ({ id: `INC-${i}.n1`, incidentId: `INC-${i}`, recipient: "customers", name: say(i, 40), hours: 48, source: say(i, 60), dueAt: T0 + 5 * DAY, status: i % 5 ? "Sent" : "Due", byData: true, createdAt: T0, notified: {}, sends: [] }),
  commitment: (i) => ({ id: `CM-${i}`, name: `${say(i, 20)} agreement`, detail: say(i, 200), status: i % 4 ? "OK" : "Review", by: name(i), byId: uid(i), at: day(at(i)) }),
  "webhook-delivery": (i) => ({ id: `WD-${i}`, hookId: `WH-${(i % 5) + 1}`, event: "risk.updated", at: at(i), status: 200, ms: 120, error: "" }),
  "trust-request": (i) => ({ id: `TR-${i}`, who: `person${i}@customer${i % 300}.example`, whoId: "", company: `Customer${i % 300}`, resource: "Documents under NDA", resourceId: "", reason: say(i, 90), at: day(at(i)), atMs: at(i),
    status: i % 4 ? "Approved" : "Pending", ...(i % 4 ? { by: name(1), byId: uid(1), note: say(i, 40), decidedAt: day(at(i) + DAY), granted: ["TRR-1", "TRR-2"] } : {}) }),
  "trust-chat": (i) => ({ id: `TC-${i}`, at: day(at(i)), atMs: at(i), who: `customer${i % 300}.example`, whoId: "", q: say(i, 90), a: say(i + 1, 200), answered: true }),
  "trust-account": (i) => ({ id: `TA-${i}`, company: `Customer${i}`, domain: `customer${i}.example`, nda: "", viewers: [`person${i}@customer${i}.example`], people: [{ key: `e:${"c".repeat(40)}`, email: `person${i}@customer${i}.example`, nda: { at: day(at(i)), by: `p***@customer${i}.example` }, access: ["TRR-1", "TRR-2"] }],
    access: ["TRR-1", "TRR-2"], status: "Active" }),
  "trust-sub": (i) => ({ email: `person${i}@customer${i % 300}.example`, at: day(at(i)), token: `tok${String(i).padStart(29, "0")}` }),
  "trust-activity": (i) => ({ at: day(at(i)), who: `Visitor p***@customer${i % 300}.example`, what: `Viewed ${say(i, 30)} (public page)` }),
  "trust-history": (i) => ({ at: day(at(i)), who: name(1), change: say(i, 80) }),
};
/** The small kinds, at the size a company has (SMALL_KINDS): not scaled with N. */
const SMALL: Record<string, { n: number; gen: Gen }> = {
  agent: { n: 12, gen: (i) => ({ id: `AG-${i}`, name: say(i, 24), trigger: "Evidence overdue", runsAs: "Suggests only", autonomy: "Suggests only", status: "Active", createdBy: name(1), createdById: uid(1), createdAt: at(i) }) },
  audit: { n: 20, gen: (i) => ({ id: `AUD-${i}`, name: `${say(i, 20)} audit ${2020 + (i % 6)}`, fw: "iso27001-2022", auditor: name(i + 3), lead: name(1), stage: i % 3 ? "Complete" : "Fieldwork", scope: say(i, 120), period: "2026", progress: 80, opened: day(at(i)),
    pbc: Array.from({ length: 30 }, (_, k) => ({ id: `PBC-${k}`, item: say(k, 60), owner: name(k), status: "Received" })), tests: [], findings: Array.from({ length: 5 }, (_, k) => ({ id: `F-${k}`, title: say(k, 50), sev: "Medium", status: "Open", rec: say(k, 120), issue: "" })),
    irs: Array.from({ length: 10 }, (_, k) => ({ id: `IR-${k}`, item: say(k, 60), by: name(k), byId: uid(k), at: day(at(i)), status: "Answered", response: say(k, 140) })), access: { status: "ended" }, populationsFrozen: false, createdBy: name(1), createdById: uid(1) }) },
  "trust-resource": { n: 30, gen: (i) => ({ id: `TRR-${i}`, name: `${say(i, 24)} report`, access: i % 2 ? "Public" : "On request, NDA", status: "Active", editedBy: name(1), editedById: uid(1), at: day(at(i)), file: { path: `t/TRR-${i}.pdf`, name: "report.pdf", size: 120_000, type: "application/pdf", sha256: "d".repeat(64) } }) },
  "api-event": { n: 200, gen: (i) => ({ id: `EV-${i}`, ev: "resource.checked", res: `service-${i % 20}`, status: "pass", detail: say(i, 60), at: at(i), source: "API key ci-pipeline" }) },
  "kb-doc": { n: 500, gen: (i) => ({ id: `KB-${i}`, name: `${say(i, 24)}.pdf`, type: "PDF", size: 200_000, path: `kb/KB-${i}.pdf`, by: name(i), at: day(at(i)), sha256: "e".repeat(64) }) },
  "integration-run": { n: 200, gen: (i) => ({ id: `SYNC-${i}`, conn: "INT-1", at: at(i), by: "System", ok: true, pass: 40, fail: 2, needs: 1, counts: { users: 800, groups: 40 } }) },
};
/** Each route's kinds: 1 is N (the main kinds, 1,000 or 5,000 each), a fraction is that share of N (kinds that grow more slowly), and a
 *  number above 1 a fixed count (kinds that do not grow with the company's activity). Small kinds (SMALL) at their own size. */
const ROUTES: Record<string, { kinds: Record<string, number>; small?: string[] }> = {
  access: { kinds: { grant: 1, "access-request": 1, contractor: 0.2, "access-review": 8 } }, // two years of quarterly reviews
  actionable: { kinds: { issue: 1, risk: 1, "access-request": 1, "evidence-request": 1, evidence: 1, policy: 60, "policy-ack": 1, "vendor-request": 0.2, incident: 0.5, "incident-decision": 0.5, "incident-notice": 0.5 } },
  ai: { kinds: { "ai-system": 1, "ai-shadow": 1 } }, api: { kinds: { "webhook-delivery": 1 }, small: ["api-event"] }, assistant: { kinds: { "agent-run": 1 }, small: ["agent"] },
  auditlog: { kinds: {} }, audits: { kinds: { "risk-snapshot": 0.02 }, small: ["audit"] }, billingws: { kinds: {} }, commitments: { kinds: { commitment: 1 } },
  controls: { kinds: { control: 1, test: 1 } }, evidence: { kinds: { evidence: 1 } }, "evidence-requests": { kinds: { "evidence-request": 1 }, small: ["audit"] }, frameworks: { kinds: {} }, incidents: { kinds: { incident: 1, "incident-decision": 1 } },
  integrations: { kinds: { test: 1 }, small: ["integration-run"] }, issues: { kinds: { issue: 1 } }, me: { kinds: { policy: 60, "policy-ack": 1 } },
  overview: { kinds: { risk: 1, control: 1, issue: 1, evidence: 1, vendor: 1, "evidence-request": 1 }, small: ["audit"] }, people: { kinds: { grant: 1, contractor: 0.2 } }, "people-approvals": { kinds: {} },
  policies: { kinds: { policy: 60, "policy-ack": 1 } }, // a company has tens of policies; acknowledgements grow with its people
  questionnaires: { kinds: { questionnaire: 1, answer: 1, "vendor-questionnaire": 0.2 }, small: ["kb-doc"] }, reports: { kinds: {} }, risk: { kinds: { risk: 1, "risk-snapshot": 0.02 }, small: ["audit"] },
  trust: { kinds: { "trust-request": 1, "trust-chat": 1, "trust-account": 0.2, "trust-sub": 1, "trust-activity": 1, "trust-history": 0.1, answer: 0.2, vendor: 0.2, control: 0.2 }, small: ["trust-resource"] },
  vendors: { kinds: { vendor: 1, "vendor-request": 0.2, "vendor-questionnaire": 0.5 } },
};
const countOf = (scale: number, n: number) => (scale > 1 ? scale : Math.max(1, Math.round(scale * n)));

async function setup() {
  let clock = T0; const auth = new MemoryAuth(() => clock); const store = new MemoryStore(() => clock); const dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); const ws = new MemoryWsStore(store); const ACME = dir.addCompany("acme-eu", "Acme Test Co");
  const d: Deps = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
  const pstore = new MemoryPlatStore(store); d.pstore = pstore;
  const call = (path: string, cookie: string, method = "GET", body: Record<string, unknown> = {}): Promise<Res> => handle(d, { method, path: path.split("?")[0].split("/").filter(Boolean), query: queryOf(path), body, ip: "198.51.100.7", cookies: { [COOKIE]: cookie },
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
  const email = "jordan@acme.example"; const id = await auth.createUser(email, PW, "Jordan Avery"); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: "Jordan Avery", status: "Active", requestedAt: clock }); dir.addMember(ACME, id, "admin");
  const st = await handle(d, { method: "POST", path: ["auth", "sign-in"], body: { email, password: PW }, ip: "198.51.100.7", cookies: {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
  clock += 31_000; const code = await totpAt((st.body as { secret?: string }).secret ?? auth.secretOf(email)!, clock);
  const v = await handle(d, { method: "POST", path: ["auth", "sign-in", "verify"], body: { ticket: (st.body as { ticket: string }).ticket, code }, ip: "198.51.100.7", cookies: {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
  if (!v.cookies) throw new Error(JSON.stringify([st.body, v.status, v.body]));
  const cookie = v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
  const put = (kind: string, rid: string, data: Record<string, unknown>, created: number) => ws.rows.set(`${ACME}\u0000${kind}\u0000${rid}`, { tenantId: ACME, kind, id: rid, data, version: 1, created });
  /** A step-up token for one export (a fresh authenticator code: the clock moves to the next 30-second step). */
  const stepUp = async (purpose: string) => {
    clock += 31_000; const r = await call("me/step-up", cookie, "POST", { purpose, method: "totp", password: PW, code: await totpAt(auth.secretOf(email)!, clock) });
    if (r.status !== 200) throw new Error(JSON.stringify(r.body)); return (r.body as { token: string }).token;
  };
  return { d, store, pstore, ACME, cookie, call, put, stepUp };
}

/** Fills a fresh company for `route` and measures its answer (bytes of the JSON body). */
async function measure(route: string, n: number) {
  const s = await setup(); const r = ROUTES[route];
  for (const [kind, scale] of Object.entries(r.kinds)) for (let i = 1; i <= countOf(scale, n); i++) { const data = GEN[kind](i, n); s.put(kind, String(data.id ?? `${kind}-${i}`), data, at(i)); }
  for (const kind of r.small ?? []) for (let i = 1; i <= SMALL[kind].n; i++) { const data = SMALL[kind].gen(i); s.put(kind, String(data.id), data, at(i)); }
  if (route === "auditlog") for (let i = 1; i <= Math.min(n, 2000); i++) await s.store.audit({ at: at(i), actor: name(i), actorId: uid(i), tenantId: s.ACME, action: "risk.updated", target: `RK-${i}: ${say(i, 90)}`, cat: "Risk", space: "ws", ip: "198.51.100.7" });
  if (route === "billingws") for (let i = 1; i <= Math.min(n, 120); i++) { // monthly invoices and their payments: ten years at most
    s.pstore.rows.set(`billing-invoice\u0000INV-${i}`, { kind: "billing-invoice", id: `INV-${i}`, tenantId: s.ACME, data: { id: `INV-${i}`, from: day(at(i)), to: day(at(i) + 30 * DAY), issuedAt: at(i), dueAt: at(i) + 14 * DAY, currency: "USD",
      lines: [{ text: "Growth plan, monthly", qty: 1, unit: 1200, amount: 1200 }], subtotal: 1200, taxType: "VAT", taxRate: 0.2, tax: 240, total: 1440, paid: 1440, credited: 0, refunded: 0 }, version: 1, created: at(i) });
    s.pstore.rows.set(`billing-entry\u0000PAY-${i}`, { kind: "billing-entry", id: `PAY-${i}`, tenantId: s.ACME, data: { id: `PAY-${i}`, invoiceId: `INV-${i}`, type: "payment", amount: 1440, currency: "USD", at: at(i) + 3 * DAY }, version: 1, created: at(i) + 3 * DAY });
  }
  const t = Date.now(); const res = await s.call(`ws/data/${route}`, s.cookie); const ms = Date.now() - t;
  expect(res.status, `${route}: ${JSON.stringify(res.body).slice(0, 200)}`).toBe(200);
  return { bytes: Buffer.byteLength(JSON.stringify(res.body), "utf8"), ms };
}

const SIZES = process.env.PAYLOAD_5000 === "1" ? [1000, 5000] : [1000];
const mb = (b: number) => (b / 1024 / 1024).toFixed(2);
/** Routes that already answer more than 4.5 MB at 1,000 records: found by this harness, reported (docs/architecture/PAYLOAD_SIZES.md) and left
 *  to paging phase 2, which sends lists a page at a time. Each stays failing-safe both ways: a route listed here that falls under the limit
 *  fails until it is removed, and any other route over the limit fails. Never add a route here to make the test pass without reporting it. */
const KNOWN_OVER: Readonly<Record<string, string>> = {
  questionnaires: "every questionnaire is sent with its questions and answers (about 15 KB for 40 questions): over 4.5 MB from about 300 questionnaires",
};
describe("paging phase 0: the size of each GET ws/data/<module> answer", () => {
  const results: Record<string, Record<number, { bytes: number; ms: number }>> = {};
  for (const route of Object.keys(ROUTES)) {
    it(`${route}: at ${SIZES.join(" and ")} records of each main kind, ${KNOWN_OVER[route] ? "known to be over" : "under"} 4.5 MB at 1,000`, async () => {
      for (const n of SIZES) (results[route] ??= {})[n] = await measure(route, n);
      const size = results[route][1000].bytes; const why = `${route} answers ${mb(size)} MB at 1,000 records`;
      if (KNOWN_OVER[route]) expect(size, `${why}: under the limit now, remove it from KNOWN_OVER`).toBeGreaterThanOrEqual(LIMIT);
      else expect(size, why).toBeLessThan(LIMIT);
    }, 120_000);
  }
  it("covers every GET ws/data route the server has", async () => {
    const { readFileSync, readdirSync } = await import("node:fs"); const path = await import("node:path");
    const dir = path.resolve(__dirname, "../../src/server/ws");
    const routes = new Set(readdirSync(dir).flatMap((f) => [...readFileSync(path.join(dir, f), "utf8").matchAll(/"GET ws\/data\/([a-z-]+)"/g)].map((m) => m[1])));
    expect([...routes].sort()).toEqual(Object.keys(ROUTES).sort());
    if (process.env.PAYLOAD_REPORT) {
      const rows = Object.entries(results).map(([route, r]) => `| \`GET ws/data/${route}\` | ${Object.entries(ROUTES[route].kinds).map(([k, sc]) => (sc === 1 ? k : sc > 1 ? `${k} (${sc})` : `${k} (×${sc})`)).join(", ") || "—"} | ${SIZES.map((n) => `${mb(r[n].bytes)} MB${r[n].bytes >= LIMIT ? " **over 4.5 MB**" : r[n].bytes >= LIMIT * 0.75 ? " (near)" : ""}`).join(" | ")} |`);
      writeFileSync(process.env.PAYLOAD_REPORT, [`| Route | Kinds (N each; ×f: that share of N; (n): a fixed count) | ${SIZES.map((n) => `${n.toLocaleString("en-GB")} each`).join(" | ")} |`, `|---|---|${SIZES.map(() => "---:").join("|")}|`, ...rows].join("\n") + "\n");
    }
  });
});

/* Paging phase 2: one page of GET ws/query/<dataset> (server/ws/query.ts) for a company admin, with 5,000 realistic records of the dataset's
   kind: the default page (50 rows) is at most 256 KB, and the largest (100 rows) at most 512 KB, whatever the company's size (a page never
   grows with the list). docs/architecture/PAYLOAD_SIZES.md records the sizes. */
const PAGE_BUDGET = 256 * 1024;
describe("paging phase 2: the size of one page of GET ws/query/<dataset>", () => {
  for (const [dataset, ds] of Object.entries(QUERY_DATASETS)) {
    it(`${dataset}: the default page at most 256 KB at 5,000 records, the largest at most 512 KB`, async () => {
      const s = await setup(); for (let i = 1; i <= 5000; i++) { const data = GEN[ds.kind](i, 5000); s.put(ds.kind, String(data.id), data, at(i)); }
      const sizes: number[] = [];
      for (const limit of [PAGE_DEFAULT, PAGE_MAX]) {
        const res = await s.call(`ws/query/${dataset}?limit=${limit}`, s.cookie); expect(res.status, JSON.stringify(res.body).slice(0, 200)).toBe(200);
        const a = res.body as QueryAnswer; expect(a.rows).toHaveLength(limit); expect(a.total).toBe(5000); expect(a.next).not.toBeNull();
        sizes.push(Buffer.byteLength(JSON.stringify(a), "utf8"));
      }
      expect(sizes[0], `${dataset}: the default page`).toBeLessThanOrEqual(PAGE_BUDGET); expect(sizes[1], `${dataset}: the largest page`).toBeLessThanOrEqual(2 * PAGE_BUDGET);
      if (process.env.PAYLOAD_REPORT) console.info(`| \`GET ws/query/${dataset}\` | ${ds.kind} | ${(sizes[0] / 1024).toFixed(1)} KB | ${(sizes[1] / 1024).toFixed(1)} KB |`);
    }, 60_000);
  }
});

/* Paging phase 2b (owner decision 1 of phase 2): an export file holds at most 25,000 rows and 4 MB (under the 4.5 MB above); more is refused,
   never cut. The same harness measures the file each wired list's export makes of 5,000 records, as CSV and as JSON, so the guide can say
   how many rows of these shapes fit before the byte limit applies. A file over the limit is refused (and its size read from the refusal's
   audit entry). */
describe("paging phase 2b: the size of an export file", () => {
  for (const [dataset, ds] of Object.entries(QUERY_DATASETS)) {
    it(`${dataset}: 5,000 records export whole as CSV under the 4 MB file limit; JSON whole or refused, never cut`, async () => {
      const s = await setup(); for (let i = 1; i <= 5000; i++) { const data = GEN[ds.kind](i, 5000); s.put(ds.kind, String(data.id), data, at(i)); }
      const sizes: number[] = [];
      for (const format of ["csv", "json"] as const) {
        const res = await s.call(`ws/exports/${dataset}`, s.cookie, "POST", { format, ...(needsStepUp(undefined, dataset) ? { stepUp: await s.stepUp(`export:${dataset}`) } : {}) });
        if (res.status === 200) {
          const file = new TextDecoder().decode(res.bytes!);
          expect(format === "csv" ? file.split("\r\n").length - 1 : (JSON.parse(file) as unknown[]).length, `${dataset} ${format}: every row`).toBe(5000);
          expect(res.bytes!.length).toBeLessThanOrEqual(EXPORT_MAX_BYTES); sizes.push(res.bytes!.length);
        } else {
          expect(format, `${dataset}: a CSV of 5,000 records fits one file`).toBe("json");
          expect(res.status).toBe(400); expect((res.body as { code: string }).code).toBe(EXPORT_TOO_LARGE);
          const e = s.store.auditLog.filter((x) => x.action === "data.export.refused").at(-1)!;
          const bytes = Number(/, (\d+) bytes, more than /.exec(e.target)?.[1]); expect(bytes).toBeGreaterThan(EXPORT_MAX_BYTES); sizes.push(bytes);
        }
      }
      const fit = (b: number) => Math.floor(EXPORT_MAX_BYTES / (b / 5000));
      if (process.env.PAYLOAD_REPORT) console.info(`| \`${dataset}\` | ${ds.kind} | ${mb(sizes[0])} MB | ${mb(sizes[1])} MB${sizes[1] > EXPORT_MAX_BYTES ? " (refused)" : ""} | ${fit(sizes[0]).toLocaleString("en-US")} | ${fit(sizes[1]).toLocaleString("en-US")} |`);
    }, 120_000);
  }
});
