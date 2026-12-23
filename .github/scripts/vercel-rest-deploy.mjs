#!/usr/bin/env node
// Deploys a prebuilt Vercel output through the REST API, without the Vercel CLI (EX-04 exit plan, option B).
//
//   node vercel-rest-deploy.mjs files  <root>   NUL-separated list of every file the deployment needs, for tar
//   node vercel-rest-deploy.mjs deploy <root>   uploads them and creates the deployment; prints its https URL
//
// <root> holds `.vercel/output` (from `vercel build`) and, at their repository paths, the files that the output's
// functions reference through `filePathMap` in `.vc-config.json` (Next.js server code, node_modules). The CLI reads
// those from the working copy at deploy time, so they are NOT in a `.vercel/output` archive; here they are listed
// so that the attested archive holds them and the deploy reads only from that archive. `front-end/vercel.json` is
// in the archive too: its settings (region, crons) are sent with the deployment, as the CLI sends them.
//
// The request mirrors `vercel deploy --prebuilt` 65.12.1 (captured against a local mock API with a synthetic token):
// POST /v13/deployments?prebuilt=1 with the file list (sha1, size, mode); the API answers `missing_files` with the
// hashes it lacks; those are uploaded to /v2/files and the request is repeated. Unlike the CLI it does not send git
// metadata (commit author, message, branch) or an agent identifier: Vercel does not need them to serve the site.
//
// Environment for deploy: VERCEL_TOKEN (secret, only ever sent in the Authorization header to the API host),
// VERCEL_ORG_ID, VERCEL_PROJECT_ID, VERCEL_ENV (preview|production), META_* (optional, deployment metadata).
// VERCEL_REST_API overrides the API host for local tests only, and only with http://127.0.0.1:<port>.
// Fails closed: a symlink, a path outside <root>, a missing file or an API error stops the deploy. For production it
// also waits until Vercel has assigned the production domains, and fails if it reports an alias error.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const [mode, rootArg] = process.argv.slice(2);
if (!/^(files|deploy)$/.test(mode ?? "") || !rootArg) die("usage: vercel-rest-deploy.mjs files|deploy <root>");
const root = path.resolve(rootArg);
const OUTPUT = ".vercel/output";
const CONFIG = "front-end/vercel.json";

function die(msg) { console.error(`vercel-rest-deploy: ${msg}`); process.exit(1); }

/** A regular file inside root, given as a relative POSIX path; anything else stops the deploy. */
function checkFile(rel) {
  if (typeof rel !== "string" || rel === "" || path.posix.isAbsolute(rel) || rel.includes("\\") || rel.includes("\0")) die(`invalid path: ${JSON.stringify(rel)}`);
  const norm = path.posix.normalize(rel);
  if (norm !== rel || norm.startsWith("../") || norm === ".." || norm.split("/").includes(".git")) die(`path not allowed: ${rel}`);
  const abs = path.join(root, norm);
  if (!abs.startsWith(root + path.sep)) die(`path outside the root: ${rel}`);
  let st; try { st = lstatSync(abs); } catch { die(`missing file: ${rel}`); }
  if (!st.isFile()) die(`not a regular file (symlinks are refused): ${rel}`);
  return { rel: norm, abs, st };
}

function walk(dirRel, out) {
  for (const e of readdirSync(path.join(root, dirRel), { withFileTypes: true })) {
    const rel = `${dirRel}/${e.name}`;
    if (e.isDirectory()) walk(rel, out);
    else out.push(checkFile(rel));
  }
}

function collect() {
  const files = [];
  walk(OUTPUT, files);
  const seen = new Set(files.map((f) => f.rel));
  for (const f of [...files]) {
    if (path.posix.basename(f.rel) !== ".vc-config.json") continue;
    const map = JSON.parse(readFileSync(f.abs, "utf8")).filePathMap ?? {};
    for (const src of Object.values(map)) {
      if (seen.has(src)) continue;
      seen.add(src);
      files.push(checkFile(src));
    }
  }
  return files.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

const files = collect();
if (mode === "files") {
  process.stdout.write([...files.map((f) => f.rel), checkFile(CONFIG).rel].join("\0") + "\0");
  process.exit(0);
}

// ---- deploy ----
const env = process.env;
const token = env.VERCEL_TOKEN ?? "";
if (!/^[A-Za-z0-9_-]{8,}$/.test(token)) die("VERCEL_TOKEN is missing or malformed");
const teamId = env.VERCEL_ORG_ID ?? "", projectId = env.VERCEL_PROJECT_ID ?? "";
if (!/^[A-Za-z0-9_-]+$/.test(teamId) || !/^prj_[A-Za-z0-9]+$/.test(projectId)) die("VERCEL_ORG_ID / VERCEL_PROJECT_ID are invalid");
if (!/^(preview|production)$/.test(env.VERCEL_ENV ?? "")) die("VERCEL_ENV must be preview or production");
const API = env.VERCEL_REST_API ?? "https://api.vercel.com";
if (API !== "https://api.vercel.com" && !/^http:\/\/127\.0\.0\.1:\d+$/.test(API)) die("VERCEL_REST_API may only point at a local test server");

const q = (extra = {}) => "?" + new URLSearchParams({ teamId, ...extra }).toString();
async function api(method, p, { json, body, headers = {}, okStatuses = [] } = {}) {
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(API + p, {
        method, redirect: "error", signal: AbortSignal.timeout(120_000),
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(json ? { "Content-Type": "application/json" } : {}), ...headers },
        body: json ? JSON.stringify(json) : body,
      });
    } catch (e) {
      if (attempt < 4) { await sleep(2 ** attempt * 1000); continue; }
      die(`${method} ${p.split("?")[0]}: ${e.name}`);
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 4) { await sleep(2 ** attempt * 1000); continue; }
    const data = await res.json().catch(() => ({}));
    if (res.ok || okStatuses.includes(res.status)) return { status: res.status, data };
    die(`${method} ${p.split("?")[0]} answered ${res.status}: ${data?.error?.code ?? ""} ${data?.error?.message ?? ""}`.trim());
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const byHash = new Map();
const list = files.map((f) => {
  const buf = readFileSync(f.abs);
  const sha = createHash("sha1").update(buf).digest("hex");
  byHash.set(sha, f.abs);
  return { file: f.rel, sha, size: buf.length, mode: f.st.mode };
});

const { data: project } = await api("GET", `/v9/projects/${projectId}${q()}`);
if (project.id !== projectId || typeof project.name !== "string") die("the project lookup did not return this project");

const config = JSON.parse(readFileSync(checkFile(CONFIG).abs, "utf8"));
delete config.$schema;
const meta = Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith("META_")).map(([k, v]) => [k.slice(5), String(v)]));
const request = {
  ...config, env: {}, build: { env: {} },
  name: project.name, project: projectId, meta,
  ...(env.VERCEL_ENV === "production" ? { target: "production" } : {}),
  projectSettings: {
    sourceFilesOutsideRootDirectory: true, rootDirectory: "front-end",
    framework: config.framework, buildCommand: config.buildCommand, installCommand: config.installCommand,
  },
  version: 2, files: list,
};

let deployment;
for (let round = 1; round <= 3 && !deployment; round++) {
  const { status, data } = await api("POST", `/v13/deployments${q({ skipAutoDetectionConfirmation: "1", prebuilt: "1" })}`, { json: request, okStatuses: [400] });
  if (status !== 400) { deployment = data; break; }
  if (data?.error?.code !== "missing_files" || !Array.isArray(data.error.missing)) die(`deployment refused: ${data?.error?.code ?? ""} ${data?.error?.message ?? ""}`.trim());
  const missing = data.error.missing;
  console.error(`Uploading ${missing.length} of ${list.length} files (round ${round})`);
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < missing.length) {
      const sha = missing[next++];
      const abs = byHash.get(sha);
      if (!abs) die(`the API asked for a file that is not in the deployment: ${sha}`);
      const buf = readFileSync(abs);
      await api("POST", `/v2/files${q()}`, { body: buf, headers: { "Content-Type": "application/octet-stream", "Content-Length": String(buf.length), "x-now-digest": sha, "x-now-size": String(buf.length) } });
    }
  }));
}
if (!deployment?.id || !/^dpl_[A-Za-z0-9]+$/.test(deployment.id)) die("the deployment was not created");

const deadline = Date.now() + 15 * 60_000;
let state = deployment.readyState;
while (!/^(READY|ERROR|CANCELED)$/.test(state ?? "")) {
  if (Date.now() > deadline) die(`deployment ${deployment.id} not ready after 15 minutes`);
  await sleep(5000);
  ({ data: deployment } = await api("GET", `/v13/deployments/${deployment.id}${q()}`));
  state = deployment.readyState;
}
if (state !== "READY") die(`deployment ${deployment.id} ended ${state}: ${deployment.errorCode ?? ""} ${deployment.errorMessage ?? ""}`.trim());
// Production: Vercel assigns the project's production domains after READY (as `vercel deploy --prod` waits for).
while (env.VERCEL_ENV === "production" && !deployment.aliasAssigned) {
  if (deployment.aliasError) die(`deployment ${deployment.id}: production domains not assigned: ${deployment.aliasError.code ?? ""}`.trim());
  if (Date.now() > deadline) die(`deployment ${deployment.id}: production domains not assigned after 15 minutes`);
  await sleep(5000);
  ({ data: deployment } = await api("GET", `/v13/deployments/${deployment.id}${q()}`));
}
if (!/^[A-Za-z0-9.-]+$/.test(deployment.url ?? "")) die("unexpected deployment URL");
console.error(`Deployed ${list.length} files as ${deployment.id}`);
process.stdout.write(`https://${deployment.url}\n`);
