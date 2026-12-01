/* Server-only. A read-only reader for OLE compound files ([MS-CFB]: .doc, .xls, .ppt, .msg, and encrypted Office Open XML), written for
   untrusted input. The `cfb` package (which the tests use to build sample files) follows sector chains and the directory tree without cycle
   checks, so a crafted file could make it loop; this reader bounds everything instead:
   - the header must be version 3 (512-byte sectors) or 4 (4096-byte sectors) with the standard mini sector size and cutoff;
   - every chain (DIFAT, FAT, mini FAT, directory, each stream) is followed with a visited set and a length cap: a cycle, an index out of
     range or a chain shorter than the stream it holds is refused;
   - at most MAX_DIR_ENTRIES directory entries, each visited once (a cycle in the tree is refused), storages at most MAX_NESTING deep;
   - a stream is read only when asked for, at most MAX_PART bytes, counted against the upload's budget. */
import { MAX_PART, type Budget } from "./limits";

const SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END = 0xfffffffe, FREE = 0xffffffff, MAX_REG = 0xfffffffa, NOSTREAM = 0xffffffff;
const MAX_DIR_ENTRIES = 8_192, MAX_NESTING = 16, MINI = 64, CUTOFF = 4096;

export const isCfb = (b: Uint8Array) => b.length >= 8 && SIG.every((x, i) => b[i] === x);

export interface CfbEntry { /** "/" separated, from the root ("/WordDocument", "/Macros/VBA"). */ path: string; name: string; type: "storage" | "stream"; size: number; start: number }
export interface Cfb {
  entries: CfbEntry[];
  /** An entry by path, ignoring case (names in compound files are case-insensitive). */
  find(path: string): CfbEntry | undefined;
  /** The entries directly inside a storage ("" for the root). */
  children(storage: string): CfbEntry[];
  /** A stream's bytes. */
  read(e: CfbEntry): Uint8Array;
}

const u32 = (s: Uint8Array, i: number) => (s[i] | (s[i + 1] << 8) | (s[i + 2] << 16) | (s[i + 3] << 24)) >>> 0;
/** The sectors of a chain, in order: no cycles, every index in range, at most `cap` sectors. */
function chain(start: number, table: Uint32Array, cap: number): number[] {
  const out: number[] = []; const seen = new Set<number>();
  for (let s = start; s !== END; s = table[s]) {
    if (s > MAX_REG || s >= table.length || seen.has(s)) throw new Error("bad chain");
    seen.add(s); out.push(s); if (out.length > cap) throw new RangeError("chain");
  }
  return out;
}

export function readCfb(b: Uint8Array, budget: Budget): Cfb {
  if (!isCfb(b) || b.length < 512) throw new Error("not a compound file");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const major = v.getUint16(26, true), shift = v.getUint16(30, true);
  if (v.getUint16(28, true) !== 0xfffe) throw new Error("byte order");
  if (!((major === 3 && shift === 9) || (major === 4 && shift === 12))) throw new Error("version");
  if (v.getUint16(32, true) !== 6 || v.getUint32(56, true) !== CUTOFF) throw new Error("mini sector");
  const ssz = 1 << shift, per = ssz / 4;
  const nSectors = Math.ceil((b.length - ssz) / ssz);
  if (nSectors <= 0) throw new Error("no sectors");
  const sector = (n: number) => { if (n >= nSectors) throw new Error("sector out of range"); return b.subarray((n + 1) * ssz, Math.min(b.length, (n + 2) * ssz)); };
  const table = (ids: number[]) => { const t = new Uint32Array(ids.length * per).fill(FREE); ids.forEach((id, k) => { const s = sector(id); for (let i = 0; i * 4 + 3 < s.length && i < per; i++) t[k * per + i] = u32(s, i * 4); }); return t; };

  // the FAT's own sectors: 109 in the header, then a chain of DIFAT sectors
  const nFat = v.getUint32(44, true); if (nFat === 0 || nFat > nSectors) throw new Error("FAT count");
  const fatIds: number[] = [];
  for (let i = 0; i < 109 && fatIds.length < nFat; i++) fatIds.push(v.getUint32(76 + i * 4, true));
  const seen = new Set<number>();
  for (let d = v.getUint32(68, true); fatIds.length < nFat; ) {
    if (d > MAX_REG || seen.has(d)) throw new Error("DIFAT chain");
    seen.add(d); const s = sector(d);
    for (let i = 0; i < per - 1 && fatIds.length < nFat; i++) fatIds.push(u32(s, i * 4));
    d = u32(s, ssz - 4);
  }
  if (fatIds.some((x) => x > MAX_REG)) throw new Error("FAT sector");
  const fat = table(fatIds);

  const readFat = (start: number, size: number): Uint8Array => {
    if (size > MAX_PART) throw new RangeError("stream");
    const ids = chain(start, fat, Math.ceil(size / ssz) + 1);
    const out = new Uint8Array(size); let at = 0;
    for (const id of ids) { if (at >= size) break; const s = sector(id); const n = Math.min(s.length, size - at); out.set(s.subarray(0, n), at); at += n; }
    if (at < size) throw new Error("short chain");
    budget.take(size);
    return out;
  };

  // directory entries, then the tree from the root (each entry once)
  const dirIds = chain(v.getUint32(48, true), fat, Math.ceil((MAX_DIR_ENTRIES * 128) / ssz));
  const dir = new Uint8Array(dirIds.length * ssz); dirIds.forEach((id, k) => dir.set(sector(id), k * ssz));
  interface Raw { name: string; type: number; left: number; right: number; child: number; start: number; size: number }
  const raw: Raw[] = [];
  for (let i = 0; i < Math.min(MAX_DIR_ENTRIES, dir.length / 128); i++) {
    const o = i * 128; const nl = dir[o + 64] | (dir[o + 65] << 8);
    const name = nl >= 2 && nl <= 64 ? Buffer.from(dir.subarray(o, o + nl - 2)).toString("utf16le") : "";
    const high = major === 4 ? u32(dir, o + 124) : 0; // version 3 files may leave garbage in the high half
    raw.push({ name, type: dir[o + 66], left: u32(dir, o + 68), right: u32(dir, o + 72), child: u32(dir, o + 76), start: u32(dir, o + 116), size: high ? Infinity : u32(dir, o + 120) });
  }
  if (raw[0]?.type !== 5) throw new Error("no root entry");
  const entries: CfbEntry[] = []; const visited = new Set<number>([0]);
  const walk = (first: number, parent: string, nesting: number) => {
    if (nesting > MAX_NESTING) throw new RangeError("nesting");
    const stack = first === NOSTREAM ? [] : [first];
    while (stack.length) {
      const i = stack.pop()!;
      if (i >= raw.length || visited.has(i)) throw new Error("directory tree");
      visited.add(i); const e = raw[i];
      if (e.left !== NOSTREAM) stack.push(e.left);
      if (e.right !== NOSTREAM) stack.push(e.right);
      if (e.type !== 1 && e.type !== 2) continue; // unused entries
      const path = `${parent}/${e.name}`;
      entries.push({ path, name: e.name, type: e.type === 1 ? "storage" : "stream", size: e.type === 2 ? e.size : 0, start: e.start });
      if (e.type === 1) walk(e.child, path, nesting + 1);
    }
  };
  walk(raw[0].child, "", 0);

  // the mini stream (held by the root entry) and the mini FAT, read the first time a small stream is
  let mini: { stream: Uint8Array; fat: Uint32Array } | null = null;
  const miniOf = () => {
    if (mini) return mini;
    const start = v.getUint32(60, true);
    mini = { stream: readFat(raw[0].start, raw[0].size), fat: start === END ? new Uint32Array(0) : table(chain(start, fat, v.getUint32(64, true) + 1)) };
    return mini;
  };
  const find = (path: string) => { const p = path.toLowerCase(); return entries.find((e) => e.path.toLowerCase() === p); };
  const children = (storage: string) => { const pre = `${storage.toLowerCase()}/`; return entries.filter((e) => e.path.toLowerCase().startsWith(pre) && !e.path.slice(pre.length).includes("/")); };
  const read = (e: CfbEntry): Uint8Array => {
    if (e.type !== "stream") throw new Error("not a stream");
    if (e.size === 0) return new Uint8Array(0);
    if (e.size >= CUTOFF) return readFat(e.start, e.size);
    const m = miniOf();
    const ids = chain(e.start, m.fat, Math.ceil(e.size / MINI) + 1);
    const out = new Uint8Array(e.size); let at = 0;
    for (const id of ids) {
      if (at >= e.size) break;
      const n = Math.min(MINI, e.size - at); const from = id * MINI;
      if (from + n > m.stream.length) throw new Error("mini sector out of range");
      out.set(m.stream.subarray(from, from + n), at); at += n;
    }
    if (at < e.size) throw new Error("short mini chain");
    budget.take(e.size);
    return out;
  };
  return { entries, find, children, read };
}
