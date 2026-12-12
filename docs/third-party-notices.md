# KubeDeck third-party notices

KubeDeck is licensed under the Apache License, Version 2.0. See `LICENSE` and
`NOTICE` in the repository root.

This document lists the third-party components redistributed inside a packaged
KubeDeck build. Development-only tooling — TypeScript, Vite, Biome,
electron-builder, test helpers and type definitions — is not redistributed and
is therefore not listed here.

The versions below were verified against the committed `package-lock.json` for
KubeDeck 3.0.0. Update this document whenever a production dependency is
added, removed or upgraded.

## Runtime platform

| Component | Version | License |
|---|---|---|
| Electron | 43.8.3 | MIT |
| Go runtime and standard library | 1.26.4 (release builds) | BSD-3-Clause |

Electron itself bundles Chromium and Node.js. Their license texts are shipped
inside the packaged application in `LICENSE.electron.txt` and
`LICENSES.chromium.html`, as produced by electron-builder. KubeDeck does not
modify those files. The Go license is included as
`cluster-go/GO-LICENSE.txt` alongside the helper.

The helper uses Kubernetes client-go, api and apimachinery v0.35.12 (Apache-2.0).
The full Go module list is recorded in `apps/cluster-go/go.mod`.

The helper also includes Gorilla WebSocket v1.5.4-0.20250319132907-e064f32e3674
(BSD-2-Clause), moby/spdystream v0.5.1 (Apache-2.0) and go-flowrate
v0.0.0-20140419014527-cca7078d478f (BSD-3-Clause). Their licenses are
included in `cluster-go/STREAM-LICENSES.txt`.

## Direct production dependencies

| Component | Version | License |
|---|---|---|
| `diff` | 9.0.0 | BSD-3-Clause |
| `electron-updater` | 6.8.12 | MIT |
| `node-pty` | 1.1.0 | MIT |
| `ssh2` | 1.17.0 | MIT |
| `ws` | 8.23.1 | MIT |
| `yaml` | 2.8.4 | ISC |

## Transitive production dependencies

| Component | Version | License | Required by |
|---|---|---|---|
| `argparse` | 2.0.1 | Python-2.0 | `js-yaml` |
| `asn1` | 0.2.6 | MIT | `ssh2` |
| `bcrypt-pbkdf` | 1.0.2 | BSD-3-Clause | `ssh2` |
| `buildcheck` | 0.0.7 | MIT | `cpu-features` |
| `builder-util-runtime` | 9.7.1 | MIT | `electron-updater` |
| `cpu-features` | 0.0.10 | MIT | `ssh2` |
| `debug` | 4.4.3 | MIT | `builder-util-runtime` |
| `fs-extra` | 10.1.0 | MIT | `electron-updater` |
| `graceful-fs` | 4.2.11 | ISC | `fs-extra`, `jsonfile` |
| `js-yaml` | 4.3.2 | MIT | `electron-updater` |
| `jsonfile` | 6.2.1 | MIT | `fs-extra` |
| `lazy-val` | 1.0.5 | MIT | `electron-updater` |
| `lodash.escaperegexp` | 4.1.2 | MIT | `electron-updater` |
| `lodash.isequal` | 4.5.0 | MIT | `electron-updater` |
| `ms` | 2.1.3 | MIT | `debug` |
| `nan` | 2.27.0 | MIT | `ssh2`, `cpu-features` |
| `node-addon-api` | 7.1.1 | MIT | `node-pty` |
| `safer-buffer` | 2.1.2 | MIT | `asn1` |
| `sax` | 1.6.0 | BlueOak-1.0.0 | `builder-util-runtime` |
| `semver` | 7.7.4 | ISC | `electron-updater` |
| `tiny-typed-emitter` | 2.1.0 | MIT | `electron-updater` |
| `tweetnacl` | 0.14.5 | Unlicense | `bcrypt-pbkdf` |
| `universalify` | 2.0.1 | MIT | `fs-extra`, `jsonfile` |

## Renderer dependencies

These packages are bundled into the renderer output by Vite rather than shipped
as separate `node_modules` entries. The CodeMirror and Lezer entries below
include the transitive packages the editor pulls in, because they are bundled
and redistributed the same way its direct packages are.

| Component | Version | License |
|---|---|---|
| `@codemirror/commands` | 6.11.0 | MIT |
| `@codemirror/lang-yaml` | 6.1.3 | MIT |
| `@codemirror/language` | 6.12.4 | MIT |
| `@codemirror/state` | 6.7.1 | MIT |
| `@codemirror/view` | 6.43.9 | MIT |
| `@lezer/common` | 1.5.2 | MIT |
| `@lezer/highlight` | 1.2.3 | MIT |
| `@lezer/lr` | 1.4.10 | MIT |
| `@lezer/yaml` | 1.0.4 | MIT |
| `@marijn/find-cluster-break` | 1.0.4 | MIT |
| `crelt` | 1.0.7 | MIT |
| `style-mod` | 4.1.3 | MIT |
| `w3c-keyname` | 2.2.8 | MIT |
| `@xterm/addon-fit` | 0.11.0 | MIT |
| `@xterm/xterm` | 6.0.0 | MIT |
| `lucide-react` | 0.468.0 | ISC |
| `react` | 18.3.1 | MIT |
| `react-dom` | 18.3.1 | MIT |

## Not redistributed

- **`kubectl`.** KubeDeck does not bundle `kubectl`. It executes the binary
  already installed on the user's system and distributes no part of it. The
  release gate asserts that no `kubectl` binary is present in the payload.
- **Kubernetes.** KubeDeck is not affiliated with, endorsed by or sponsored by
  the Cloud Native Computing Foundation or The Linux Foundation. Kubernetes is
  a registered trademark of The Linux Foundation and is used here only to
  describe compatibility.
