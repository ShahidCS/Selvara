/* Attachments in the browser (WS2, phase 1b): every file is fetched from Selvara's own file endpoints, never from a storage address. The
   server checks who may view or download each time and audits it when it serves the bytes; nothing here decides anything.
   - member surfaces: /files/<surface>/<record>/<file>/<as>; the public Trust Center: /trust-public/<code>/files/<id>/<as>; the vendor
     contact: /vendor-portal/files/<question>/<as>; `as` is view (inline bytes: PDF, pictures), preview (JSON: email, CSV, TXT) or download.
   - A download is fetched, then saved from memory under the file's own name, so a refusal is shown as a message instead of a broken page. */
import type { FileAs, FilePreview } from "@/lib/fileAccess";
import { API_BASE, ApiError, apiFetch, netFetch, UPLOAD_TIMEOUT_MS } from "./http";

const enc = encodeURIComponent;
/** The server path of a file, without the answer kind. */
export const memberFile = (surface: "evidence" | "kb" | "trust" | "vendor-q" | "evidence-request", record: string, file: string) => `/files/${surface}/${enc(record)}/${enc(file)}`;
export const publicTrustFile = (code: string, id: string) => `/trust-public/${enc(code)}/files/${enc(id)}`;
export const vendorPortalFile = (question: string) => `/vendor-portal/files/${enc(question)}`;

/** The file's bytes (view or download), or the server's refusal as an ApiError with its message. */
export async function fetchFile(base: string, as: Exclude<FileAs, "preview">): Promise<Blob> {
  const res = await netFetch(`${API_BASE}${base}/${as}`, { method: "GET", credentials: "include" }, UPLOAD_TIMEOUT_MS);
  if (!res.ok) { let m = `${res.status} ${res.statusText}`; try { const j = await res.json(); if (j && typeof j.error === "string") m = j.error; } catch { /* not JSON */ } throw new ApiError(res.status, m); }
  return res.blob();
}
/** The JSON preview of an email, CSV or text file. */
export const fetchPreview = (base: string) => apiFetch<FilePreview>(`${base}/preview`);

/** Saves bytes the browser already holds under `name` (a link with the download attribute, released after use). */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = name; a.rel = "noopener"; a.style.display = "none";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
/** Downloads a file from the server (audited there when served) and saves it under its own name. */
export async function downloadFile(base: string, name: string) { saveBlob(await fetchFile(base, "download"), name); }
