/* The PII blocker for AI requests (production programme group 6; owner decision: "A PII blocker checks every request: by default it blocks and
   explains (what kind of data, where), audited; a company admin may choose 'mask then send' instead").
   The server runs it on everything that would leave for the model (the question, earlier turns and every record attached); the browser runs the
   same check first only to explain before sending. It finds structured personal data and secrets by pattern (with checksums where one exists),
   and the names of the people the company holds (server/ws/assistant.ts peopleNames). It never returns the values it found: only the kind and where. Pattern detection cannot find every
   kind of personal data (free-text descriptions of a person, unusual identifiers); the screens say so. Draft for security review. */

import { luhn, NATIONAL_IDS } from "./idNumbers";
import { CREDENTIAL_PATTERNS } from "./secretPatterns";

export type PiiKind = "email address" | "phone number" | "payment card number" | "bank account (IBAN)" | "national identity number" | "passport number"
  | "date of birth" | "IP address" | "secret or credential" | "person's name";
export interface PiiFinding { kind: PiiKind; where: string; count: number }
export interface PiiPart { where: string; text: string }

const ibanOk = (raw: string) => {
  const s = raw.replace(/\s+/g, "").toUpperCase(); if (s.length < 15 || s.length > 34) return false;
  const moved = s.slice(4) + s.slice(0, 4); let rem = 0;
  for (const ch of moved) { const v = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch; for (const d of v) rem = (rem * 10 + Number(d)) % 97; }
  return rem === 1;
};
const ipOk = (s: string) => s.split(".").every((o) => Number(o) <= 255 && String(Number(o)) === o) && !/^(0\.|1\.\d+\.\d+\.\d+$)/.test(s);

/** Each rule: what it finds, its pattern (global), and an optional check on the match (checksums, ranges). Order matters for masking. */
const RULES: { kind: PiiKind; tag: string; re: RegExp; ok?: (m: string) => boolean }[] = [
  ...CREDENTIAL_PATTERNS.map(([, re]) => ({ kind: "secret or credential" as const, tag: "SECRET", re })), // lib/secretPatterns.ts
  { kind: "email address", tag: "EMAIL", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g },
  { kind: "bank account (IBAN)", tag: "IBAN", re: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g, ok: ibanOk },
  ...NATIONAL_IDS.map((x) => ({ kind: "national identity number" as const, tag: "NATIONAL_ID", re: x.re, ok: x.ok })), // Saudi Arabia, India and the EU, with their check digits
  { kind: "payment card number", tag: "CARD", re: /\b(?:\d[ -]?){12,18}\d\b/g, ok: (m) => { const d = m.replace(/\D/g, ""); return d.length >= 13 && d.length <= 19 && luhn(d); } },
  { kind: "national identity number", tag: "NATIONAL_ID", re: /\b\d{5}-\d{7}-\d\b/g }, // Pakistan CNIC
  { kind: "national identity number", tag: "NATIONAL_ID", re: /\b784-?\d{4}-?\d{7}-?\d\b/g }, // UAE Emirates ID
  { kind: "national identity number", tag: "NATIONAL_ID", re: /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g }, // US SSN
  { kind: "national identity number", tag: "NATIONAL_ID", re: /\b(?![DFIQUV])[A-Z](?![DFIQUVO])[A-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/g }, // UK National Insurance
  { kind: "passport number", tag: "PASSPORT", re: /\bpassport\s*(?:no\.?|number|#)?\s*[:#]?\s*[A-Z0-9]{6,9}\b/gi },
  { kind: "date of birth", tag: "DOB", re: /\b(?:dob|d\.o\.b\.|date of birth|born(?: on)?)\s*[:-]?\s*\d{1,4}[\s./-]\w{1,9}[\s./-]\d{1,4}/gi },
  { kind: "phone number", tag: "PHONE", re: /\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{2,4}(?:[\s.-]?\d{2,4}){1,4}\b/g },
  { kind: "phone number", tag: "PHONE", re: /(?:\(\d{3}\)\s?|\b\d{3}-)\d{3}-\d{4}\b|\b0\d{2,4}[\s-]\d{6,8}\b|\b03\d{9}\b/g },
  { kind: "IP address", tag: "IP", re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, ok: ipOk },
];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* ---------------- the company's people's names ----------------
   Owner decision (2026-12-03): keep a cap on the names one check holds, and raise it with a faster matcher. Before, one pattern held the
   2,000 longest names as alternatives, the rest went unchecked, and 2,000 names took about 70 ms for each 1,900 characters checked (a request
   runs the check on every value). Now the names are indexed by their first word, and only the names whose first word is at a place are tried
   there, each with its own pattern: the alternative the single pattern held, with the same flags, so a place matches exactly as before. */

/** The most names one check holds (members and contractors; past 20,000 contractors the server refuses before this, server/ws/assistant.ts).
 *  More refuses the request (TooManyNames) rather than leave a name unchecked. */
export const NAMES_MAX = 50_000;
export class TooManyNames extends Error {
  constructor(readonly count: number) { super(`More than ${NAMES_MAX.toLocaleString("en-US")} names to check in one request.`); this.name = "TooManyNames"; }
}
const oneCodePoint = (s: string) => s.length === 1 || (s.length === 2 && s.codePointAt(0)! > 0xffff);
/** Characters the case-insensitive mode treats as equal that the case mappings below do not bring together (CaseFolding.txt, status S). */
const FOLD_EXTRA: Readonly<Record<string, string>> = { "ΐ": "ΐ", "ΰ": "ΰ", "ﬅ": "ﬆ" };
/** One character's key: the same for any two characters the "iu" flags treat as equal (tests/unit/pii-names.test.ts checks every cased
 *  character against the running engine). Two different characters may share a key: the index only picks candidates, a pattern decides. */
function foldChar(c: string): string {
  const x = FOLD_EXTRA[c]; if (x) return x;
  const u = c.toUpperCase(); if (oneCodePoint(u)) { const l = u.toLowerCase(); if (oneCodePoint(l)) return l; }
  const l = c.toLowerCase(); return oneCodePoint(l) ? l : c;
}
/** A word's key in the index (exported for the tests). */
export function nameKey(s: string): string {
  let out = "";
  for (const c of s) { const n = c.charCodeAt(0); out += n < 128 ? (n >= 65 && n <= 90 ? String.fromCharCode(n + 32) : c) : foldChar(c); }
  return out;
}
/** A UTF-16 unit that "\s" matches (every such character is a single unit). */
const isSpace = (u: number) => u === 32 || (u >= 9 && u <= 13) || (u >= 128 && /\s/.test(String.fromCharCode(u)));
const isAsciiLetter = (u: number) => (u >= 65 && u <= 90) || (u >= 97 && u <= 122);
/** A name as the index holds it: each character's key, each run of whitespace one space (the pattern's "\s+"). */
const indexForm = (n: string) => n.split(/\s+/).map(nameKey).join(" ");
/** The single pattern's edges, checked once a place rather than compiled into every name's pattern (a name has one match length: its
 *  words hold no whitespace, so "\s+" takes the whole run, and the pattern matched at a place exactly when these hold around it). */
const NOT_AFTER_LETTER = /(?<![\p{L}])/iuy; const NOT_BEFORE_LETTER = /(?![\p{L}])/iuy;
const holds = (re: RegExp, text: string, at: number) => { re.lastIndex = at; return re.test(text); };
interface Candidate { src: string; re: RegExp | null }

/* BP-020: a person known by one word ("Suharto"). One word is far easier to mistake for ordinary text than a full name, so it is looked for
   only when it is at least 5 letters, written with a capital, and not a word that also has another meaning in English or in this product; and
   it is found only written exactly so ("Suharto", "Suharto's", never "suharto" or "Suhartono"). Anyone else is found by their full name only,
   and a first name on its own ("Jordan") never is. Writing without capital letters (Arabic, Chinese) has no such sign, so it is left out. */
const ORDINARY = new Set(("access account admin agent agile amber analyst angel april archer asset audit august aurora austin autumn baker banks barker blaze board brook brooks bishop butler carter chain chance chase chelsea "
  + "china christian claim clark clear client cloud coral court craft crystal customer daisy dallas dawson dealer denver destiny diamond draft eagle earnest employee english ernest eternity event faith field finance fisher forest foster france "
  + "francis frank french friday german glory grace grant green group guard guest harbor harmony hazel helper heath holly honor hope house houston hunter india indigo israel ivory jasmine jersey jordan joyce justice karma kenya knight laurel "
  + "lawyer legal legend liberty london lotus lucky magic major manager march marina marsh mason melody member mercury merit milan miller misty monday morning music noble north ocean office officer olive orion owner page paris parker pearl "
  + "person phoenix pilot piper policy porter potter power price pride prince princess privacy process product quality queen raven reeves report review rider river robin rocky royal ruler sailor sales salem saturday scarlet scout security "
  + "senior service shepherd sherry sierra silver singer skills smith south spain spring steel sterling stone storm street summer sunday sunny support sydney system taylor temple terry thursday tiger track trinity troy trust tuesday turner "
  + "unity vendor venus victor victoria violet virginia vista walker warden water wednesday welcome white willow winter wolfe woods world young").split(" "));
const ONE_WORD = /^\p{Lu}[\p{L}]*(?:['’-]\p{L}+)*$/u;
/** Whether a person's one-word name is safe to look for (the rule above). */
export const oneWordNameOk = (name: string) => ONE_WORD.test(name) && name.replace(/[^\p{L}]/gu, "").length >= 5 && !ORDINARY.has(name.toLowerCase());
/** The name an address spells out ("lena.ortiz@..." is Lena Ortiz), for the people the company holds by address only. Null unless it is two
 *  or three words of at least 3 letters, none of them ordinary ("security.team@..." names nobody). */
const MAILBOX = new Set(("info desk help team teams mail email inbox contact contacts hello office group shared noreply reply billing invoice invoices accounts payments payable procurement purchasing compliance risk risks "
  + "governance vendor vendors supplier suppliers partner partners privacy data protection officer admin administrator operations infosec cyber incident response trust center centre questionnaire assessment controls control register management manager marketing "
  + "press media jobs careers people human resources helpdesk service services test user users demo example the and for dpo ciso soc grc third party internal external").split(" "));
export function nameFromAddress(address: string): string | null {
  const parts = address.split("@")[0].split("+")[0].toLowerCase().split(/[._-]+/);
  return parts.length >= 2 && parts.length <= 3 && parts.every((p) => /^\p{L}{3,}$/u.test(p) && !ORDINARY.has(p) && !MAILBOX.has(p)) ? parts.join(" ") : null;
}

/** The names to look for, built once a request. Whole names only, any case, any whitespace between words; names shorter than 5 characters
 *  or of one word are skipped (too many false hits), except the one-word names given as `oneWord` that pass the rule above. Where two names could match at the same place, the longer one wins, as before.
 *  How: every name is indexed whole (its index form); at each place where a name could start, the text's index form is read up to the
 *  longest name, each length a name has is looked up, and the names found are tried in the old order with their own pattern (the
 *  alternative the single pattern held, the same flags). The index form only picks candidates: two different characters may share a key. */
export class NamesMatcher {
  readonly size: number;
  private readonly cands: Candidate[] = [];
  private readonly byForm = new Map<string, number[]>();
  private readonly firstWords = new Set<string>();
  private readonly lengths = new Set<number>();
  private readonly firstMax: number; private readonly formMax: number;
  private readonly single: ReadonlySet<string>;
  constructor(names: readonly string[], oneWord: readonly string[] = []) {
    const list = [...new Set(names.map((n) => n.trim()).filter((n) => n.length >= 5 && /\s/.test(n)))].sort((a, b) => b.length - a.length);
    this.single = new Set(oneWord.map((n) => n.trim()).filter(oneWordNameOk));
    if (list.length + this.single.size > NAMES_MAX) throw new TooManyNames(list.length + this.single.size);
    this.size = list.length; let first = 0; let whole = 0;
    list.forEach((n, i) => {
      this.cands.push({ src: esc(n).replace(/\s+/g, "\\s+"), re: null });
      const form = indexForm(n); const at = this.byForm.get(form); if (at) at.push(i); else this.byForm.set(form, [i]);
      const word = form.slice(0, form.indexOf(" ")); this.firstWords.add(word);
      const cps = [...form].length; this.lengths.add(cps); first = Math.max(first, [...word].length); whole = Math.max(whole, cps);
    });
    this.firstMax = first; this.formMax = whole;
  }
  /** The names that could start at i (the old order), from the text's index form read up to the longest name. */
  private candidatesAt(text: string, i: number, len: number): number[] {
    const found: number[] = []; let form = ""; let cps = 0; let j = i;
    while (j < len && cps < this.formMax) {
      const u = text.charCodeAt(j);
      if (isSpace(u)) { while (j < len && isSpace(text.charCodeAt(j))) j++; form += " "; }
      else { const c = String.fromCodePoint(text.codePointAt(j)!); form += nameKey(c); j += c.length; }
      cps++;
      if (this.lengths.has(cps)) { const ids = this.byForm.get(form); if (ids) found.push(...ids); }
    }
    return found.length > 1 ? found.sort((a, b) => a - b) : found;
  }
  /** Where each name is, in order: [start, end) in UTF-16 units, as one global search with the single pattern found them. */
  spans(text: string): [number, number][] {
    const full = this.fullSpans(text); if (!this.single.size) return full;
    const out = [...full]; const hit = (at: number, w: string) => { if (this.single.has(w) && !full.some(([a, b]) => at < b && at + w.length > a)) out.push([at, at + w.length]); return this.single.has(w); };
    for (const m of text.matchAll(/\p{L}+(?:['’-]\p{L}+)*/gu)) if (!hit(m.index, m[0]) && m[0].length > 5) for (const x of m[0].matchAll(/\p{L}+/gu)) hit(m.index + x.index, x[0]);
    return out.sort((a, b) => a[0] - b[0]);
  }
  private fullSpans(text: string): [number, number][] {
    const out: [number, number][] = []; const len = text.length; if (!this.size || !len) return out;
    const runEnd = new Int32Array(len + 1); runEnd[len] = len; // where the run of non-whitespace from each place ends
    for (let i = len - 1; i >= 0; i--) runEnd[i] = isSpace(text.charCodeAt(i)) ? i : runEnd[i + 1];
    let i = 0;
    while (i < len) {
      const end = runEnd[i];
      // a name's first word is the whole run up to the next whitespace; after a letter no name starts (an ASCII letter is quick to rule out)
      if (end > i && end - i <= 2 * this.firstMax && !(i > 0 && isAsciiLetter(text.charCodeAt(i - 1))) && this.firstWords.has(nameKey(text.slice(i, end)))
        && holds(NOT_AFTER_LETTER, text, i)) {
        let hit = -1;
        for (const id of this.candidatesAt(text, i, len)) {
          const c = this.cands[id]; const re = (c.re ??= new RegExp(c.src, "iuy")); re.lastIndex = i;
          if (re.test(text) && holds(NOT_BEFORE_LETTER, text, re.lastIndex)) { hit = re.lastIndex; break; }
        }
        if (hit > i) { out.push([i, hit]); i = hit; continue; }
      }
      const u = text.charCodeAt(i); i += u >= 0xd800 && u <= 0xdbff && i + 1 < len && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00 ? 2 : 1;
    }
    return out;
  }
}
/** The names as a matcher: pass one NamesMatcher to many calls rather than the list (it is built once). Over NAMES_MAX throws TooManyNames. */
export type People = readonly string[] | NamesMatcher;
const matcherOf = (p: People) => (p instanceof NamesMatcher ? p : new NamesMatcher(p));

/** Every kind of personal data or secret found in each part (kind and where only, never the value). */
export function findPii(parts: PiiPart[], people: People = []): PiiFinding[] {
  const out: PiiFinding[] = []; const names = matcherOf(people);
  for (const p of parts) {
    const counts = new Map<PiiKind, number>(); let text = p.text;
    for (const r of RULES) {
      text = text.replace(r.re, (m) => { if (r.ok && !r.ok(m)) return m; counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1); return " "; }); // found once, not again by a looser rule
    }
    const named = names.spans(text).length; if (named) counts.set("person's name", named);
    for (const [kind, count] of counts) out.push({ kind, where: p.where, count });
  }
  return out;
}
/** The text with every finding replaced by a placeholder such as [EMAIL] or [PERSON] ("mask then send"). */
export function maskPii(text: string, people: People = []): string {
  let s = text;
  for (const r of RULES) s = s.replace(r.re, (m) => (r.ok && !r.ok(m) ? m : `[${r.tag}]`));
  const spans = matcherOf(people).spans(s); if (!spans.length) return s;
  let out = ""; let at = 0; for (const [a, b] of spans) { out += `${s.slice(at, a)}[PERSON]`; at = b; }
  return out + s.slice(at);
}
/** Why a request was not sent, in plain words: what kind of data, and where. */
export function piiExplain(f: PiiFinding[]): string {
  const by = new Map<string, Set<string>>();
  for (const x of f) { const s = by.get(x.where) ?? new Set(); s.add(x.kind); by.set(x.where, s); }
  const parts = [...by].slice(0, 6).map(([where, kinds]) => `${where}: ${[...kinds].join(", ")}`);
  return `Not sent: personal data or a secret was found (${parts.join("; ")}${by.size > 6 ? "; and more" : ""}). Remove it and ask again. Nothing was sent to the AI provider.`;
}
