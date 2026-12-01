/* Server-only. Evidence file storage (production programme decision: real storage). Supabase Storage, a PRIVATE bucket the owner creates
   (docs/guides/SUPABASE.md section 4d), reached only by the server with the service key: files are stored under the company's id, never served
   from Selvara's own origin (downloads are short-lived signed links to the storage domain, sent as attachments), and checked before they are
   stored: an allowed extension, a size limit, and content that matches the extension (magic bytes, or valid text).
   Every company file is stored under "<company id>/..." (a uuid the session names, never the request), and links are made only for paths
   the server wrote into a company's records. The platform's own objects live under "platform/" (the signed audit checkpoints, LOG-05):
   no company path can reach it, and as a second line `link` and `remove` refuse it, so no route can hand out or delete a checkpoint. */
import { createClient } from "@supabase/supabase-js";
import { EVIDENCE_FILE_MAX, EVIDENCE_FILE_TYPES } from "@/lib/rulesWs";
import { safeFileName } from "@/lib/security";
import { upstream } from "../errors";
import { activeContent } from "../scan";

export interface FileStore {
  /** False when the bucket is not configured: uploads are refused with a clear message, nothing else breaks. */
  readonly configured: boolean;
  put(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** A signed link valid for `seconds`, served as a download named `name`. */
  link(path: string, name: string, seconds: number): Promise<string>;
  remove(paths: string[]): Promise<void>;
  /** Stores a new object; false (nothing written) when one already exists at `path`: never an overwrite. */
  create(path: string, bytes: Uint8Array, contentType: string): Promise<boolean>;
  /** The objects directly under `prefix` (name and size). */
  list(prefix: string): Promise<{ name: string; bytes: number }[]>;
  /** An object's bytes, or null when there is none. */
  read(path: string): Promise<Uint8Array | null>;
}

/** The platform's own prefix: never linked or removed by a route (see the header). */
export const PLATFORM_PREFIX = "platform/";
const platformPath = (p: string) => String(p).replace(/^\/+/, "").startsWith(PLATFORM_PREFIX);
const refusePlatform = (paths: string[]) => { if (paths.some(platformPath)) throw new Error("platform objects are not linked or removed by the application"); };

export class SupabaseFileStore implements FileStore {
  readonly configured: boolean;
  constructor(private env: { url: string; serviceKey: string }, private bucket: string | undefined) { this.configured = !!bucket; }
  private client() { return createClient(this.env.url, this.env.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } }).storage.from(String(this.bucket)); }
  async put(path: string, bytes: Uint8Array, contentType: string) {
    const { error } = await this.client().upload(path, bytes, { contentType, upsert: false, cacheControl: "no-store" });
    if (error) throw upstream("storage.upload", error);
  }
  async link(path: string, name: string, seconds: number) {
    refusePlatform([path]);
    const { data, error } = await this.client().createSignedUrl(path, seconds, { download: name });
    if (error || !data?.signedUrl) throw upstream("storage.sign", error ?? {});
    return data.signedUrl;
  }
  async remove(paths: string[]) { if (!paths.length) return; refusePlatform(paths); const { error } = await this.client().remove(paths); if (error) throw upstream("storage.remove", error); }
  async create(path: string, bytes: Uint8Array, contentType: string) {
    const { error } = await this.client().upload(path, bytes, { contentType, upsert: false, cacheControl: "no-store" });
    if (!error) return true;
    const e = error as { statusCode?: unknown; status?: unknown; message?: unknown };
    if (String(e.statusCode) === "409" || e.status === 409 || /already exists|duplicate/i.test(String(e.message ?? ""))) return false;
    throw upstream("storage.upload", error);
  }
  async list(prefix: string) {
    const out: { name: string; bytes: number }[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await this.client().list(prefix, { limit: 1000, offset, sortBy: { column: "name", order: "desc" } });
      if (error) throw upstream("storage.list", error);
      for (const f of data ?? []) if (f.id) out.push({ name: f.name, bytes: Number((f.metadata as { size?: unknown } | null)?.size ?? 0) }); // folders have no id
      if ((data ?? []).length < 1000) return out;
    }
  }
  async read(path: string) {
    const { data, error } = await this.client().download(path);
    if (error) { const e = error as { statusCode?: unknown; status?: unknown; message?: unknown }; if (String(e.statusCode) === "404" || e.status === 404 || /not.?found/i.test(String(e.message ?? ""))) return null; throw upstream("storage.download", error); }
    return new Uint8Array(await data.arrayBuffer());
  }
}

export class MemoryFileStore implements FileStore {
  readonly configured = true;
  files = new Map<string, { bytes: Uint8Array; type: string }>();
  async put(path: string, bytes: Uint8Array, type: string) { if (this.files.has(path)) throw new Error("exists"); this.files.set(path, { bytes, type }); }
  async link(path: string, name: string, seconds: number) { refusePlatform([path]); return `https://storage.example.test/${encodeURIComponent(path)}?download=${encodeURIComponent(name)}&expires=${seconds}`; }
  async remove(paths: string[]) { refusePlatform(paths); for (const p of paths) this.files.delete(p); }
  async create(path: string, bytes: Uint8Array, type: string) { if (this.files.has(path)) return false; this.files.set(path, { bytes, type }); return true; }
  async list(prefix: string) { const pre = prefix.replace(/\/?$/, "/"); return [...this.files].filter(([p]) => p.startsWith(pre) && !p.slice(pre.length).includes("/")).map(([p, f]) => ({ name: p.slice(pre.length), bytes: f.bytes.length })); }
  async read(path: string) { return this.files.get(path)?.bytes ?? null; }
}

const starts = (b: Uint8Array, sig: number[]) => sig.every((x, i) => b[i] === x);
const ZIP = [0x50, 0x4b, 0x03, 0x04];
/** Why this file may not be stored, or null with its safe name, extension and content type. */
export function checkFile(name: unknown, bytes: Uint8Array): { error: string; threat?: string } | { name: string; ext: string; type: string } {
  const safe = safeFileName(name, "");
  const ext = (safe.includes(".") ? safe.split(".").pop() || "" : "").toLowerCase();
  const type = EVIDENCE_FILE_TYPES[ext];
  if (!safe) return { error: "File name is required." };
  if (!type) return { error: `File type “.${ext || "?"}” is not allowed. Allowed: ${Object.keys(EVIDENCE_FILE_TYPES).join(", ")}.` };
  if (!bytes.length) return { error: "File is empty." };
  if (bytes.length > EVIDENCE_FILE_MAX) return { error: `File is too large (max ${EVIDENCE_FILE_MAX / 1024 / 1024} MB).` };
  const okContent = ext === "pdf" ? starts(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])
    : ext === "png" ? starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    : ext === "jpg" || ext === "jpeg" ? starts(bytes, [0xff, 0xd8, 0xff])
    : ext === "docx" || ext === "xlsx" ? starts(bytes, ZIP)
    : isText(bytes);
  if (!okContent) return { error: `The file's content is not a valid .${ext} file.` };
  // SEC-18 phase A: active content (scan.ts). The refusal names the reason so the person can fix the file.
  const threat = activeContent(ext, bytes);
  if (threat) return { error: `This file was refused because ${threat}. Fix the file, or save a clean copy (for example as PDF), and upload it again.`, threat };
  return { name: safe, ext, type };
}
function isText(b: Uint8Array): boolean {
  if (b.includes(0)) return false;
  try { new TextDecoder("utf-8", { fatal: true }).decode(b); return true; } catch { return false; }
}
