const fs = require("node:fs/promises");
const path = require("node:path");
module.exports = async function runLogs(app, BrowserWindow, html) {
  if (process.argv.includes("--sessions-only")) return require("./perf-log-sessions.cjs")(app, BrowserWindow, html);
  await checkSelection(BrowserWindow, html);
  const params = { batch: 50, period: 60, warmup: 5, iterations: 100 };
  const report = { electron: process.versions.electron, chrome: process.versions.chrome, platform: process.platform, arch: process.arch, params, results: [] };
  const file = path.resolve("out", "logs-" + Date.now() + ".json");
  console.log(file);
  for (const size of [500, 5000, 20000, 100000]) {
    const win = new BrowserWindow({ width: 1280, height: 800, show: false, webPreferences: { backgroundThrottling: false, partition: "logs-test" } });
    let timer;
    const row = { size };
    try {
      await win.loadFile(html);
      const pid = win.webContents.getOSProcessId();
      const memory = () => app.getAppMetrics().find((m) => m.pid === pid)?.memory.workingSetSize;
      row.beforeKiB = memory();
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("120s timeout")), 120000);
      });
      const result = await Promise.race([win.webContents.executeJavaScript("window.runLogs(" + JSON.stringify({ ...params, size }) + ")"), deadline]);
      Object.assign(row, result, { afterKiB: memory() });
    } catch (error) {
      row.error = error.message;
      process.exitCode = 1;
    } finally {
      clearTimeout(timer);
      win.destroy();
      report.results.push(row);
      console.log(row);
      await fs.writeFile(file, JSON.stringify(report, null, 2));
    }
  }
  if (report.results.some((row) => row.error)) throw Error("Incomplete log benchmark: " + file);
  if (process.argv.includes("--stress")) await require("./perf-log-sessions.cjs")(app, BrowserWindow, html);
};
async function checkSelection(BrowserWindow, html) {
  const win = new BrowserWindow({ width: 1280, height: 800, show: false, webPreferences: { backgroundThrottling: false, partition: "logs-test" } });
  try {
    await win.loadFile(html);
    const page = win.webContents;
    page.on("console-message", (event) => {
      if (event.level === "error") console.error(event.message);
    });
    const [start, end] = await page.executeJavaScript("window.selectionPoints()");
    page.debugger.attach();
    const drag = (type, point) => page.debugger.sendCommand("Input.dispatchMouseEvent", { type, ...point, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
    await drag("mousePressed", start);
    await drag("mouseMoved", end);
    await drag("mouseReleased", end);
    require("node:assert/strict").equal(await page.executeJavaScript("window.getSelection().toString()"), "alpha 123\nbeta 456\ngamma 789");
    const origin = await page.executeJavaScript("window.checkLogWindow()");
    await drag("mousePressed", origin);
    await drag("mouseMoved", { ...origin, x: origin.x + 20 });
    const target = await page.executeJavaScript("window.dragPoint(200,true)");
    await drag("mouseMoved", target);
    await drag("mouseReleased", target);
    await page.executeJavaScript("window.checkCopy()");
    page.setZoomFactor(1.25);
    await page.executeJavaScript("window.checkZoom()");
    page.setZoomFactor(1);
  } finally {
    win.destroy();
  }
}
