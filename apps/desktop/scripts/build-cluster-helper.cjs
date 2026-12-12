const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { version } = require("../package.json");

const architectures = { x64: "amd64", arm64: "arm64" };
const platforms = { darwin: "darwin", linux: "linux", win32: "windows" };

function clusterHelperName(platform) {
  return platform === "win32" ? "kubedeck-cluster.exe" : "kubedeck-cluster";
}

function buildClusterHelper(platform, arch, directory) {
  const goos = platforms[platform];
  const goarch = architectures[arch];
  if (!goos || !goarch) throw new Error(`Unsupported Go helper build target: ${platform}/${arch}`);

  fs.mkdirSync(directory, { recursive: true });
  const binary = path.resolve(directory, clusterHelperName(platform));
  const options = {
    cwd: path.join(__dirname, "../../cluster-go"),
    env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: "0" },
  };
  execFileSync("go", ["build", "-trimpath", "-ldflags", `-X main.helperVersion=${version}`, "-o", binary, "./cmd/kubedeck-cluster"], { ...options, stdio: "inherit" });
  fs.copyFileSync(path.join(options.cwd, "GO-LICENSE.txt"), path.join(directory, "GO-LICENSE.txt"));
  fs.copyFileSync(path.join(options.cwd, "STREAM-LICENSES.txt"), path.join(directory, "STREAM-LICENSES.txt"));
  return binary;
}

if (require.main === module) {
  const directory = path.join(__dirname, "../build/cluster-go");
  const binary = buildClusterHelper(process.platform, process.arch, directory);
  process.stdout.write(`Go helper: ${binary}\n`);
}

module.exports = { buildClusterHelper, clusterHelperName };
