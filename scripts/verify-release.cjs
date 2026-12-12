#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const args = process.argv.slice(2);

// Where releases are published. electron-builder writes the update metadata
// against this, the application offers this release page to the builds that
// cannot replace themselves, and the release workflow uploads here - three
// files that have to agree, so the value lives in one.
const GITHUB_OWNER = "maksimvpronin-byte";
const GITHUB_REPO = "kubedeck";

// What electron-updater fetches to learn a new version exists. A release
// without these is a release nobody is ever offered, and that is worth failing
// the build over rather than hearing about from a user who never got it.
const UPDATE_METADATA = { windows: "latest.yml", mac: "latest-mac.yml", linux: "latest-linux.yml" };

function argument(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : "";
}

function read(relativePath) {
  const target = path.join(root, relativePath);
  if (!fs.existsSync(target)) throw new Error(`Required file is missing: ${relativePath}`);
  return fs.readFileSync(target, "utf8").replace(/^\uFEFF/, "");
}

function readJson(relativePath) {
  return JSON.parse(read(relativePath));
}

function ok(message) {
  process.stdout.write(`[OK] ${message}\n`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertNoPattern(relativePath, patterns, description) {
  const text = read(relativePath);
  for (const pattern of patterns) {
    if (pattern.test(text)) throw new Error(`${description}. Pattern ${pattern} found in ${relativePath}`);
  }
}

function walk(directory) {
  if (!fs.existsSync(directory)) return [];
  const result = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...walk(target));
    else result.push(target);
  }
  return result;
}

function verifyVersions() {
  const rootPackage = readJson("package.json");
  const desktopPackage = readJson("apps/desktop/package.json");
  const sharedPackage = readJson("packages/shared-types/package.json");
  const lock = readJson("package-lock.json");
  const version = rootPackage.version;
  const versions = [
    desktopPackage.version,
    sharedPackage.version,
    lock.version,
    lock.packages?.[""]?.version,
    lock.packages?.["apps/desktop"]?.version,
    lock.packages?.["packages/shared-types"]?.version,
  ];
  assert(
    versions.every((candidate) => candidate === version),
    `Version mismatch: expected ${version}; found ${versions.join(", ")}`,
  );
  assert(desktopPackage.dependencies?.["@kubedeck/shared-types"] === version, `Desktop shared-types dependency must match release version ${version}`);
  assert(
    rootPackage.scripts?.verify ===
      "npm run lint && npm run lint:css && npm run format:check && npm run test:renderer && npm run typecheck && npm run build && npm --workspace apps/desktop run test:gateway",
    "Root verify gate changed unexpectedly",
  );
  assert(/--test-concurrency=1/.test(desktopPackage.scripts?.["test:gateway"] ?? ""), "Gateway tests must remain deterministic");
  ok(`Version consistency: ${version}`);
  return { version, rootPackage, desktopPackage };
}

function verifyNodeOnly(contract, desktopPackage) {
  for (const forbidden of ["apps/backend", "apps/desktop/src/main/backend/legacyProxy.ts", "apps/desktop/src/main/backend/legacyControl.ts"]) {
    assert(!fs.existsSync(path.join(root, forbidden)), `Forbidden legacy path exists: ${forbidden}`);
  }
  const legacyPatterns = [
    /startBackend/,
    /waitForBackendReady/,
    /kubedeck_backend/,
    /KUBEDECK_BACKEND_PORT/,
    /legacyBackendUrl/,
    /legacyProcessId/,
    /legacyProxy/,
    /proxyHttpRequest/,
    /proxyWebSocketUpgrade/,
    /invalidateLegacyResourceCache/,
    /clearLegacyResourceCache/,
    /backend\.pid/,
    /resources[\\/]backend/,
  ];
  for (const file of [
    "apps/desktop/src/main/main.ts",
    "apps/desktop/src/main/backend/gateway.ts",
    "apps/desktop/src/main/backend/routes/migrationStatus.ts",
    "apps/desktop/src/main/backend/routes/clusters.ts",
    "apps/desktop/src/main/backend/routes/yaml.ts",
  ])
    assertNoPattern(file, legacyPatterns, "Legacy runtime code is forbidden");

  assert(/buildClusterHelper\(/.test(read("apps/desktop/scripts/electron-after-pack.cjs")), "Packaging must build the Go helper");
  assert(/cluster-helper\.integration/.test(desktopPackage.scripts?.["test:gateway"] ?? ""), "Gateway suite must exercise Go");
  const ownership = read("apps/desktop/src/main/backend/routeOwnership.ts");
  const nodeRoutes = (ownership.match(/owner\s*:\s*["']node["']/g) ?? []).length;
  const pythonRoutes = (ownership.match(/owner\s*:\s*["']python["']/g) ?? []).length;
  assert(
    nodeRoutes === contract.nodeRoutes && pythonRoutes === contract.pythonRoutes,
    `Route ownership mismatch: Node=${nodeRoutes}, Python=${pythonRoutes}; expected ${contract.nodeRoutes}/${contract.pythonRoutes}`,
  );
  assert(/node-only-runtime\.contract\.test\.cjs/.test(desktopPackage.scripts?.["test:gateway"] ?? ""), "Gateway suite is missing node-only runtime contract");
  assertNoPattern(
    "scripts/build-portable-windows.ps1",
    [/PyInstaller/, /pip\s+install/, /requirements\.txt/, /apps[\\/]backend/, /\.build-venv/, /\bpy\s+-3\b/],
    "Windows builder must exclude Python",
  );
  assertNoPattern("apps/desktop/electron-builder.yml", [/build[\\/]backend/, /to\s*:\s*backend/], "electron-builder must not bundle Python backend");
  const builder = read("scripts/build-portable-windows.ps1");
  const macBuilder = read("scripts/build-macos.sh");
  const electronBuilder = read("apps/desktop/electron-builder.yml");
  assert(/electron-rebuild/.test(builder) && /node-pty/.test(builder), "Windows builder must rebuild node-pty");
  assert(/node_modules\/node-pty/.test(electronBuilder) && /afterPack/.test(electronBuilder), "electron-builder must unpack and repair node-pty");
  assert(/spawn-helper/.test(macBuilder) && /chmod 755/.test(macBuilder), "macOS builder must repair spawn-helper permissions");
  ok(`Node-only ownership of public routes: Node ${nodeRoutes} / Python ${pythonRoutes}`);
}

function verifyDocuments(contract, version) {
  for (const template of contract.requiredDocuments) {
    const relativePath = template.replace("{version}", version);
    const content = read(relativePath);
    assert(content.includes(version), `${relativePath} does not mention ${version}`);
  }
  for (const relativePath of ["README.md", "README.ru.md"]) {
    const content = read(relativePath);
    assert(content.includes(`docs/releases/RELEASE_NOTES_${version}.md`), `${relativePath} has a stale release-notes link`);
    assert(content.includes(`docs/releases/REGRESSION_CHECKLIST_${version}.md`), `${relativePath} has a stale regression-checklist link`);
  }
  const helpPanel = read("apps/desktop/src/renderer/components/HelpPanel.tsx");
  assert(/getDesktopInfo\(\)/.test(helpPanel) && /appVersion/.test(helpPanel), "Help must read the packaged application version");
  assert(!/<dd>\d+\.\d+\.\d+<\/dd>/.test(helpPanel), "Help must not contain a hardcoded application version");
  ok("Release documents are present and versioned");
}

function verifyLicensing() {
  const license = read("LICENSE");
  assert(/^\s*Apache License\s*$/m.test(license), "LICENSE must contain the Apache License text");
  assert(/Version 2\.0, January 2004/.test(license), "LICENSE must be Apache License 2.0");
  assert(/END OF TERMS AND CONDITIONS/.test(license), "LICENSE must contain the full Apache License text");

  const notice = read("NOTICE");
  assert(/Copyright \d{4}/.test(notice), "NOTICE must declare a copyright year and holder");
  assert(/Trademarks/.test(notice), "NOTICE must reserve the KubeDeck name and icons");

  for (const relativePath of ["package.json", "apps/desktop/package.json", "packages/shared-types/package.json"]) {
    assert(readJson(relativePath).license === "Apache-2.0", `${relativePath} must declare the Apache-2.0 license`);
  }

  const notices = read("docs/third-party-notices.md");
  const desktopPackage = readJson("apps/desktop/package.json");
  for (const name of Object.keys(desktopPackage.dependencies ?? {})) {
    if (name.startsWith("@kubedeck/")) continue;
    assert(notices.includes(`\`${name}\``), `docs/third-party-notices.md is missing production dependency ${name}`);
  }

  for (const relativePath of ["README.md", "README.ru.md"]) {
    assert(read(relativePath).includes("(./LICENSE)"), `${relativePath} must link to LICENSE`);
  }
  ok("Licensing: Apache-2.0, NOTICE and third-party notices");
}

function verifyArtifactVersioning(version) {
  const builder = read("apps/desktop/electron-builder.yml");
  assert(builder.includes("artifactName: ${productName}-${version}-${arch}.${ext}"), "macOS artifact name must use the package version");
  assert(builder.includes("artifactName: ${productName}-Portable-${version}-${arch}.${ext}"), "Windows portable artifact name must use the package version");
  assert(builder.includes("artifactName: ${productName}-Setup-${version}-${arch}.${ext}"), "Windows installer artifact name must use the package version");
  assert(/^msi:\s*\n\s+artifactName: \$\{productName\}-Setup-\$\{version\}-\$\{arch\}\.\$\{ext\}$/m.test(builder), "Windows MSI artifact name must use the package version");
  assert(/^appImage:\s*$/m.test(builder) && /^linux:\s*$/m.test(builder), "electron-builder must define a Linux AppImage target");
  // An artifact name is also a URL. electron-builder writes the name into
  // latest*.yml, which is what the updater fetches, while GitHub turns spaces
  // in an uploaded file name into dots - so a name with a space in it is one
  // the updater asks for and never finds, and a failed update shows nothing.
  for (const match of builder.matchAll(/^\s*artifactName:\s*(.+)$/gm)) {
    const name = match[1].trim();
    assert(!/\s/.test(name), `Artifact name must not contain spaces, because it becomes a URL: ${name}`);
  }
  ok(`Cross-platform artifact versioning: ${version}`);
}

function verifyAutoUpdate(desktopPackage) {
  assert(desktopPackage.dependencies?.["electron-updater"], "electron-updater must ship with the application, not merely be a development dependency");

  const builder = read("apps/desktop/electron-builder.yml");
  assert(/^publish:$/m.test(builder), "electron-builder must declare where releases are published, or it writes no update metadata at all");
  assert(/^\s+provider: github$/m.test(builder), "Releases are published to GitHub");
  assert(new RegExp(`^\\s+owner: ${GITHUB_OWNER}$`, "m").test(builder), `electron-builder must publish to ${GITHUB_OWNER}`);
  assert(new RegExp(`^\\s+repo: ${GITHUB_REPO}$`, "m").test(builder), `electron-builder must publish to ${GITHUB_REPO}`);

  // Nothing uploads from a packaging run. The release is assembled by one job
  // at the end of the workflow, because electron-builder looks a release up by
  // tag, a draft has no published tag, and every publish that asks is therefore
  // told there is none and creates one of its own.
  for (const script of ["dist:win", "dist:win:msi", "dist:mac", "dist:linux"]) {
    assert(/--publish never/.test(desktopPackage.scripts?.[script] ?? ""), `${script} must not publish for itself`);
  }

  const updates = read("apps/desktop/src/main/updates.ts");
  assert(updates.includes(`https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`), "the release page the application offers must be the repository it publishes to");
  assert(/autoUpdater\.autoDownload = false/.test(updates), "an update must not download itself unasked");

  const main = read("apps/desktop/src/main/main.ts");
  for (const channel of ["kubedeck:getUpdateState", "kubedeck:checkForUpdates", "kubedeck:downloadUpdate", "kubedeck:installUpdate", "kubedeck:openReleases"]) {
    assert(main.includes(channel), `Main process must handle ${channel}`);
  }
  ok("Auto-update: publishes to GitHub, downloads nothing unasked");
}

function verifyLineEndingPolicy() {
  const attributes = read(".gitattributes");
  assert(/^\* text=auto eol=lf$/m.test(attributes), "Source files must use LF on every platform");
  for (const extension of ["bat", "cmd", "ps1"]) {
    assert(new RegExp(`^\\*\\.${extension} text eol=crlf$`, "m").test(attributes), `*.${extension} must use CRLF`);
  }
  assert(/^\*\.sh text eol=lf$/m.test(attributes), "Shell scripts must use LF");
  ok("Cross-platform line-ending policy");
}

// Run from the release workflow with the tag that triggered it. electron-updater
// compares against the version baked into the application, not against the tag,
// so a tag that disagrees publishes a release nobody is ever offered - and it is
// cheaper to fail here than after three runners have spent half an hour.
function verifyTag(version) {
  const tag = argument("--tag");
  if (!tag) return;
  assert(tag === `v${version}`, `Tag ${tag} does not match the packaged version ${version}. Bump one to match the other.`);
  ok(`Tag matches the packaged version: ${tag}`);
}

function verifyMacSignature(appBundle, signed) {
  const verification = spawnSync("codesign", ["--verify", "--deep", "--strict", appBundle], { encoding: "utf8" });
  assert(verification.status === 0, `Invalid macOS app signature: ${verification.stderr || verification.error}`);
  if (!signed) return;
  const result = spawnSync("codesign", ["-dv", "--verbose=4", appBundle], { encoding: "utf8" });
  assert(result.status === 0, `codesign could not inspect ${appBundle}: ${result.stderr || result.error}`);
  const info = `${result.stdout}${result.stderr}`;
  assert(/Authority=Developer ID Application/.test(info), `macOS app is not signed with a Developer ID Application identity: ${appBundle}`);
  assert(!/adhoc/i.test(info), `macOS app is only ad-hoc signed: ${appBundle}`);
}

function verifyClusterHelper(resources, artifact) {
  const name = artifact === "windows" ? "kubedeck-cluster.exe" : "kubedeck-cluster";
  const binary = path.join(resources, "cluster-go", name);
  assert(fs.existsSync(binary) && fs.statSync(binary).isFile(), `Packaged Go helper is missing: ${binary}`);
  assert(fs.existsSync(path.join(resources, "cluster-go", "GO-LICENSE.txt")), `Go license is missing next to ${binary}`);
  assert(fs.existsSync(path.join(resources, "cluster-go", "STREAM-LICENSES.txt")), `Stream licenses missing next to ${binary}`);
  const data = fs.readFileSync(binary);
  assert(data.length >= 64, `Invalid Go helper executable: ${binary}`);
  if (artifact === "windows") {
    const pe = data.readUInt32LE(60);
    assert(data.toString("ascii", 0, 2) === "MZ" && pe + 6 <= data.length && data.readUInt32LE(pe) === 0x4550 && data.readUInt16LE(pe + 4) === 0x8664, `Expected a Windows x64 Go helper: ${binary}`);
    return;
  }
  assert((fs.statSync(binary).mode & 0o111) !== 0, `Packaged Go helper is not executable: ${binary}`);
  if (artifact === "mac") {
    assert(data.readUInt32LE(0) === 0xfeedfacf && data.readUInt32LE(4) === 0x0100000c, `Expected a macOS arm64 Go helper: ${binary}`);
  } else {
    assert(data.readUInt32BE(0) === 0x7f454c46 && data[4] === 2 && data[5] === 1 && data.readUInt16LE(18) === 62, `Expected a Linux x64 Go helper: ${binary}`);
  }
}

function verifyReleasePayload(releaseDir, artifact, version, signed) {
  if (!releaseDir) return;
  const resolved = path.resolve(root, releaseDir);
  assert(fs.existsSync(resolved), `Release directory does not exist: ${resolved}`);
  // Unix builds carry no extension, so kubectl and the old backend are matched bare too. A bare
  // python3 is left out: node-gyp leaves a build/node_gyp_bins/python3 link in native modules.
  const forbiddenNames = /^(?:kubectl(?:\.exe)?|KubeDeck Backend(?:\.exe)?|kubedeck-backend(?:\.exe)?|pythonw?\.exe|python\d*\.dll)$/i;
  for (const target of walk(resolved)) {
    assert(!forbiddenNames.test(path.basename(target)), `Forbidden release payload: ${target}`);
    assert(!/[\\/]resources[\\/]backend(?:[\\/]|$)/i.test(target), `Forbidden backend payload: ${target}`);
  }
  if (artifact) {
    const metadata = UPDATE_METADATA[artifact];
    assert(metadata, `Unknown artifact platform: ${artifact}`);
    assert(fs.existsSync(path.join(resolved, metadata)), `${metadata} is missing - electron-updater needs it to offer this version`);
  }
  if (artifact === "windows") {
    verifyClusterHelper(path.join(resolved, "win-unpacked/resources"), artifact);
    verifyClusterHelper(path.join(resolved, "msi/win-unpacked/resources"), artifact);
    assert(fs.existsSync(path.join(resolved, `KubeDeck-Portable-${version}-x64.exe`)), "Windows portable artifact is missing");
    assert(fs.existsSync(path.join(resolved, `KubeDeck-Setup-${version}-x64.exe`)), "Windows installer artifact is missing");
    assert(fs.existsSync(path.join(resolved, `KubeDeck-Setup-${version}-x64.msi`)), "Windows MSI artifact is missing");
    const updateMetadata = fs.readFileSync(path.join(resolved, UPDATE_METADATA.windows), "utf8");
    assert(updateMetadata.includes(`KubeDeck-Setup-${version}-x64.exe`), "Windows update metadata must point at the NSIS installer");
    assert(!fs.existsSync(path.join(resolved, "msi/win-unpacked/resources/app-update.yml")), "The Windows MSI payload must not include the NSIS update configuration");
  }
  if (artifact === "mac") {
    verifyClusterHelper(path.join(resolved, "mac-arm64/KubeDeck.app/Contents/Resources"), artifact);
    assert(fs.existsSync(path.join(resolved, `KubeDeck-${version}-arm64.dmg`)), "macOS DMG artifact is missing");
    assert(
      walk(resolved).some((target) => path.basename(target).startsWith(`KubeDeck-${version}-arm64`) && target.endsWith(".zip")),
      "macOS ZIP artifact is missing",
    );
    const helper = path.join(resolved, "mac-arm64/KubeDeck.app/Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper");
    assert(fs.existsSync(helper) && (fs.statSync(helper).mode & 0o111) !== 0, "Packaged macOS spawn-helper is missing or not executable");
    verifyMacSignature(path.join(resolved, "mac-arm64/KubeDeck.app"), signed);
  }
  if (artifact === "linux") {
    verifyClusterHelper(path.join(resolved, "linux-unpacked/resources"), artifact);
    // electron-builder names AppImage artifacts with the Linux arch spelling
    // (x86_64), not the electron-builder arch flag (x64).
    const image = walk(resolved).find((target) => {
      const name = path.basename(target);
      return name.startsWith(`KubeDeck-${version}-`) && name.endsWith(".AppImage");
    });
    assert(image, "Linux AppImage artifact is missing");
    assert((fs.statSync(image).mode & 0o111) !== 0, "Linux AppImage must be executable");
    const unpacked = path.join(resolved, "linux-unpacked/resources/app.asar.unpacked/node_modules/node-pty");
    assert(fs.existsSync(unpacked), "Packaged Linux build is missing the unpacked node-pty module");
  }
  ok(`Release payload validated${artifact ? ` for ${artifact}` : ""}`);
}

try {
  const contract = readJson("release-contract.json");
  const { version, desktopPackage } = verifyVersions();
  verifyNodeOnly(contract, desktopPackage);
  verifyDocuments(contract, version);
  verifyLicensing();
  verifyArtifactVersioning(version);
  verifyAutoUpdate(desktopPackage);
  verifyLineEndingPolicy();
  verifyTag(version);
  verifyReleasePayload(argument("--release-dir"), argument("--artifact"), version, args.includes("--signed"));
  process.stdout.write("Release verification passed.\n");
} catch (error) {
  process.stderr.write(`ERROR: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
