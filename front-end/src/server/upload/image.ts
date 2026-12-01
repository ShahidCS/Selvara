/* Server-only. Pictures (.png, .jpg, .jpeg; evidence only) and vendor logos (PNG).
   - Signature and dimensions are checked first: at most 40 megapixels and 20,000 pixels on a side (decompression bombs). A PNG's compressed
     data is expanded here, bounded by its dimensions, before the decoder sees it (pngjs expands interlaced pictures without a bound).
   - Then the picture is decoded (pngjs, jpeg-js) and encoded again from its pixels alone: whatever else the file carried (EXIF and GPS
     data, comments, ICC profiles, text chunks, trailing bytes, a second file glued on) is gone. A JPEG's EXIF orientation is applied to the
     pixels first, so a photo still shows the right way up. Only the new bytes are stored. */
import { inflateSync } from "node:zlib";
import { PNG } from "pngjs";
import * as jpeg from "jpeg-js";
import { MAX_PART } from "./limits";
import { refuse, type Verdict } from "./types";

const MAX_PIXELS = 40_000_000, MAX_SIDE = 20_000;
const tooBig = (w: number, h: number): Verdict => (!w || !h ? refuse("mismatch", "picture without dimensions") : w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS ? refuse("unsafe", `picture of ${w} x ${h} pixels`) : null);
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const isPng = (b: Uint8Array) => b.length >= 8 && PNG_SIG.every((x, i) => b[i] === x);
export const isJpeg = (b: Uint8Array) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** The picture's structure and size; null when it may be decoded. */
export function checkImage(ext: string, b: Uint8Array): Verdict {
  if (ext === "png") return isPng(b) ? pngInfo(b).verdict : refuse("mismatch", "no PNG signature");
  return isJpeg(b) ? jpegInfo(b).verdict : refuse("mismatch", "no JPEG signature");
}

function pngInfo(b: Uint8Array): { verdict: Verdict; w: number; h: number } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 33 || v.getUint32(8) !== 13 || String.fromCharCode(b[12], b[13], b[14], b[15]) !== "IHDR") return { verdict: refuse("mismatch", "no PNG header"), w: 0, h: 0 };
  const w = v.getUint32(16), h = v.getUint32(20);
  return { verdict: tooBig(w, h), w, h };
}
function jpegInfo(b: Uint8Array): { verdict: Verdict; w: number; h: number } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength); let p = 2;
  while (p + 9 < b.length) {
    if (b[p] !== 0xff) { p++; continue; }
    const marker = b[p + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xff) { p += marker === 0xff ? 1 : 2; continue; }
    const len = v.getUint16(p + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) { const w = v.getUint16(p + 7), h = v.getUint16(p + 5); return { verdict: tooBig(w, h), w, h }; }
    p += 2 + len;
  }
  return { verdict: refuse("mismatch", "not a complete JPEG picture"), w: 0, h: 0 };
}

/** The picture decoded and encoded again (metadata dropped), or why it cannot be. */
export function reencode(ext: string, b: Uint8Array): { bytes: Uint8Array } | { refused: NonNullable<Verdict> } {
  const pre = checkImage(ext, b); if (pre) return { refused: pre };
  try {
    let out: Uint8Array;
    if (ext === "png") {
      const end = boundPngData(b); // anything after IEND (a second file glued on) is not decoded, and not kept
      const img = PNG.sync.read(Buffer.from(b.buffer, b.byteOffset, end), { checkCRC: true });
      out = PNG.sync.write({ width: img.width, height: img.height, data: img.data }, { colorType: 6 });
    } else {
      const img = jpeg.decode(b, { useTArray: true, formatAsRGBA: true, tolerantDecoding: false, maxResolutionInMP: MAX_PIXELS / 1e6, maxMemoryUsageInMB: 512 });
      const turned = orient(img.data, img.width, img.height, exifOrientation(b));
      out = jpeg.encode({ data: turned.data, width: turned.w, height: turned.h }, 90).data;
    }
    if (out.length > MAX_PART) return { refused: refuse("unsafe", "picture too large once encoded again") };
    return { bytes: new Uint8Array(out.buffer, out.byteOffset, out.byteLength) };
  } catch (e) {
    return { refused: e instanceof RangeError || /memory|resolution/i.test(String((e as Error)?.message)) ? refuse("unsafe", "picture too large to decode") : refuse("unreadable", "picture could not be decoded") };
  }
}

/** Every chunk inside the file with a valid length, IHDR first and IEND last, and the image data expanding to no more than its
 *  dimensions allow (8 bytes a pixel at most, plus a filter byte a row and Adam7's extra rows). Returns where IEND ends. */
function boundPngData(b: Uint8Array): number {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength); const idat: Uint8Array[] = []; let p = 8; let end = false;
  while (p + 12 <= b.length) {
    const len = v.getUint32(p); const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    if (p + 12 + len > b.length) throw new Error("chunk outside the file");
    if (type === "IDAT") idat.push(b.subarray(p + 8, p + 8 + len));
    p += 12 + len;
    if (type === "IEND") { end = true; break; }
  }
  if (!end || !idat.length) throw new Error("incomplete PNG");
  const w = v.getUint32(16), h = v.getUint32(20);
  const bound = 8 * w * h + 2 * (h + 8) + 64;
  inflateSync(Buffer.concat(idat), { maxOutputLength: Math.min(bound, 8 * MAX_PIXELS) }); // RangeError past the bound
  return p;
}

/** The EXIF orientation (1 to 8) of a JPEG, 1 when it has none. */
export function exifOrientation(b: Uint8Array): number {
  let p = 2;
  while (p + 4 < b.length && b[p] === 0xff) {
    const marker = b[p + 1]; const len = (b[p + 2] << 8) | b[p + 3];
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0xe1 && len > 14 && String.fromCharCode(...b.subarray(p + 4, p + 8)) === "Exif") {
      const t = p + 10; const le = b[t] === 0x49;
      const u16 = (i: number) => (le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1]);
      const u32 = (i: number) => (le ? (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0 : ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0);
      const ifd = t + u32(t + 4); if (ifd + 2 > p + 2 + len) return 1;
      const n = u16(ifd);
      for (let i = 0; i < n && ifd + 2 + i * 12 + 12 <= p + 2 + len; i++) {
        const e = ifd + 2 + i * 12;
        if (u16(e) === 0x0112) { const o = u16(e + 8); return o >= 1 && o <= 8 ? o : 1; }
      }
      return 1;
    }
    p += 2 + len;
  }
  return 1;
}
/** RGBA pixels turned as the EXIF orientation says. */
function orient(src: Uint8Array, w: number, h: number, o: number): { data: Uint8Array; w: number; h: number } {
  if (o === 1) return { data: src, w, h };
  const swap = o >= 5; const ow = swap ? h : w, oh = swap ? w : h; const out = new Uint8Array(ow * oh * 4);
  for (let oy = 0; oy < oh; oy++) for (let ox = 0; ox < ow; ox++) {
    const [sx, sy] = o === 2 ? [w - 1 - ox, oy] : o === 3 ? [w - 1 - ox, h - 1 - oy] : o === 4 ? [ox, h - 1 - oy]
      : o === 5 ? [oy, ox] : o === 6 ? [oy, h - 1 - ox] : o === 7 ? [w - 1 - oy, h - 1 - ox] : [w - 1 - oy, ox];
    const s = (sy * w + sx) * 4, d = (oy * ow + ox) * 4;
    out[d] = src[s]; out[d + 1] = src[s + 1]; out[d + 2] = src[s + 2]; out[d + 3] = src[s + 3];
  }
  return { data: out, w: ow, h: oh };
}
