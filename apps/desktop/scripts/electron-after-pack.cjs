const fs = require("node:fs");
const path = require("node:path");

function macAppBundle(context) {
  if (!context.appOutDir) return "";
  return path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
}

// node-pty forks through a helper binary, and the executable bit does not
// survive being carried inside app.asar.unpacked. Without it the terminal opens
// and immediately dies with EACCES.
function repairSpawnHelper(appBundle) {
  const resourcesDir = path.join(appBundle, "Contents", "Resources");
  for (const arch of ["darwin-arm64", "darwin-x64"]) {
    const helper = path.join(resourcesDir, "app.asar.unpacked", "node_modules", "node-pty", "prebuilds", arch, "spawn-helper");
    if (fs.existsSync(helper)) {
      fs.chmodSync(helper, 0o755);
    }
  }
}

exports.default = async function afterPack(context) {
  const { Arch } = require("electron-builder");
  const { buildClusterHelper } = require("./build-cluster-helper.cjs");
  const platform = context.electronPlatformName;
  const appBundle = platform === "darwin" ? macAppBundle(context) : null;
  const resourcesDir = appBundle ? path.join(appBundle, "Contents", "Resources") : path.join(context.appOutDir, "resources");
  const binary = buildClusterHelper(platform, Arch[context.arch], path.join(resourcesDir, "cluster-go"));

  if (!appBundle) return;
  fs.chmodSync(binary, 0o755);
  // Before signing, not after: a signature is taken over the bundle as it
  // stands, and repairing a file underneath one invalidates it.
  repairSpawnHelper(appBundle);
};
