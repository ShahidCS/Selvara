# EX-04: baseline entries for the CLI binary's advisories

**Status: approved by the exception owner (@ShahidCS) on 2026-12-22, as sole approver under EX-01; to be confirmed by an independent reviewer when one is appointed.** The ratings and reasons below are in `.github/vercel-cli/audit-baseline.json`. Prepared 2026-12-22. 57 advisory ids (55 High, 2 Critical) found by the binary scan of Vercel CLI 65.12.1 and not yet in `audit-baseline.json`, grouped into 11 libraries.

**How each reason was established.** The library's callers were traced in the code compiled into the binary, and its dependents in the CLI's own dependency tree. Each was then checked against what the deploy actually runs:

- On GitHub's Linux runners only (`ubuntu-latest`), the deploy runs two CLI commands.
- `vercel build` runs for a Next.js project with **no secret in its environment**.
- `vercel deploy --prebuilt` uploads the built files and is the **only step that holds the token**.
- The action creates and extracts its own archive with the system's GNU tar, not node-tar.

**Evidence limit (applies to every group).** Reachability comes from static evidence (call sites in the binary, dependency declarations) plus a runtime file trace of `vercel build`. That trace cannot see code loaded from inside the binary, so "not loaded" is not proven at runtime for any group. `vercel deploy` could not be traced, because it needs the token.

**Proposed review dates.**

| | Review by | Rule |
|---|---|---|
| Highs | 2027-02-09 | Same as the existing seven |
| Criticals | **2027-01-21** | Assessed 2026-12-22, at most 30 days. Binary only, owner approved as sole approver under EX-01, to be confirmed by an independent reviewer |

## Summary

| # | Library (versions in the binary) | Ids | Where it is used | In the deploy path? | Rating |
|---|---|---|---|---|---|
| 1 | tar 7.5.11, 7.5.22 | 25 (1 Critical) | Container builds, native-addon downloads, `vercel dev` | No | Not reachable |
| 2 | tar-fs 1.16.3, 1.16.5 | 3 | Deploy client (pack only, `--archive` not used); `vercel upgrade`, `vercel init` (extract) | Loaded by deploy, vulnerable path not used | Not reachable |
| 3 | undici 6.26.0, 7.27.2 | 7 | 6.26.0: the CLI's HTTP client; 7.27.2: Sandbox | 6.26.0 yes | Low (denial of service only) |
| 4 | follow-redirects 1.16.0 | 3 | Local proxy of `vercel dev` | No | Not reachable |
| 5 | cross-spawn 6.0.5, 7.0.6 | 4 (1 Critical) | Running build commands (execa) | Yes, on Linux | Not reachable (3 are Windows only); Low (1 ReDoS) |
| 6 | minimatch 3.0.4, 3.1.2, 5.0.1, 10.1.1 | 4 | File matching during the build | Yes | Low |
| 7 | brace-expansion 1.1.15, 2.1.1, 5.0.6 | 5 | Inside minimatch | Yes | Low |
| 8 | js-yaml 3.13.1, 4.1.x | 3 | Reading package-manager files; Python analysis | Possibly | Low |
| 9 | path-to-regexp 2.2.1, 6.1.0 | 1 | `vercel dev` static server; route compilation | 6.1.0 at build | Low |
| 10 | smol-toml 1.5.2 | 1 | Python, Rust and container builders | No | Not reachable |
| 11 | ws 8.21.0 | 1 | Sandbox | No | Not reachable |

(The total across the 11 groups is 57 unique ids.)

## Draft reasons

### 1. tar 7.5.11 and 7.5.22: 25 ids, including Critical GHSA-23HP-3JRH-7FPW

- **Ids:** GHSA-23HP-3JRH-7FPW (Critical), 8X88-C5MF-7J5W, R292-9MHP-454M, 25MM-R35J-6HGM, WPWG-R92P-FJJH, RGJP-P5J7-W36X, QV2W-FC3H-PM27, MPG7-VG3P-WC3M, MHQM-9WJ8-W7R4, JMJ2-9C5Q-VW73, HQGX-P3R3-2CFG, GVRF-JX37-RJV5, 6WWR-G865-F46R, 4PF9-5FPX-XMR6, 3WWJ-8J6R-Q339, 98V3-7XJR-FG83, FFHW-4R4Q-5CWV, 7C32-79XJ-J3JP, 72FP-85CC-G945, PH3C-P786-J4RP, XM6H-2993-3CH9, 9HMX-4F52-V64X, 5QXQ-CGM8-6J7R, 343G-5V7X-X325, 9239-V992-P74F.
- **Draft reason:**
  - **The flaws:** parse, extraction and symlink-containment flaws, and denial of service, when node-tar reads or extracts a crafted archive. The Critical is a denial of service from unlimited input: no code execution or disclosure.
  - **Where node-tar is used:** the binary ships it as plain files for @vercel/container (container builds), @mapbox/node-pre-gyp (downloading prebuilt native addons), and a private copy for @vercel/fun (local function emulation in `vercel dev`).
  - **Why it is not reached:** the project builds no container and installs no native addon, and the deploy action runs neither `vercel dev` nor any command that extracts an archive from outside. The action's own archive uses GNU tar.
  - **Rating:** not reachable. Even if reached, the inputs would be this repository's build output.
  - **The Critical:** at worst a failed job that can be re-run.

### 2. tar-fs 1.16.3 and 1.16.5: 3 ids

- **Ids:** GHSA-VJ76-C3G6-QR5V, 8CJ5-5RVV-WF4V, PQ67-2WWV-3XJX.
- **Draft reason:**
  - **The flaws:** path traversal and symlink-following when *extracting* a crafted tarball.
  - **Use in the deploy client:** tar-fs is loaded there, but it only *packs* (`createTgzFiles`), and only with `--archive=tgz`, which the action does not pass.
  - **Where it extracts:** only in `vercel upgrade` (downloading a new CLI) and `vercel init` (examples). The deploy action runs neither, and both ignore entries other than files and directories.
  - **Rating:** not reachable.

### 3. undici 6.26.0 and 7.27.2: 7 ids

- **Ids:** GHSA-RFGV-XXQX-MFG5 and XJJ6-F33Q-929C (both versions); 4CWX-7WF7-3272, VMH5-MC38-953G, HM92-R4W5-C3MJ, W293-VG96-WGC3, 4W7W-5XRC-9H26 (7.27.2 only).
- **Draft reason:**
  - **undici 6.26.0** is the CLI's HTTP client, so it is in the deploy step that holds the token. Its two advisories are both denial of service:
    - RFGV needs a WebSocket, which the deploy does not open.
    - XJJ6 needs a response with excessive content-encodings from the server. Here the server is Vercel's API over TLS, so the worst case is a failed deploy, with no disclosure.
  - **undici 7.27.2** is shipped for @vercel/sandbox (`vercel sandbox`), which the action never runs. Its TLS-bypass advisories need a SOCKS5 ProxyAgent (VMH5) or BalancedPool (W293), which the deploy does not create. Its cache advisories (4CWX, 4W7W) need undici's HTTP cache, which the deploy does not use.
  - **Rating:** Low (6.26.0, denial of service only); not reachable (7.27.2).

### 4. follow-redirects 1.16.0: 3 ids

- **Ids:** GHSA-MRWP-F3Q8-3G9P, Q3JH-WRC6-JGQ8, 8R9P-F939-6H3C.
- **Draft reason:**
  - **The flaws:** credential headers can survive a cross-origin redirect.
  - **Where it is used:** only by http-proxy, the local proxy of `vercel dev`. The deploy's requests that carry the token use the CLI's own client (undici), not follow-redirects.
  - **Rating:** not reachable.

### 5. cross-spawn 6.0.5 and 7.0.6: 4 ids, including Critical GHSA-GHV9-86VM-4V8M

- **Ids:** GHSA-GHV9-86VM-4V8M (Critical), W3GC-668G-RF8F, M6QR-M48X-3XHH, 3XGQ-45JJ-V275.
- **Draft reason:**
  - **Windows-only flaws:** GHV9, W3GC and M6QR are command or argument injection that only occur on Windows when spawning batch files or quoted commands. The deploy runs only on `ubuntu-latest`, so they are not reachable.
  - **The ReDoS (3XGQ):** it needs a crafted command string. The commands cross-spawn runs (through execa) are the build and install commands that the action writes into the project settings (`npm ci ...`, `npm run build`).
  - **Rating:** not reachable (the Critical and the two other Windows flaws); Low (3XGQ).

### 6. minimatch 3.0.4, 3.1.2, 5.0.1 and 10.1.1: 4 ids

- **Ids:** GHSA-3PPC-4F35-3M26, 7R86-CG39-JMMJ, 23C5-XMQV-RM74, F8Q6-P94X-37V3.
- **Draft reason:**
  - **The flaws:** ReDoS on crafted glob patterns.
  - **Where it is used:** by the build utilities and glob during `vercel build`, so it is reached.
  - **Where the patterns come from:** the CLI and its builders, plus this repository's own configuration (`vercel.json`, ignore files), which changes only through reviewed pull requests.
  - **Worst case:** a slow or failed build job with no secret in its environment.
  - **Rating:** Low.

### 7. brace-expansion 1.1.15, 2.1.1 and 5.0.6: 5 ids

- **Ids:** GHSA-MH99-V99M-4GVG, RGW5-RVV9-X895, 3JXR-9VMJ-R5CP, 6J4F-FJ2G-MC7P, QHR7-859C-M2P7.
- **Draft reason:**
  - **The flaws:** denial of service from crafted brace patterns.
  - **Where it is used:** only through minimatch (group 6), with the same pattern sources.
  - **Worst case:** a failed build with no secret.
  - **Rating:** Low.

### 8. js-yaml 3.13.1 and 4.1.x: 3 ids

- **Ids:** GHSA-52CP-R559-CP3M, 5P4M-2WFM-XMQJ, 2883-XCG3-V3HH.
- **Draft reason:**
  - **The flaws:** CPU denial of service on crafted YAML.
  - **Where it is used:** to read package-manager files (Yarn lockfiles through @yarnpkg/parsers, workspace files) and in Python analysis.
  - **Why the risk is low:** the project uses npm with `package-lock.json` and has no Python, and any YAML read would be this repository's own files.
  - **Rating:** Low.

### 9. path-to-regexp 2.2.1 and 6.1.0: 1 id

- **Id:** GHSA-9WV6-86V2-598J.
- **Draft reason:**
  - **The flaw:** ReDoS on crafted route patterns.
  - **2.2.1:** used by serve-handler, the static server of `vercel dev`; not run.
  - **6.1.0:** compiles route patterns during the build, from the builders and this repository's reviewed configuration. It runs at build time only, with no secret; Vercel's edge does not use it to serve traffic.
  - **Rating:** Low.

### 10. smol-toml 1.5.2: 1 id

- **Id:** GHSA-7W5X-HRQM-74C2.
- **Draft reason:**
  - **The flaw:** denial of service on malformed TOML.
  - **Where it is used:** by the Python, Rust and container builders. The project has no TOML files and uses none of those builders.
  - **Rating:** not reachable.

### 11. ws 8.21.0: 1 id

- **Id:** GHSA-37G9-W4HG-H9QR.
- **Draft reason:**
  - **The flaw:** memory exhaustion through automatic pong responses on a WebSocket.
  - **Where it is used:** by the Sandbox feature only (`vercel sandbox`); the deploy opens no WebSocket.
  - **Rating:** not reachable.

## Addition of 2026-12-31: 5 ids

**Status: approved by the exception owner (@ShahidCS) on 2026-12-31, as sole approver under EX-01; to be confirmed by an independent reviewer when one is appointed.** The binary is the one reviewed above (version 65.12.1, same sha256), so the call sites and the evidence limit are the same; no new trace was made. Review by 2027-02-09.

- **ws 8.21.0 (group 11), 4 ids:** GHSA-RX28-C24H-X234, W7P6-25GG-JPPR, 8862-65X6-997W, 25QV-J4H4-X525. Denial of service through the traffic of a WebSocket peer. The deploy opens no WebSocket. Rating: not reachable.
- **js-yaml 3.13.1 and 4.1.x (group 8), 1 id:** GHSA-2XRW-5P2Q-H55J. Uncontrolled resource consumption on crafted YAML. Any YAML read is this repository's own. Rating: Low.
- **Worst case:** a failed or slow build. `vercel build` has no secret in its environment. The CLI meets the token only in the break-glass upload (`VERCEL_UPLOAD_CLI=true`).

## How the Critical rule will be enforced in code (`check-tooling-audit.mjs`)

A Critical passes only if **all** of these hold. Otherwise it fails as today.

- Its baseline entry has `"critical": true` and `"scope": "cli-binary"`.
- The finding comes from the binary scan, never from the npm tree.
- The entry has an `assessed` date and a `review_by` date at most 30 days after it.
- The entry records the approval: "owner, sole approver under EX-01; independent confirmation pending".

## Decisions (2026-12-22)

1. Ratings approved as drafted, including that undici 6.26.0 and cross-spawn are in the deploy path and rated Low because of the kind of flaw (denial of service; Windows only).
2. The two Criticals are accepted to **2027-01-21** (30 days after assessment).
3. The binary scan blocks from the change that adds these entries.
4. Exit plan approved: take the CLI out of the step that holds the token (REST upload), to be tested in a staging deploy behind a repository variable.
