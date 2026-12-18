const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "../../..");
const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
const readJson = (relativePath) => JSON.parse(read(relativePath).replace(/^\uFEFF/, ""));
const readBuffer = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath));
const { normalizeSettings } = require("../dist/main/backend/config/configStore.js");

test("node-gyp verifies the entire tar 8 header download before installing it", { timeout: 15_000 }, async (t) => {
  const requireFromRebuild = createRequire(require.resolve("@electron/rebuild"));
  const createGyp = requireFromRebuild("node-gyp");
  const { create } = require("tar");
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "kubedeck-node-gyp-test-"));
  const version = "22.12.0";
  const headerDir = path.join(`node-v${version}`, "include", "node");
  const header = "/* KubeDeck test header */";
  const archiveName = `node-v${version}-headers.tar.gz`;
  const archivePath = path.join(tempDir, archiveName);
  const nodeLib = Buffer.from("KubeDeck test library");
  const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");
  await fs.promises.mkdir(path.join(tempDir, headerDir), { recursive: true });
  await fs.promises.writeFile(path.join(tempDir, headerDir, "node.h"), header);
  await create({ cwd: tempDir, file: archivePath, gzip: true }, [`node-v${version}`]);
  const archive = await fs.promises.readFile(archivePath);
  let expectedArchiveHash = sha256(archive);

  const server = http.createServer((request, response) => {
    if (request.url.endsWith(archiveName)) {
      response.writeHead(200, { "content-length": archive.length });
      response.write(archive.subarray(0, -8));
      setTimeout(() => response.end(archive.subarray(-8)), 25);
    } else if (request.url.endsWith(".lib")) {
      response.end(nodeLib);
    } else {
      response.end([`${expectedArchiveHash} ${archiveName}`, ...["arm64", "x64", "x86"].map((arch) => `${sha256(nodeLib)} win-${arch}/node.lib`)].join("\n"));
    }
  });
  t.after(async () => {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));

  const installHeaders = (devDir) => {
    const gyp = createGyp();
    gyp.parseArgv([]);
    gyp.devDir = devDir;
    gyp.opts.target = version;
    gyp.opts.noproxy = "127.0.0.1";
    gyp.opts["dist-url"] = `http://127.0.0.1:${server.address().port}`;
    return gyp.commands.install([]);
  };

  const devDir = path.join(tempDir, "valid");
  await installHeaders(devDir);
  assert.equal(await fs.promises.readFile(path.join(devDir, version, "include", "node", "node.h"), "utf8"), header);

  expectedArchiveHash = "0".repeat(64);
  const invalidDir = path.join(tempDir, "invalid");
  await assert.rejects(installHeaders(invalidDir), /local checksum .* not match remote/);
  assert.equal(fs.existsSync(path.join(invalidDir, version, "include", "node", "node.h")), false);
});

test("stored theme values remain backward compatible", () => {
  assert.equal(normalizeSettings({ theme: "dark" }).theme, "midnight");
  assert.equal(normalizeSettings({ theme: "not-a-theme" }).theme, "midnight");
  assert.equal(normalizeSettings({ theme: "light" }).theme, "light");
  assert.equal(normalizeSettings({ theme: "graphite" }).theme, "graphite");
  assert.equal(normalizeSettings({ theme: "deepblue" }).theme, "deepblue");
});

test("Windows packaging uses a committed multi-size ICO", () => {
  const builderConfig = read("apps/desktop/electron-builder.yml");
  const windowsIcon = readBuffer("apps/desktop/assets/icon.ico");

  assert.match(builderConfig, /win:\n\s+icon: assets\/icon\.ico/);
  assert.equal(windowsIcon.readUInt16LE(0), 0);
  assert.equal(windowsIcon.readUInt16LE(2), 1);
  assert.ok(windowsIcon.readUInt16LE(4) >= 6);
});

test("the running application carries the KubeDeck icon, not the Electron default", () => {
  const builderConfig = read("apps/desktop/electron-builder.yml");
  const main = read("apps/desktop/src/main/main.ts");

  // The icon has to be inside the payload, otherwise the window cannot load it.
  assert.match(builderConfig, /files:[\s\S]*?- assets\/icon\.ico/);
  assert.match(builderConfig, /files:[\s\S]*?- assets\/icon-512\.png/);
  assert.match(main, /nativeImage\.createFromPath/);
  assert.match(main, /resolveWindowIcon\(\)/);
  assert.match(main, /\.\.\/\.\.\/assets/);
  assert.match(main, /setAppUserModelId\("dev\.kubedeck\.app"\)/);
  assert.match(builderConfig, /appId: dev\.kubedeck\.app/);
});

test("KubeDeck release metadata stays synchronized", () => {
  const rootPackage = readJson("package.json");
  const expectedVersion = rootPackage.version;
  const contract = readJson("release-contract.json");
  const desktopPackage = readJson("apps/desktop/package.json");
  const sharedPackage = readJson("packages/shared-types/package.json");
  const lock = readJson("package-lock.json");
  const readme = read("README.md");
  const readmeRu = read("README.ru.md");
  const notes = read(`docs/releases/RELEASE_NOTES_${expectedVersion}.md`);
  const checklist = read(`docs/releases/REGRESSION_CHECKLIST_${expectedVersion}.md`);
  const helpPanel = read("apps/desktop/src/renderer/components/HelpPanel.tsx");
  const windowsVersionScript = read("scripts/set-version.ps1");
  const attributes = read(".gitattributes");

  assert.equal(rootPackage.version, expectedVersion);
  assert.equal(desktopPackage.version, expectedVersion);
  assert.equal(sharedPackage.version, expectedVersion);
  assert.equal(desktopPackage.dependencies["@kubedeck/shared-types"], expectedVersion);
  assert.equal(lock.version, expectedVersion);
  assert.equal(lock.packages[""].version, expectedVersion);
  assert.equal(lock.packages["apps/desktop"].version, expectedVersion);
  assert.match(rootPackage.scripts["verify:release"], /verify-release\.cjs/);
  assert.match(desktopPackage.scripts["test:gateway"], /--test-concurrency=1/);
  assert.match(desktopPackage.scripts["test:gateway"], /release\.contract\.test\.cjs/);

  // Driven by the contract rather than a hand-kept list: the packaging
  // verifier walks `requiredDocuments`, and a document listed there but missing
  // here passed the gate and failed the build instead.
  assert.ok(contract.requiredDocuments.length > 0, "the contract must name the documents a release has to update");
  for (const entry of contract.requiredDocuments) {
    const documentPath = entry.replace("{version}", expectedVersion);
    assert.ok(read(documentPath).includes(expectedVersion), `${documentPath} must mention ${expectedVersion}`);
  }

  for (const document of [readme, readmeRu]) {
    assert.ok(document.includes(`docs/releases/RELEASE_NOTES_${expectedVersion}.md`));
    assert.ok(document.includes(`docs/releases/REGRESSION_CHECKLIST_${expectedVersion}.md`));
  }
  assert.match(helpPanel, /getDesktopInfo\(\)/);
  assert.match(helpPanel, /appVersion/);
  assert.doesNotMatch(helpPanel, /<dd>\d+\.\d+\.\d+<\/dd>/);
  assert.match(notes, /Node Gateway/);
  assert.match(notes, /bundled Go process/);
  assert.ok(notes.includes(`${contract.nodeRoutes} public routes`));
  assert.match(checklist, /Node 60 \/ Python 0/);
  assert.match(checklist, /cluster/i);
  assert.match(checklist, /LLM/);
  assert.equal(contract.nodeRoutes, 60);
  assert.equal(contract.pythonRoutes, 0);
  assert.match(windowsVersionScript, /vite\.config\.mts/);
  assert.doesNotMatch(windowsVersionScript, /packages\\ui|apps\\backend|vite\.config\.ts/);
  assert.match(attributes, /^\* text=auto eol=lf$/m);
  assert.match(attributes, /^\*\.ps1 text eol=crlf$/m);
  assert.match(attributes, /^\*\.sh text eol=lf$/m);
});
