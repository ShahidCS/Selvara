/* BP-020: national identity numbers with a check digit, for the PII blocker (lib/pii.ts). A number counts only when its check digits hold,
   and its date where it holds one, so an ordinary long number is rarely taken for a person's. Where the check alone is weak (a short number)
   or the shape is common in this product, the number counts only after its own name ("BSN 123456782"). Pure; synthetic numbers in the tests. */
const digits = (s: string) => s.replace(/\D/g, "");
export const luhn = (d: string) => {
  let sum = 0; let dbl = false;
  for (let i = d.length - 1; i >= 0; i--) { let n = d.charCodeAt(i) - 48; if (dbl) { n *= 2; if (n > 9) n -= 9; } sum += n; dbl = !dbl; }
  return sum % 10 === 0;
};
const weighted = (d: string, w: number[]) => w.reduce((s, x, i) => s + x * Number(d[i]), 0);
/** Verhoeff's check (Aadhaar): the tables are the dihedral group's product and its permutation. */
const V_P = [1, 5, 7, 6, 2, 8, 3, 0, 9, 4];
const vMul = (a: number, b: number) => (a < 5 ? (b < 5 ? (a + b) % 5 : 5 + ((a + b - 5) % 5)) : b < 5 ? 5 + ((a - 5 - b + 5) % 5) : (a - b + 5) % 5);
export const verhoeff = (d: string) => {
  let c = 0;
  for (let i = 0; i < d.length; i++) { let n = Number(d[d.length - 1 - i]); for (let k = i % 8; k > 0; k--) n = V_P[n]; c = vMul(c, n); }
  return c === 0;
};
const dateOk = (y: number, m: number, d: number) => { const x = new Date(Date.UTC(y, m - 1, d)); return m >= 1 && m <= 12 && d >= 1 && x.getUTCMonth() === m - 1 && x.getUTCDate() === d; };
const letter23 = (n: number) => "TRWAGMYFPDXBNJZSQVHLCKE"[n % 23];
const spain = (m: string) => { const s = m.replace(/[- ]/g, ""); const n = s.slice(0, -1).replace(/^[XYZ]/, (c) => String("XYZ".indexOf(c))); return letter23(Number(n)) === s.at(-1); };
const france = (m: string) => { const s = m.replace(/[ .]/g, ""); const n = s.slice(0, 13).replace("2A", "19").replace("2B", "18"); return 97 - Number(BigInt(n) % 97n) === Number(s.slice(13)); };
const IT_ODD = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 11, 3, 6, 8, 12, 14, 16, 10, 22, 25, 24, 23];
const italy = (s: string) => {
  let sum = 0; for (let i = 0; i < 15; i++) { const c = s.charCodeAt(i); const v = c >= 65 ? c - 65 : c - 48; sum += i % 2 === 0 ? IT_ODD[v] : v; }
  return String.fromCharCode(65 + (sum % 26)) === s[15];
};
/** Germany's tax identification number: ISO 7064 (11, 10), and exactly one digit twice or three times in the first ten. */
const germany = (m: string) => {
  const d = digits(m); const seen = new Map<string, number>(); for (const c of d.slice(0, 10)) seen.set(c, (seen.get(c) ?? 0) + 1);
  const more = [...seen.values()].filter((n) => n > 1); if (more.length !== 1 || more[0] > 3) return false;
  let p = 10; for (const c of d.slice(0, 10)) { let s = (Number(c) + p) % 10; if (s === 0) s = 10; p = (2 * s) % 11; }
  return (11 - p) % 10 === Number(d[10]);
};
const belgium = (m: string) => {
  const d = digits(m); const mm = Number(d.slice(2, 4)); const n = Number(d.slice(0, 9)); const key = Number(d.slice(9));
  return [["19", n], ["20", 2_000_000_000 + n]].some(([c, v]) => 97 - (Number(v) % 97) === key && dateOk(Number(`${c}${d.slice(0, 2)}`), mm, Number(d.slice(4, 6))));
};
const poland = (d: string) => {
  const mm = Number(d.slice(2, 4)); const c = ({ 0: 1900, 1: 1900, 2: 2000, 3: 2000, 8: 1800, 9: 1800 } as Record<number, number>)[Math.floor(mm / 10)]; if (c === undefined) return false;
  return dateOk(c + Number(d.slice(0, 2)), mm % 20, Number(d.slice(4, 6))) && (10 - (weighted(d, [1, 3, 7, 9, 1, 3, 7, 9, 1, 3]) % 10)) % 10 === Number(d[10]);
};
const sweden = (m: string) => { const d = digits(m).slice(-10); const day = Number(d.slice(4, 6)); return dateOk(2000 + Number(d.slice(0, 2)), Number(d.slice(2, 4)), day) && luhn(d); };
const netherlands = (m: string) => { const d = digits(m); return d !== "000000000" && weighted(d, [9, 8, 7, 6, 5, 4, 3, 2, -1]) % 11 === 0; };
const portugal = (m: string) => { const d = digits(m); const r = 11 - (weighted(d, [9, 8, 7, 6, 5, 4, 3, 2]) % 11); return (r > 9 ? 0 : r) === Number(d[8]); };

/** Not inside a longer number, date or amount. */
const A = "(?<![\\p{L}\\p{N}_])(?<!\\d[ .,:/-])"; const Z = "(?![\\p{L}\\p{N}_])(?![ .,:/-]\\d)";
const re = (body: string) => new RegExp(A + body + Z, "gu");
/** Each: its pattern (global) and its check. Read before the payment card rule: a French number is as long as a card's. */
export const NATIONAL_IDS: { country: string; re: RegExp; ok: (m: string) => boolean }[] = [
  // Saudi national ID (1...) or residence permit (Iqama, 2...). 14... to 19... is also a time in seconds, so it needs its own name before it
  { country: "Saudi Arabia", re: re("(?:1[0-3]|2\\d)\\d{8}"), ok: luhn },
  { country: "Saudi Arabia", re: re("(?:[Ii]qama|IQAMA|[Nn]ational ID|[Ss]audi ID)(?: (?:[Nn]o\\.?|[Nn]umber))?[ :#]{1,3}1[4-9]\\d{8}"), ok: (m) => luhn(digits(m)) },
  // India: Aadhaar (never after "account" or "arn:", where twelve digits are a cloud account), and a person's PAN (no public check digit; its 4th letter is P)
  { country: "India", re: new RegExp(`(?<!account(?:[ _-]?id| number| no\\.?)?["' ]{0,2}[:=#]?["' ]{0,2})${A}[2-9]\\d{3}(?:[ -]?\\d{4}){2}${Z}`, "giu"), ok: (m) => verhoeff(digits(m)) },
  { country: "India", re: re("[A-Z]{3}P[A-Z]\\d{4}[A-Z]"), ok: () => true },
  { country: "Spain", re: re("(?:\\d{8}|[XYZ]-?\\d{7})[- ]?[A-HJ-NP-TV-Z]"), ok: spain },
  { country: "France", re: re("[12][ .]?\\d{2}[ .]?(?:0[1-9]|1[0-2]|[2-9]\\d)[ .]?(?:\\d{2}|2[AB])[ .]?\\d{3}[ .]?\\d{3}[ .]?\\d{2}"), ok: france },
  { country: "Italy", re: re("[A-Z]{6}\\d{2}[A-EHLMPRST]\\d{2}[A-Z]\\d{3}[A-Z]"), ok: italy },
  { country: "Germany", re: re("[1-9]\\d(?: ?\\d{3}){3}"), ok: germany },
  { country: "Belgium", re: re("\\d{2}\\.\\d{2}\\.\\d{2}-\\d{3}[.-]\\d{2}|\\d{11}"), ok: belgium },
  { country: "Poland", re: re("\\d{11}"), ok: poland },
  { country: "Sweden", re: re("(?:19|20)?\\d{6}[-+]\\d{4}"), ok: sweden },
  { country: "Netherlands", re: re("(?:BSN|bsn|[Bb]urgerservicenummer)(?: (?:[Nn]o\\.?|[Nn]umber))?[ :#]{1,3}\\d{9}"), ok: netherlands },
  { country: "Portugal", re: re("(?:NIF|nif|[Cc]ontribuinte)(?: (?:[Nn]o\\.?|[Nn]umber))?[ :#]{1,3}[1-3]\\d{8}"), ok: portugal },
];
