const fs = require("node:fs/promises");
module.exports = async function stress(app, BrowserWindow, html) {
  const win = new BrowserWindow({ width: 1280, height: 800, show: false, webPreferences: { backgroundThrottling: false, partition: "log-sessions" } });
  const page = win.webContents;
  page.on("console-message", (e) => {
    if (!e.message.includes("Security Warning")) console.error(e.message);
  });
  page.setWindowOpenHandler(({ url }) =>
    url === "about:blank" ? { action: "allow", overrideBrowserWindowOptions: { show: false, webPreferences: { backgroundThrottling: false } } } : { action: "deny" },
  );
  const run = (code) =>
    page.executeJavaScript(`(async()=>{try{return await ${code}}catch(e){return {error:String(e.stack)}}})()`).then((result) => {
      if (result?.error) throw Error(result.error);
      return result;
    });
  const file = "out/log-sessions-" + Date.now() + ".json";
  const report = { electron: process.versions.electron, loads: [], cycles: [] };
  async function memory() {
    await page.debugger.sendCommand("HeapProfiler.collectGarbage");
    const { usedSize } = await page.debugger.sendCommand("Runtime.getHeapUsage");
    const pids = new Set(BrowserWindow.getAllWindows().map((w) => w.webContents.getOSProcessId()));
    const rss = app
      .getAppMetrics()
      .filter((m) => pids.has(m.pid))
      .reduce((total, m) => total + m.memory.workingSetSize, 0);
    return { heapMiB: +(usedSize / 1048576).toFixed(2), workingMiB: +(rss / 1024).toFixed(2) };
  }
  try {
    await page.loadFile(html);
    page.debugger.attach();
    await run("window.startSessions()");
    console.log(file);
    for (const [n, lines] of [
      [1, 200000],
      [3, 200000],
      [3, 100000],
    ]) {
      const active = await run("bench.open(" + n + ",100000," + lines + ")");
      const opened = await memory();
      const result = await run("bench.stream()");
      const stopped = await run("bench.close()");
      const closed = await memory();
      report.loads.push({ lines, active, opened, ...result, stopped, closed });
      console.log(JSON.stringify(report.loads.at(-1)));
    }
    for (let i = 1; i <= 20; i++) {
      const active = await run("bench.open(1,100000)");
      const opened = await memory();
      const stopped = await run("bench.close(" + (i % 2 === 0) + ")");
      const closed = await memory();
      report.cycles.push({ i, active, opened, stopped, closed });
      console.log(i, opened, closed);
    }
  } finally {
    await fs.writeFile(file, JSON.stringify(report, null, 2));
    win.destroy();
  }
};
