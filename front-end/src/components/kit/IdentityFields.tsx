import { SelectList } from "@/components/ui";
import { RELATIONSHIPS, STATED_MAX } from "@/lib/trustSections";

/** Who is asking for documents under NDA (BP-038): full name, company and relationship, all required. Used by the public Trust Center and by
 *  the demonstration's request form. `lib/trustSections.ts` statedIdentity checks them, and the server checks them again. */
export interface IdentityDraft { name: string; company: string; relationship: string }
export const EMPTY_IDENTITY: IdentityDraft = { name: "", company: "", relationship: "" };
const Req = () => <span style={{ color: "var(--bad-ink)" }}>*</span>;
export function IdentityFields({ id, value, onChange, err, errId }: { id: string; value: IdentityDraft; onChange: (v: IdentityDraft) => void; /** the message shown by the form, when it is about one of these */ err?: string; errId?: string }) {
  const set = (k: keyof IdentityDraft) => (e: { target: { value: string } }) => onChange({ ...value, [k]: e.target.value });
  const bad = (re: RegExp) => (err && re.test(err) ? { "aria-invalid": true, "aria-describedby": errId } : {});
  return (
    <>
      <div className="field"><label htmlFor={`${id}-name`}>Full name <Req /></label><input className="input" id={`${id}-name`} autoComplete="name" maxLength={STATED_MAX} value={value.name} onChange={set("name")} {...bad(/full name/)} /></div>
      <div className="field"><label htmlFor={`${id}-company`}>Company <Req /></label><input className="input" id={`${id}-company`} autoComplete="organization" maxLength={STATED_MAX} value={value.company} onChange={set("company")} {...bad(/company's name/)} /></div>
      <div className="field"><label htmlFor={`${id}-rel`}>Your relationship with the company <Req /></label>
        <SelectList className="select" id={`${id}-rel`} value={value.relationship} onChange={set("relationship")} {...bad(/relationship/)}><option value="">Choose</option>{RELATIONSHIPS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</SelectList></div>
    </>
  );
}
/** The company's own privacy notice, beside a request form (BP-022); nothing when it has none. */
export const PrivacyNotice = ({ href }: { href?: string }) => (href ? <p className="field help" style={{ margin: 0 }}>How the company uses these details: <a href={href} target="_blank" rel="noopener noreferrer">Privacy notice</a> (opens in a new tab).</p> : null);
