const fs = require("node:fs");
const path = require("node:path");

// Backport nodejs/node-gyp#3396 until @electron/rebuild ships node-gyp with tar 8 support.
function prepareNodeGyp(packageDirectory) {
  const manifestPath = path.join(packageDirectory, "package.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.name !== "node-gyp" || manifest.version !== "12.4.0" || manifest.dependencies.tar !== "^7.5.4") {
    throw new Error("Expected the original node-gyp 12.4.0 npm package.");
  }

  const installPath = path.join(packageDirectory, "lib/install.js");
  const source = fs.readFileSync(installPath, "utf8");
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const streamImport = "const { Transform, promises: { pipeline } } = require('stream')";
  const updatedImport = "const { Transform, promises: { finished, pipeline } } = require('stream')";
  const original = [
    "              tar.extract({",
    "                strip: 1,",
    "                cwd: tarExtractDir,",
    "                filter: isValid,",
    "                onwarn",
    "              })",
  ].join(eol);
  const replacement = [
    "              async (source) => {",
    "                await tar.extract({",
    "                  input: source.iterator({ destroyOnReturn: false }),",
    "                  strip: 1,",
    "                  cwd: tarExtractDir,",
    "                  filter: isValid,",
    "                  onwarn",
    "                })",
    "                // The checksum covers the entire download, including data after the archive end.",
    "                await finished(source.resume())",
    "              }",
  ].join(eol);

  if (!source.includes(streamImport) || !source.includes(original)) {
    throw new Error("Cannot apply the tar 8 compatibility patch to node-gyp's installer.");
  }

  fs.writeFileSync(installPath, source.replace(streamImport, updatedImport).replace(original, replacement));
  manifest.dependencies.tar = "^8.1.5";
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

if (process.argv.length !== 3) throw new Error("Usage: node scripts/prepare-node-gyp.cjs <extracted-package-directory>");
prepareNodeGyp(path.resolve(process.argv[2]));
