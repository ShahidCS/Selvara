import { useState } from "react";
import Link from "next/link";
import { BrandMark, HBarList, Icon, Segmented, StatusChip } from "@/components/ui";
import { DEMO_ENABLED } from "@/lib/session";
import { EXAMPLES, ILLUSTRATIVE, LEGAL_LINKS, NEXT_STEPS, POSTURE, TOUR, WHATS_NEW, type AuthLayoutId, type TourId } from "./authContent";
import { InviteArt, JoinArt } from "./AuthArt";

/** What the page is doing, which decides what stands beside the form: the product (sign in, reset), the invitation, or a request to join. */
export type AuthContext = "signin" | "invite" | "join";

function Examples({ of }: { of: keyof typeof EXAMPLES }) {
  const x = EXAMPLES[of];
  return (
    <section className="card auth-example" aria-label={`${x.title} (${ILLUSTRATIVE.toLowerCase()})`}>
      <div className="auth-example-h"><h3 className="t-title-sm">{x.title}</h3><span className="t-caption">{ILLUSTRATIVE}</span></div>
      <ul>{x.rows.map(([text, status]) => <li key={text}><span>{text}</span><StatusChip s={status} /></li>)}</ul>
    </section>
  );
}
function Posture() {
  return (
    <section className="card auth-example" aria-label={`Compliance posture (${ILLUSTRATIVE.toLowerCase()})`}>
      <div className="auth-example-h"><h3 className="t-title-sm">Compliance posture</h3><span className="t-caption">{ILLUSTRATIVE}</span></div>
      <p className="auth-figure"><span className="t-figure-xl">{POSTURE.figure}</span><span className="t-body-sm">{POSTURE.caption}</span></p>
      <HBarList title="Controls operating, by framework" rows={POSTURE.frameworks} max={100} unit="%" />
    </section>
  );
}
function WhatsNew() {
  if (!WHATS_NEW) return null;
  return (
    <section className="auth-new" aria-label="What's new">
      <span className="t-overline">What&apos;s new</span><span className="t-body-md-em">{WHATS_NEW.title}</span><span className="t-body-sm">{WHATS_NEW.summary}</span>
      <Link href={WHATS_NEW.href}>Release notes</Link>
    </section>
  );
}
/** C2: a product preview beside the form. */
function Preview() {
  return (<><p className="t-overline auth-over">Inside Selvara</p><Posture /><Examples of="attention" /></>);
}
/** C4: a short product tour beside the form. */
function Tour() {
  const [tab, setTab] = useState<TourId>("controls"); const cur = TOUR.find((t) => t.id === tab)!;
  return (
    <>
      <p className="t-overline auth-over">Product tour</p>
      <h2 className="t-headline-md auth-aside-h">One record for controls, evidence, risk and vendors.</h2>
      <Segmented<TourId> label="Product area" value={tab} onChange={setTab} options={TOUR.map((t) => ({ value: t.id, label: t.label }))} />
      <div aria-live="polite" className="auth-tour"><p className="t-body-lg">{cur.line}</p>{tab === "controls" ? <Posture /> : <Examples of={tab} />}</div>
    </>
  );
}
/** "What happens next" under the invitation and request-to-join forms. */
export function NextSteps({ of }: { of: "invite" | "join" }) {
  return (
    <section className="auth-next" aria-label="What happens next">
      <h2 className="t-overline">What happens next</h2>
      <ol>{NEXT_STEPS[of].map(([t, d], i) => <li key={t}><span className="auth-num" aria-hidden="true">{i + 1}</span><span><span className="t-body-md-em">{t}</span><span className="t-body-sm">{d}</span></span></li>)}</ol>
    </section>
  );
}

/** The sign-in page's frame (no app shell): the brand, the form, and beside it the product preview or tour (`layout`, picked per visit) or,
 *  for an invitation or a request to join, an illustration. `layout` is null until the browser has picked, so the server's page and the
 *  browser's first paint are the same. Below 960px the aside moves under the form. */
export function AuthLayout({ layout, context, children }: { layout: AuthLayoutId | null; context: AuthContext; children: React.ReactNode }) {
  return (
    <div className="auth-page" data-layout={layout ?? undefined} data-context={context}>
      <header className="auth-top"><span className="auth-brand"><BrandMark size={28} className="" /><span className="t-title-lg">Selvara</span></span></header>
      <main id="content" className="auth-main">
        <div className="auth-form">{children}</div>
        {context === "invite" ? <aside className="auth-aside art" aria-hidden="true"><InviteArt /></aside>
          : context === "join" ? <aside className="auth-aside art" aria-hidden="true"><JoinArt /></aside>
          : layout === "preview" ? <aside className="auth-aside" aria-label="Product preview"><Preview /><WhatsNew /></aside>
          : layout === "tour" ? <aside className="auth-aside" aria-label="Product tour"><Tour /></aside>
          : <aside className="auth-aside" aria-hidden="true" />}
      </main>
      <footer className="auth-foot">
        {DEMO_ENABLED ? <p className="t-body-sm"><Icon name="info" />Demonstration build. Accounts and data are synthetic and nothing is sent to a server.</p> : layout === "tour" ? <WhatsNew /> : <span />}
        {LEGAL_LINKS.length ? <nav aria-label="Legal">{LEGAL_LINKS.map((l) => <a key={l.href} href={l.href}>{l.label}</a>)}</nav> : null}
      </footer>
    </div>
  );
}
