/* Server-only. The emails about incidents (lib/incidentTexts.ts; docs/security/SOD_MATRIX.md sections 10 and 41). They go out after the change or the reminder
   was stored, and the notice in the app is there whatever happens to them:
   - for a limited time (runTime.ts sendWithin), so a slow provider never keeps a page from opening or a scheduled run from ending;
   - one for each person: several things for one person are one email that lists them;
   - one that did not go (the provider refused it or did not answer, the address had its limit, there was no time) is kept and sent again with a later
     sweep, an hour later at the earliest and refused at most MAIL_TRIES times. What is kept is which incident and notice it was about, never a
     title; what it says is worked out again then, and it is dropped when it is not true any more or the person does not see the incident.
   One that was under way when the time was up counts as refused: it may arrive twice, which is better than never for a deadline set by law. */
import type { IncidentMail, OneMail } from "@/lib/incidentTexts";
import { logFailure } from "../errors";
import { MAIL_TRIES, STAMP } from "../jobStamp";
import { mailConfigured, sendMail } from "../mail";
import { sendWithin } from "../runTime";
import type { Deps } from "../types";
import { WsConflict, type Actor, type WsTx } from "./store";

/** An email to a person (by id). `path`: the page it opens. */
export interface Outgoing { to: string; mail: OneMail; path: string }
/** What an email was about, and when it was first due to go. */
export interface MailRef { what: OneMail["what"]; id: string; notice?: string; stage?: string; at: number }
interface Waiting { /** the last time it was tried */ at: number; tries: number; about: MailRef[] }
interface Kept { at: number; held: Record<string, Waiting> }
/** The one record of a company's emails about incidents that did not go (a `job-stamp`). */
const KEPT = "incident-mail", AGAIN_MS = 3600_000, ABOUT_MAX = 100;
/** How long the emails of a page or a change may take, in milliseconds. */
export const PAGE_MAIL_MS = 3_000;
const SEVERAL_PATH = "/ws/work";

const refOf = (m: OneMail, at: number): MailRef => ({ what: m.what, id: m.id, ...(m.what === "deadline" ? { notice: m.notice, stage: m.stage } : {}), at });
const same = (a: Pick<MailRef, "what" | "id" | "notice">, b: typeof a) => a.what === b.what && a.id === b.id && a.notice === b.notice;
/** Two deadlines of one report nobody triaged: one line says both (lib/incidentRules.ts dueReminders), the earlier one's. */
const sameReport = (a: OneMail, b: OneMail) => a.what === "deadline" && b.what === "deadline" && a.id === b.id && !!a.untriaged && !!b.untriaged;
const sooner = (a: OneMail, b: OneMail) => a.what === "deadline" && b.what === "deadline" && a.dueAt < b.dueAt;
/** The newest of `a`, then `b`, each thing once. */
const joined = (a: readonly MailRef[], b: readonly MailRef[]): MailRef[] => [...a, ...b.filter((x) => !a.some((y) => same(x, y)))].slice(0, ABOUT_MAX);

/** The emails to send again now, by person. They count as tried, so nobody else takes them meanwhile. */
export async function takeKept(t: WsTx): Promise<Map<string, Waiting>> {
  const out = new Map<string, Waiting>(); const rec = (await t.getMany<Kept>(STAMP, [KEPT]))[0]; if (!rec || !Object.values(rec.data.held).some((k) => t.now - k.at >= AGAIN_MS)) return out;
  const held: Kept["held"] = {};
  for (const [id, k] of Object.entries(rec.data.held)) { if (t.now - k.at < AGAIN_MS) { held[id] = k; continue; } out.set(id, k); held[id] = { ...k, at: t.now, tries: k.tries + 1 }; }
  await t.update(STAMP, KEPT, { at: t.now, held } satisfies Kept, rec.version); return out;
}
type End = { /** null: it is done, nothing is kept */ about: MailRef[] | null; tries: number };
async function keep(d: Deps, sys: Actor, ends: ReadonlyMap<string, End>, again = true): Promise<void> {
  try {
    await d.ws.tx(sys, d.now(), async (t) => {
      const rec = await t.get<Kept>(STAMP, KEPT); const held = { ...(rec?.data.held ?? {}) };
      for (const [id, e] of ends) { const was = held[id]?.about ?? []; if (!e.about || e.tries >= MAIL_TRIES) delete held[id]; else held[id] = { at: t.now, tries: e.tries, about: joined(e.about, was) }; }
      if (rec) await t.update(STAMP, KEPT, { at: t.now, held } satisfies Kept, rec.version); else if (Object.keys(held).length) await t.insert(STAMP, KEPT, { at: t.now, held } satisfies Kept);
    });
  } catch (e) { if (again && e instanceof WsConflict) return keep(d, sys, ends, false); logFailure("incident emails (kept)", e); }
}

/** Sends them, for at most `ms`; answers how many were refused or not finished. `kept`: who was taken from the emails that are kept (takeKept), with what of
 *  it is still true among `mails`. Call it outside a unit of work (connGuard.ts); it never throws. */
export async function sendMails(d: Deps, a: Pick<Actor, "tenantId" | "name" | "ip">, emails: ReadonlyMap<string, string>, mails: readonly Outgoing[], ms = PAGE_MAIL_MS, kept: ReadonlyMap<string, Waiting> = new Map()): Promise<number> {
  const all = new Map<string, Outgoing[]>();
  for (const m of mails) { const xs = all.get(m.to) ?? []; const i = xs.findIndex((x) => same(refOf(x.mail, 0), refOf(m.mail, 0)) || sameReport(x.mail, m.mail)); all.set(m.to, i < 0 ? [...xs, m] : sooner(m.mail, xs[i].mail) ? xs.map((x, k) => (k === i ? m : x)) : xs); }
  const ends = new Map<string, End>([...kept.keys()].map((id) => [id, { about: null, tries: 0 }])); const now = d.now(); if (!mailConfigured(d)) all.clear(); // without a provider there are no emails: none is kept
  const todo = [...all].filter(([id]) => emails.has(id)); const how = new Map<string, "gone" | "refused" | "later">();
  const left = (id: string, xs: readonly Outgoing[]) => joined(xs.map((m) => kept.get(id)?.about.find((k) => same(k, refOf(m.mail, 0))) ?? refOf(m.mail, now)), []);
  const failed = await sendWithin(todo.map(([id, xs]) => async () => {
    const one = xs.length === 1; const mail: IncidentMail = one ? xs[0].mail : { what: "several", mails: xs.map((m) => m.mail) }; how.set(id, "refused"); // until it is known: it may have gone
    const r = await sendMail(d, emails.get(id)!, { t: "incident", mail, link: `${d.site.origin}${one ? xs[0].path : SEVERAL_PATH}` }, { tenantId: a.tenantId, actor: a.name, ip: a.ip });
    how.set(id, r.reason === "failed" ? "refused" : r.reason === "rate limited" ? "later" : "gone"); if (r.reason === "failed") throw new Error("the email provider refused an email about an incident or did not answer");
  }), ms, (e) => logFailure("incident emails", e), (i) => { how.set(todo[i][0], "later"); });
  const ended = new Map(how); for (const [id, xs] of todo) { const h = ended.get(id) ?? "refused"; if (h !== "gone") ends.set(id, { about: left(id, xs), tries: (kept.get(id)?.tries ?? 0) + (h === "refused" ? 1 : 0) }); }
  if (ends.size) await keep(d, { id: "", name: "System", role: "system", tenantId: a.tenantId, ip: "system" }, ends);
  return failed;
}
