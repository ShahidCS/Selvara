import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import seed from "@/data/seed.json";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { ROLES, modAllowed } from "@/lib/rbac";
import { RISK_APPETITE, auditsByDate, metrics, nextAudit, overdueIssues, overdueVendors, riskOpen, risksAboveAppetite, sCur, vendorsDue } from "@/lib/metrics";
import { riskNormAll } from "@/lib/risk";
import { postureBrief } from "@/lib/insights";
import { actionableFor, approvalsWaiting, assignedIssues, decisionsFor, myWorkCount } from "@/lib/approvalsWaiting";
import { countFor } from "@/lib/counts";
import { notificationsFor } from "@/lib/notifications";
import { approvals, requestApproval } from "@/lib/approvals";
import { registerApprovalHandler } from "@/lib/approvalKit";
import { recordAck, taskSummary, tasksFor, toAcknowledge } from "@/lib/me";
import { pickFocus } from "@/features/overview/FocusCard";
import { calendarTracks } from "@/features/overview/ComplianceCalendar";
import { boardPackHTML, demoBoardItems } from "@/features/overview/lib/boardPack";

/* UI review v0.4, item B1 "One source for every count" (findings A2-3, B2-1, B2-11, B2-15, B2-16, C2-36, A2-10). Each count is computed in one
   place (lib/metrics.ts, lib/approvalsWaiting.ts, lib/me.ts) and these tests check that every place that shows it gets the same value. */
const as = (role: string) => appStore.set({ role });
const SRC = join(__dirname, "../../src");
const src = (p: string) => readFileSync(join(SRC, p), "utf8");
const wsRoles = ROLES.filter((r) => r.spaces.includes("ws")).map((r) => r.id);
afterEach(() => { approvals.set({ list: [] }); as("super"); vi.useRealTimers(); });

describe("risks above appetite: normalised when the data loads, one count everywhere (C2-36)", () => {
  it("risks are normalised by the data layer before any module renders", () => {
    expect((seed.risks as { cl?: number }[]).every((r) => r.cl == null)).toBe(true); // the seed has no current scores
    expect(DATA.risks.every((r) => r._n === true && typeof r.cl === "number" && typeof r.ci === "number")).toBe(true);
  });
  it("opening the Risk module does not change the count", () => {
    const before = metrics().aboveAppetite;
    riskNormAll(); // what the Risk module used to do when it rendered
    expect(metrics().aboveAppetite).toBe(before);
  });
  it("the Overview, the posture brief, the board pack and the Risk dashboard read the same list", () => {
    as("admin");
    const n = risksAboveAppetite().length;
    expect(n).toBe(DATA.risks.filter((r) => riskOpen(r) && sCur(r) >= RISK_APPETITE).length);
    expect(metrics().aboveAppetite).toBe(n);
    const cause = postureBrief(() => true).facts.find((f) => /above appetite/.test(f));
    expect(cause).toContain(`, ${n} above appetite`);
    expect(boardPackHTML("file", demoBoardItems(() => true))).toContain(`Open risks, ${n} above appetite (watch level)`);
    expect(src("features/risk/RiskDash.tsx")).toContain("risksAboveAppetite().length");
    expect(src("features/risk/RiskDash.tsx")).not.toMatch(/sCur\(r\) >= 11/);
  });
});

describe("next audit and overdue: derived, never written in (B2-1)", () => {
  it("the Overview caption and the focus card name the same next audit", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-20T00:00:00Z"));
    const next = nextAudit();
    expect(next).not.toBeNull();
    expect(metrics().nextAuditDays).toBe(next!.days);
    const f = pickFocus(() => true);
    expect(f?.kind).toBe("audit");
    if (f?.kind === "audit") { expect(f.a.id).toBe(next!.a.id); expect(f.days).toBe(next!.days); }
    expect(auditsByDate().length).toBe(metrics().upcomingAudits);
    expect(src("features/overview/OverviewModule.tsx")).not.toMatch(/136 days|"2 overdue"/);
  });
  it("overdue vendor reviews agree on the KPI, Needs attention, the calendar and the bell", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-20T00:00:00Z")); // the calendar also dates the seed's future reviews
    as("admin");
    const n = overdueVendors().length;
    expect(n).toBeGreaterThan(0);
    expect(metrics().vendorOverdue).toBe(n);
    expect(metrics().vendorDue).toBe(vendorsDue().length);
    const bell = notificationsFor("admin", "ws").filter((x) => x.id.startsWith("ven:") && /^Overdue/.test(x.status));
    expect(bell.length).toBe(n);
    expect(calendarTracks(() => true).find((t) => t.name === "Vendor reassessments")?.sub).toBe(`${n} overdue`);
  });
  it("overdue issues in the bell are the Overview's list", () => {
    as("admin");
    expect(notificationsFor("admin", "ws").filter((x) => x.id.startsWith("iss:")).map((x) => x.id)).toEqual(overdueIssues().map((i) => `iss:${i.id}`));
  });
});

describe("waiting for you: one figure for the pill, the bell, the sidebar, the tab bar and My Work (A2-3, B2-15, B2-16)", () => {
  it("every place counts the same lists, for every workspace role", () => {
    for (const role of wsRoles) {
      as(role);
      const decisions = decisionsFor(role);
      const work = modAllowed(role, "ws", "work");
      // WS9 (D12): the pill is the decisions among the open tasks; the badge is open tasks plus policies to acknowledge, from one object
      const a = actionableFor(role);
      expect(approvalsWaiting(role), role).toBe(a.counts.decisions);
      expect(a.counts.decisions, role).toBe(a.tasks.filter((t) => t.decision).length);
      if (work) for (const d of decisions) expect(a.tasks.some((t) => t.id === `approval:${d.id}` && t.decision), `${role} ${d.id}`).toBe(true);
      else expect(a.tasks, role).toEqual([]);
      expect(notificationsFor(role, "ws").filter((n) => n.kind === "approval").map((n) => n.id), role).toEqual(decisions.map((d) => `ap:${d.id}`));
      expect(countFor("work", role), role).toBe(myWorkCount(role));
      expect(myWorkCount(role), role).toBe(work ? a.counts.open + a.counts.policies : 0);
      expect(a.counts.open, role).toBe(a.tasks.length); expect(a.counts.policies, role).toBe(a.acks.length);
      for (const d of decisions) expect(modAllowed(role, "ws", d.mod), `${role} ${d.id}`).toBe(true); // every item opens
    }
  });
  it("has no demo fallback: the badge is open tasks plus policies to acknowledge", () => {
    as("admin");
    const a = actionableFor("admin");
    // first-stage access requests, vendor requests, risk reviews and incidents are listed from their records, as the server does (not through decisionsFor)
    const fromRecords = (x: typeof a) => x.tasks.filter((t) => /^((access|risk-review|risk-update|risk-accept|vendor-review|vendor-request|ai-\w+|incident|incident-triage|questionnaire|audit-item|evidence-again|policy-submit):|answers)/.test(t.id)).length;
    expect(fromRecords(a)).toBeGreaterThan(0); // the seed's pending access requests reach a Company Admin
    expect(countFor("work", "admin")).toBe(assignedIssues("admin").length + decisionsFor("admin").length + a.acks.length + a.tasks.filter((t) => t.kind === "policy-review").length + fromRecords(a));
    expect(countFor("work", "admin")).toBe(a.counts.badge);
    expect(src("lib/counts.ts")).not.toMatch(/\|\|\s*5/);
  });
  it("each role sees its own lists in the demo", () => {
    as("employee");
    expect(assignedIssues("employee").map((i) => i.id)).toEqual(["R-041"]); // owned by P. Nair
    expect(decisionsFor("employee")).toEqual([]); // she cannot decide any review, and P-006 is her own
    as("owner");
    expect(assignedIssues("owner").map((i) => i.id)).toEqual(["R-014"]); // owned by O. Hart
    as("admin");
    expect(assignedIssues("admin")).toEqual([]);
    expect(decisionsFor("admin").map((d) => d.id)).toContain("rv-acc-q4");
    as("admin2");
    expect(decisionsFor("admin2").map((d) => d.id)).not.toContain("rv-acc-q4"); // Casey Morgan raised it: never her own
  });
  it("a four-eyes request reaches the second person's count and bell, never the requester's", () => {
    registerApprovalHandler("q.count-test", { apply: () => {} });
    as("admin"); const before = approvalsWaiting("admin");
    const a = requestApproval({ kind: "q.count-test", title: "Send the count test questionnaire", approverRoles: ["admin"] });
    expect(approvalsWaiting("admin")).toBe(before);
    as("admin2"); const ids = decisionsFor("admin2").map((d) => d.id);
    expect(ids).toContain(a.id);
    expect(approvalsWaiting("admin2")).toBe(ids.length + actionableFor("admin2").tasks.filter((t) => t.decision && /^((access|risk-review|vendor-request|ai-\w+):|answers)/.test(t.id)).length);
    expect(notificationsFor("admin2", "ws").find((n) => n.id === `ap:${a.id}`)?.approvalId).toBe(a.id);
  });
});

describe("My tasks and the greeting count the same list (B2-15)", () => {
  it("the policies to acknowledge are tasks, so the greeting's figures are the card's", () => {
    as("employee");
    const tasks = tasksFor("employee", "Priya Nair");
    const acks = tasks.filter((t) => t.kind === "Acknowledge");
    expect(acks.length).toBe(toAcknowledge("Priya Nair"));
    expect(taskSummary(tasks.length, acks.length)).toBe(`You have ${tasks.length} open tasks, including ${acks.length} policies to acknowledge`);
    as("admin");
    const adminTasks = tasksFor("admin", "Jordan Avery");
    expect(adminTasks.length).toBe(toAcknowledge("Jordan Avery")); // no seeded tasks: only acknowledgements, so "No open tasks" is never shown beside them
    expect(taskSummary(adminTasks.length, adminTasks.length)).toBe(`You have ${adminTasks.length} policies to acknowledge`);
  });
  it("A6: every task opens a real page; a review task drops off when its policy is no longer in review", () => {
    as("employee");
    const tasks = tasksFor("employee", "Priya Nair");
    expect(tasks.every((t) => t.kind === "Review" || t.kind === "Acknowledge")).toBe(true); // no Training or Reply task: neither has a page
    expect(tasks.every((t) => !!t.policyId)).toBe(true);
    const reviews = tasks.filter((t) => t.kind === "Review").map((t) => t.policyId);
    expect(reviews).toEqual(["P-011", "P-006"]);
    const p = DATA.policies.find((x) => x.id === "P-011")!; const was = p.status;
    try {
      p.status = "Approved";
      expect(tasksFor("employee", "Priya Nair").filter((t) => t.kind === "Review").map((t) => t.policyId)).toEqual(["P-006"]);
    } finally { p.status = was; }
  });
  it("an acknowledged policy leaves the list and the count together", () => {
    as("employee");
    const before = tasksFor("employee", "Priya Nair").length;
    const pending = tasksFor("employee", "Priya Nair").find((t) => t.id.startsWith("ack-"))!;
    recordAck("Priya Nair", pending.ack!);
    expect(tasksFor("employee", "Priya Nair").length).toBe(before - 1);
    expect(tasksFor("employee", "Priya Nair").filter((t) => t.kind === "Acknowledge" && t.id.startsWith("ack-")).length + 1).toBe(toAcknowledge("Priya Nair")); // the seeded P-014 task is still open
  });
  it("says it plainly", () => {
    expect(taskSummary(0, 0)).toBe("You have no open tasks");
    expect(taskSummary(1, 0)).toBe("You have 1 open task");
    expect(taskSummary(1, 1)).toBe("You have 1 policy to acknowledge");
    expect(taskSummary(4, 1)).toBe("You have 4 open tasks, including 1 policy to acknowledge");
  });
});

describe("notifications use the record's own severity and state (A2-10)", () => {
  it("an overdue issue says its due state and its real severity, never a made-up 'Critical'", () => {
    as("admin");
    const items = notificationsFor("admin", "ws").filter((n) => n.id.startsWith("iss:"));
    expect(items.length).toBeGreaterThan(0);
    for (const n of items) {
      const rec = DATA.issues.find((i) => `iss:${i.id}` === n.id)!;
      expect(n.status).toBe(rec.due);
      expect(n.detail).toContain(`${rec.sev} severity`);
      if (rec.sev !== "Critical") expect(`${n.status} ${n.detail}`).not.toContain("Critical");
    }
    expect(src("components/shell/NotificationsPanel.tsx")).not.toMatch(/bad:\s*"Critical"/);
  });
});
