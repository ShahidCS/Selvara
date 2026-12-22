/* Address ranges (CIDR) for allow lists, IPv4 and IPv6 (gap G3: SCIM token source addresses; CONTROLS AUTH-22). Pure: no storage, no
   browser or Node APIs, so the screens and the server share it.
   - An entry is one address ("203.0.113.7", "2001:db8::1") or a network ("198.51.100.0/22", "2001:db8:1200::/40") whose host bits are zero,
     so an entry always means what it says.
   - Each list sets the widest network it accepts (`minV4`, `minV6`), so one entry can never open a token to a large part of the internet.
   - A client address written as IPv4-mapped IPv6 ("::ffff:203.0.113.7", as a dual-stack server may report it) is matched as IPv4. */

export interface Cidr { v: 4 | 6; base: bigint; prefix: number }
export interface CidrBounds { minV4: number; minV6: number }

const OCTET = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
function v4(s: string): bigint | null {
  const p = s.split("."); if (p.length !== 4 || !p.every((x) => OCTET.test(x))) return null;
  return p.reduce((a, x) => (a << 8n) | BigInt(Number(x)), 0n);
}
function v6(s: string): bigint | null {
  if (!/^[0-9a-fA-F:.]{2,45}$/.test(s)) return null;
  let tail: bigint | null = null; let text = s;
  const lastColon = s.lastIndexOf(":");
  if (s.includes(".")) { tail = v4(s.slice(lastColon + 1)); if (tail === null) return null; text = `${s.slice(0, lastColon + 1)}0:0`; }
  const halves = text.split("::"); if (halves.length > 2) return null;
  const parse = (h: string) => (h === "" ? [] : h.split(":"));
  const head = parse(halves[0]); const rest = halves.length === 2 ? parse(halves[1]) : [];
  const groups = halves.length === 2 ? [...head, ...Array(8 - head.length - rest.length).fill("0"), ...rest] : head;
  if (groups.length !== 8 || (halves.length === 2 && head.length + rest.length > 7)) return null;
  if (!groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))) return null;
  let n = groups.reduce((a, g) => (a << 16n) | BigInt(parseInt(g, 16)), 0n);
  if (tail !== null) n = (n & ~0xffffffffn) | tail;
  return n;
}
const MAPPED = 0xffff00000000n;
/** A client address as a number: IPv4, IPv6, or IPv4-mapped IPv6 (returned as IPv4). Null when it is neither. */
export function parseIp(raw: string): { v: 4 | 6; n: bigint } | null {
  const s = String(raw ?? "").trim();
  const a = v4(s); if (a !== null) return { v: 4, n: a };
  const b = v6(s); if (b === null) return null;
  if (b >> 32n === MAPPED >> 32n) return { v: 4, n: b & 0xffffffffn };
  return { v: 6, n: b };
}
/** Parses an entry: one address or a network with zero host bits. Null when it is not one. */
export function parseCidr(raw: string): Cidr | null {
  const s = String(raw ?? "").trim(); const slash = s.indexOf("/");
  const addr = slash < 0 ? s : s.slice(0, slash); const pre = slash < 0 ? null : s.slice(slash + 1);
  const four = v4(addr); const six = four === null ? v6(addr) : null;
  if (four === null && six === null) return null;
  const v: 4 | 6 = four !== null ? 4 : 6; const bits = v === 4 ? 32 : 128; const base = (four ?? six)!;
  if (pre !== null && !/^(0|[1-9]\d{0,2})$/.test(pre)) return null;
  const prefix = pre === null ? bits : Number(pre); if (prefix > bits) return null;
  const host = (1n << BigInt(bits - prefix)) - 1n; if ((base & host) !== 0n) return null;
  return { v, base, prefix };
}
/** Why an entry is refused (null: accepted). */
export function cidrBlock(raw: string, b: CidrBounds): string | null {
  const c = parseCidr(raw);
  const shown = String(raw ?? "").slice(0, 45);
  if (!c) return `"${shown}" is not an IPv4 or IPv6 address or network (for example 203.0.113.0/24 or 2001:db8::/48). A network's host bits must be zero.`;
  if (c.v === 4 && c.prefix < b.minV4) return `"${shown}" is too wide: an IPv4 network is at most /${b.minV4}.`;
  if (c.v === 6 && c.prefix < b.minV6) return `"${shown}" is too wide: an IPv6 network is at most /${b.minV6}.`;
  return null;
}
/** True when the entry covers the client address. An entry that does not parse covers nothing. */
export function cidrCovers(entry: string, ip: string): boolean {
  const c = parseCidr(entry); const a = parseIp(ip); if (!c || !a || c.v !== a.v) return false;
  const shift = BigInt((c.v === 4 ? 32 : 128) - c.prefix);
  return a.n >> shift === c.base >> shift;
}
