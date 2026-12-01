/* Server-only. A read-only ZIP reader for Office Open XML and OpenDocument files (moved from server/scan.ts, SEC-18). Bounded: at most
   MAX_ENTRIES entries, MAX_EXPANDED bytes for the whole container as declared, MAX_PART for any one part we expand (zlib stops there), no ZIP64,
   only stored and deflated entries. A container that breaks any of these is refused (fails closed). */
import { inflateRawSync } from "node:zlib";
import { MAX_EXPANDED, MAX_PART, type Budget } from "./limits";

export const MAX_ENTRIES = 2_000;
export interface ZipEntry { name: string; method: number; size: number; packed: number; local: number; encrypted: boolean }

export const isZip = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

export function zipEntries(b: Uint8Array): ZipEntry[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65_535); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("no central directory");
  const count = v.getUint16(eocd + 10, true); let p = v.getUint32(eocd + 16, true);
  if (count === 0xffff || p === 0xffffffff) throw new Error("zip64");
  if (count > MAX_ENTRIES) throw new RangeError("entries");
  const out: ZipEntry[] = []; let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || v.getUint32(p, true) !== 0x02014b50) throw new Error("bad central entry");
    const flags = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true), packed = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true);
    const nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nl));
    total += size; if (total > MAX_EXPANDED) throw new RangeError("expanded");
    out.push({ name, method, size, packed, local, encrypted: (flags & 1) === 1 });
    p += 46 + nl + xl + cl;
  }
  return out;
}

/** One entry's bytes, expanded (at most MAX_PART), counted against the upload's budget. */
export function zipRead(b: Uint8Array, e: ZipEntry, budget: Budget): Uint8Array {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (e.local + 30 > b.length || v.getUint32(e.local, true) !== 0x04034b50) throw new Error("bad local entry");
  const start = e.local + 30 + v.getUint16(e.local + 26, true) + v.getUint16(e.local + 28, true);
  if (start + e.packed > b.length) throw new Error("truncated entry");
  const data = b.subarray(start, start + e.packed);
  if (e.encrypted) throw new Error("encrypted entry");
  const out = e.method === 0 ? data : e.method === 8 ? inflateRawSync(data, { maxOutputLength: MAX_PART }) : null;
  if (!out) throw new Error("compression method");
  budget.take(out.length);
  return out;
}
export const zipText = (b: Uint8Array, e: ZipEntry, budget: Budget) => new TextDecoder().decode(zipRead(b, e, budget));
