const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { runInNewContext } = require("node:vm");

const repoRoot = path.resolve(__dirname, "../../..");
const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
const readJson = (relativePath) => JSON.parse(read(relativePath).replace(/^﻿/, ""));
test("macOS no-certificate builds request ad-hoc signing during electron-builder's signing phase", () => {
  const builder = read("scripts/build-macos.sh");
  const afterPack = read("apps/desktop/scripts/electron-after-pack.cjs");
  assert.match(builder, /if \[\[ "\$SIGNING_ENABLED" == false && -z "\$\{CSC_LINK:-\}" \]\]; then\s+BUILDER_ARGS\+=\("--config\.mac\.sign\.identity=-"\)/);
  assert.doesNotMatch(afterPack, /codesign/);
});

// release contract: asserts on the shape of a release, which has no behaviour.
test("a tagged release is built by three runners and published by one", () => {
  const workflow = read(".github/workflows/release.yml");
  const desktopPackage = readJson("apps/desktop/package.json");

  assert.match(workflow, /tags:\n\s+- 'v\*'/);
  // The tag is checked before anything is built, by a job that installs
  // nothing: half an hour of packaging should not be spent to discover that the
  // tag and the version disagree.
  assert.match(workflow, /node scripts\/verify-release\.cjs --tag "\$GITHUB_REF_NAME"/);
  assert.match(workflow, /needs: guard/);

  for (const script of ["package:mac", "package:win", "package:linux"]) {
    assert.match(workflow, new RegExp(`script: ${script.replace(":", ":")}`), `${script} must run on its own runner`);
  }
  // The same scripts a release is built with by hand, so CI and a desk cannot
  // drift apart.
  const rootPackage = readJson("package.json");
  assert.match(rootPackage.scripts["package:mac"], /build-macos\.sh/);
  assert.match(rootPackage.scripts["package:linux"], /build-linux\.sh/);
  assert.match(rootPackage.scripts["package:win"], /build-portable-windows\.ps1/);

  // Nothing uploads from a packaging run. electron-builder looks a release up
  // by tag, a draft has no published tag, and every publish that asks is told
  // there is none and creates a draft of its own.
  for (const script of ["dist:win", "dist:win:msi", "dist:mac", "dist:linux"]) {
    assert.match(desktopPackage.scripts[script], /--publish never/);
  }
  assert.match(workflow, /needs: build/);
  assert.match(workflow, /if: startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(workflow, /gh release create/);
  assert.match(workflow, /--draft/);
  // Release notes are written, not generated: the tag before this system
  // existed is v2.0.0-beta.1.
  assert.match(workflow, /--notes-file "\$notes"/);
  // Without latest*.yml a release is one nobody is ever offered.
  assert.match(workflow, /latest\.yml latest-mac\.yml latest-linux\.yml/);
  assert.match(workflow, /apps\/desktop\/release\/\*\.msi/);
  assert.match(desktopPackage.scripts["dist:win:msi"], /--win msi --x64/);
});

// release contract: asserts on the shape of a release, which has no behaviour.
test("the application asks for updates and downloads none unasked", () => {
  const updates = read("apps/desktop/src/main/updates.ts");
  const main = read("apps/desktop/src/main/main.ts");
  const preload = read("apps/desktop/src/preload/preload.ts");
  const about = read("apps/desktop/src/renderer/components/AboutPanel.tsx");

  assert.match(updates, /autoUpdater\.autoDownload = false/);
  assert.match(updates, /https:\/\/github\.com\/maksimvpronin-byte\/kubedeck\/releases/);
  // A build that cannot replace itself is told so and pointed at the release
  // page, rather than spending a couple of hundred megabytes to fail at the
  // last step: the Windows portable exe has no installation to replace, and
  // Squirrel refuses an unsigned macOS bundle.
  assert.match(updates, /PORTABLE_EXECUTABLE_DIR/);
  assert.match(updates, /Authority=Developer ID Application/);
  // The gateway holds ports, watches and - on Windows - the files the installer
  // is about to replace.
  assert.match(updates, /await prepareForRestart\(\);[\s\S]{0,400}?autoUpdater\.quitAndInstall\(true, true\)/);
  // Silent and relaunched: the installer is not one-click, and run visibly it
  // walked through its whole wizard again for an update.
  assert.doesNotMatch(updates, /quitAndInstall\(\)/);

  for (const channel of ["getUpdateState", "checkForUpdates", "downloadUpdate", "installUpdate", "openReleases"]) {
    assert.match(main, new RegExp(`kubedeck:${channel}`), `main must handle kubedeck:${channel}`);
    assert.match(preload, new RegExp(`kubedeck:${channel}`), `preload must expose kubedeck:${channel}`);
  }
  // Every visit to About subscribes; without the disposer every visit also
  // leaves a listener behind.
  assert.match(preload, /removeListener\("kubedeck:updateState"/);
  assert.match(about, /window\.kubedeck\.onUpdateState/);
  assert.match(about, /window\.kubedeck\.checkForUpdates\(\)/);

  const english = readJson("apps/desktop/src/renderer/locales/en.json");
  const russian = readJson("apps/desktop/src/renderer/locales/ru.json");
  for (const locale of [english, russian]) {
    for (const key of [
      "about.updates",
      "about.updateCheck",
      "about.updateDownload",
      "about.updateInstall",
      "about.updateReleases",
      "about.update.reason.portable",
      "about.update.reason.windowsManual",
      "about.update.reason.unsigned",
      "about.update.reason.development",
    ]) {
      assert.ok(locale[key], `${key} must be translated`);
    }
  }
});

test("Windows MSI uses releases and NSIS coalesces installation requests, allowing retry after preparation fails", async () => {
  const version = readJson("apps/desktop/package.json").version;
  let checkCount = 0,
    installs = 0;
  let failInstall = false;
  const listeners = {};
  let hasNsisConfiguration = false;
  const exports = {};
  runInNewContext(read("apps/desktop/dist/main/updates.js"), {
    exports,
    process: { platform: "win32", env: {}, resourcesPath: "/resources" },
    require: (name) => {
      if (name === "electron") return { app: { isPackaged: true, getVersion: () => version } };
      if (name === "node:fs") return { existsSync: (file) => file === path.join("/resources", "app-update.yml") && hasNsisConfiguration };
      if (name === "electron-updater") {
        return {
          autoUpdater: {
            on: (key, fn) => {
              listeners[key] = fn;
            },
            quitAndInstall: () => {
              installs++;
              if (failInstall) listeners.error(new Error("installer failed"));
            },
            checkForUpdates: async () => {
              checkCount += 1;
            },
          },
        };
      }
      if (name === "../shared/updateState") return require("../dist/shared/updateState.js");
      return require(name);
    },
  });
  const options = { log: () => {}, publish: () => {}, prepareForRestart: async () => {} };
  const msi = exports.createUpdateController(options);
  assert.equal(msi.state().currentVersion, version);
  assert.equal(msi.state().canInstall, false);
  assert.equal(msi.state().message, "about.update.reason.windowsManual");
  assert.equal((await msi.check()).status, "unsupported");
  assert.equal(checkCount, 0, "MSI does not call the NSIS updater");

  hasNsisConfiguration = true;
  const nsis = exports.createUpdateController(options);
  assert.equal(nsis.state().canInstall, true);
  await nsis.check();
  assert.equal(checkCount, 1);
  let prepared = 0;
  const controller = exports.createUpdateController({
    ...options,
    prepareForRestart: async () => {
      if (++prepared === 1) throw Error("fixture");
    },
  });
  listeners["update-downloaded"]({ version: "9.0.0" });
  await assert.rejects(controller.install(), /fixture/);
  await Promise.all([controller.install(), controller.install()]);
  await controller.install();
  assert.equal(prepared, 2);
  assert.equal(installs, 1);
  let recoveries = 0;
  const retry = exports.createUpdateController({ ...options, onInstallFailure: () => recoveries++ });
  failInstall = true;
  listeners["update-downloaded"]({ version: "9.0.0" });
  await assert.rejects(retry.install(), /installer failed/);
  assert.equal(recoveries, 1);
  failInstall = false;
  listeners["update-downloaded"]({ version: "9.0.0" });
  await retry.install();
  assert.equal(installs, 3);
});

// What a new version changes reaches the window in one shape, whichever of its
// two shapes electron-updater used - a string for one release, a list for the
// changelog - and without the releases that had nothing to say.
test("release notes reach the window as one list", () => {
  const { releaseNotesOf } = require("../dist/shared/updateState.js");
  assert.deepEqual(releaseNotesOf({ version: "2.28.0", releaseNotes: "<p>One.</p>" }), [{ version: "2.28.0", html: "<p>One.</p>" }]);
  assert.deepEqual(
    releaseNotesOf({
      version: "2.29.0",
      releaseNotes: [
        { version: "2.29.0", note: "<p>Two.</p>" },
        { version: "2.28.1", note: null },
        { version: "2.28.0", note: "  " },
      ],
    }),
    [{ version: "2.29.0", html: "<p>Two.</p>" }],
  );
  assert.deepEqual(releaseNotesOf({ version: "2.28.0", releaseNotes: null }), []);
  assert.deepEqual(releaseNotesOf({ version: "2.28.0", releaseNotes: "" }), []);

  // Every version skipped, not only the newest.
  assert.match(read("apps/desktop/src/main/updates.ts"), /autoUpdater\.fullChangelog = true/);
});

test("the window reopens where it closed, unless that screen is gone", () => {
  const { restorableWindowState, isForwardedServiceUrl } = require("../dist/main/windowState.js");
  const screenArea = { x: 0, y: 0, width: 1920, height: 1040 };
  const minimum = { width: 1120, height: 720 };
  const saved = { bounds: { x: 100, y: 50, width: 1500, height: 900 }, maximized: true };
  assert.deepEqual(restorableWindowState(saved, [screenArea], minimum), saved);
  assert.equal(restorableWindowState({ bounds: { x: 3000, y: 50, width: 1500, height: 900 } }, [screenArea], minimum), null, "a monitor unplugged since is not reopened on");
  assert.deepEqual(restorableWindowState({ bounds: { x: 0, y: 0, width: 300, height: 200 } }, [screenArea], minimum).bounds, { x: 0, y: 0, width: 1120, height: 720 }, "grown back to the minimum");
  assert.equal(restorableWindowState(null, [screenArea], minimum), null);
  assert.equal(restorableWindowState({ bounds: { x: "a" } }, [screenArea], minimum), null);

  assert.equal(isForwardedServiceUrl("http://127.0.0.1:8080/"), true);
  assert.equal(isForwardedServiceUrl("https://localhost:8443/app"), true);
  assert.equal(isForwardedServiceUrl("http://127.0.0.1:1@example.com/"), false, "the host of this one is example.com");
  assert.equal(isForwardedServiceUrl("https://example.com/"), false);
  assert.equal(isForwardedServiceUrl("file:///etc/passwd"), false);
});
