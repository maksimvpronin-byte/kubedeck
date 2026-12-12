const path = require("node:path");
const fs = require("node:fs/promises");
const { execFileSync } = require("node:child_process");
async function run() {
  if (!process.versions.electron) {
    const { build } = await import("vite");
    await fs.mkdir("out", { recursive: true });
    const dir = await fs.mkdtemp(path.resolve("out/frame-"));
    try {
      await fs.writeFile(path.join(dir, "index.html"), '<div id="root"></div><script type="module" src="../../scripts/perf-frame.jsx"></script>');
      await build({
        root: dir,
        plugins: [
          {
            name: "measure-row-renders",
            enforce: "pre",
            transform(code, id) {
              if (id.endsWith("/ResourceTableRow.tsx")) return code.replace("  return (", "  window.rowRenders++; return (");
            },
          },
        ],
        configFile: false,
        base: "./",
        logLevel: "error",
        define: { "process.env.NODE_ENV": JSON.stringify("production") },
      });
      execFileSync(require("electron"), [__filename, path.join(dir, "dist/index.html"), ...process.argv.slice(2)], { stdio: "inherit", timeout: 60000 });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
    return;
  }
  const { app, BrowserWindow } = require("electron");
  app.on("window-all-closed", () => {});
  await app.whenReady();
  try {
    const memory = process.argv.includes("--lifecycle");
    for (const windowId of memory ? [1] : [1, 2]) {
      const win = new BrowserWindow({ width: 1280, height: 800, show: false, webPreferences: { backgroundThrottling: false, partition: "frame-test" } });
      try {
        await win.loadFile(process.argv[2]);
        if (memory) {
          const samples = [];
          const renderer = win.webContents.getOSProcessId();
          win.webContents.debugger.attach();
          for (let cycle = 1; cycle <= 20; cycle++) {
            await win.webContents.executeJavaScript("window.mountAndClose()");
            await win.webContents.debugger.sendCommand("HeapProfiler.collectGarbage");
            const metrics = app.getAppMetrics();
            const main = metrics.find((m) => m.pid === process.pid);
            const page = metrics.find((m) => m.pid === renderer);
            samples.push({
              cycle,
              mainKiB: main.memory.workingSetSize,
              rendererKiB: page.memory.workingSetSize,
              mainCpuSeconds: main.cpu.cumulativeCPUUsage,
              rendererCpuSeconds: page.cpu.cumulativeCPUUsage,
            });
          }
          win.webContents.debugger.detach();
          console.table(samples);
          await fs.writeFile(path.resolve("out", "frame-lifecycle-" + Date.now() + ".json"), JSON.stringify({ electron: process.versions.electron, samples }, null, 2));
        } else console.log({ windowId, results: await win.webContents.executeJavaScript("window.measureFrames()") });
      } finally {
        win.destroy();
      }
    }
  } finally {
    app.quit();
  }
}
run().catch((error) => {
  console.error(error);
  process.exit(1);
});
