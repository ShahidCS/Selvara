/* Module registry: route key -> component. One file per module under features/<name>/. */
import dynamic from "next/dynamic";
import { createElement, useEffect, type ComponentType } from "react";
import { PageLoadError, PageSkeleton } from "@/components/ui";
import { isStaleChunkError, reloadOnceForUpdate } from "@/lib/staleChunk";

type ModuleProps = { param?: string | null };

/* Each module is its own chunk, fetched when its route is first opened, so a page no longer downloads all 29 modules.
   Importing the feature's index (its public API) keeps the lint boundary intact. */
/* A1: while a module's chunk loads, the page skeleton (after 200ms, so a cached chunk does not flash it); after 10 seconds a "taking longer"
   message with Retry; a failed load (offline, a deploy replaced the chunk) says so with Retry instead of leaving an empty panel. */
/* Hotfix (v0.4.12 deploy): a tab opened before a release asks for module files the new deployment no longer has (lib/staleChunk.ts). Asking
   again for the same file never works, so such a failure reloads the page once by itself (the new version's files), and its button reloads;
   offline, nothing reloads and Retry asks again once the connection is back. */
type LoadState = { error?: Error | null; retry?: () => void; pastDelay?: boolean; timedOut?: boolean };
function ModuleLoading({ error, retry, pastDelay, timedOut }: LoadState) {
  const stale = !!error && isStaleChunkError(error) && (typeof navigator === "undefined" || navigator.onLine !== false);
  useEffect(() => { if (stale) reloadOnceForUpdate(); }, [stale]);
  // phase 4f (review section 8.1): a load that failed offline tries again by itself as soon as the connection comes back
  useEffect(() => {
    if (!error || stale || !retry || typeof window === "undefined") return;
    const back = () => retry();
    window.addEventListener("online", back);
    return () => window.removeEventListener("online", back);
  }, [error, stale, retry]);
  const again = () => (retry && !stale ? retry() : window.location.reload());
  if (error) return createElement(PageLoadError, { onRetry: again, updated: stale });
  if (timedOut) return createElement(PageLoadError, { onRetry: again, slow: true });
  // C2: a record page (/ws/<module>/<id>) loads with the record's shape, a register with the register's
  const record = typeof window !== "undefined" && window.location.pathname.split("/").filter(Boolean).length > 2;
  return pastDelay ? createElement(PageSkeleton, { kind: record ? "record" : "register" }) : null;
}
const lazy = (load: () => Promise<ComponentType<ModuleProps>>): ComponentType<ModuleProps> =>
  dynamic<ModuleProps>(load, { loading: ModuleLoading, delay: 200, timeout: 10_000 } as Parameters<typeof dynamic>[1]);

export const MODULES: Record<string, ComponentType<ModuleProps>> = {
  overview: lazy(() => import("@/features/overview").then((m) => m.OverviewModule)),
  work: lazy(() => import("@/features/work").then((m) => m.WorkModule)),
  reports: lazy(() => import("@/features/reports").then((m) => m.ReportsModule)),
  frameworks: lazy(() => import("@/features/frameworks").then((m) => m.FrameworksModule)),
  controls: lazy(() => import("@/features/controls").then((m) => m.ControlsModule)),
  evidence: lazy(() => import("@/features/evidence").then((m) => m.EvidenceModule)),
  policies: lazy(() => import("@/features/policies").then((m) => m.PoliciesModule)),
  audits: lazy(() => import("@/features/audits").then((m) => m.AuditsModule)),
  issues: lazy(() => import("@/features/issues").then((m) => m.IssuesModule)),
  incidents: lazy(() => import("@/features/incidents").then((m) => m.IncidentsModule)),
  people: lazy(() => import("@/features/people").then((m) => m.PeopleModule)),
  access: lazy(() => import("@/features/access").then((m) => m.AccessModule)),
  risk: lazy(() => import("@/features/risk").then((m) => m.RiskModule)),
  ai: lazy(() => import("@/features/ai").then((m) => m.AiModule)),
  vendors: lazy(() => import("@/features/vendors").then((m) => m.VendorsModule)),
  trust: lazy(() => import("@/features/trust").then((m) => m.TrustModule)),
  questionnaires: lazy(() => import("@/features/questionnaires").then((m) => m.QuestionnairesModule)),
  commitments: lazy(() => import("@/features/commitments").then((m) => m.CommitmentsModule)),
  integrations: lazy(() => import("@/features/integrations").then((m) => m.IntegrationsModule)),
  api: lazy(() => import("@/features/api").then((m) => m.ApiModule)),
  assistant: lazy(() => import("@/features/assistant").then((m) => m.AssistantModule)),
  team: lazy(() => import("@/features/team").then((m) => m.TeamModule)),
  billingws: lazy(() => import("@/features/billingws").then((m) => m.BillingWsModule)),
  auditlog: lazy(() => import("@/features/auditlog").then((m) => m.AuditLogModule)),
  customers: lazy(() => import("@/features/customers").then((m) => m.CustomersModule)),
  billing: lazy(() => import("@/features/billing").then((m) => m.BillingModule)),
  rates: lazy(() => import("@/features/rates").then((m) => m.RatesModule)),
  mfa: lazy(() => import("@/features/mfa").then((m) => m.MfaModule)),
  adminlog: lazy(() => import("@/features/adminlog").then((m) => m.AdminLogModule)),
  auth: lazy(() => import("@/features/auth").then((m) => m.AuthModule)),
  /* the old "My Workspace" address: opens My Work on its Policies tab */
  me: lazy(() => import("@/features/work").then((m) => m.MeRedirect)),
  elevation: lazy(() => import("@/features/elevation").then((m) => m.ElevationModule)),
  security: lazy(() => import("@/features/platformsecurity").then((m) => m.PlatformSecurityModule)),
  appsec: lazy(() => import("@/features/appsec").then((m) => m.AppSecModule)),
};
