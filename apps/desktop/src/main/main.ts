import { runtimeOptions } from "./backend/clusterClient/runtime";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, screen, shell } from "electron";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type DetachedWindowAction, LOG_WINDOW_PREFIX, MAX_TERMINAL_SESSIONS, TERMINAL_WINDOW_PREFIX } from "../shared/detachedWindow";
import { readLastKubeconfigDirectory, rememberKubeconfigDirectory } from "./backend/config/lastDirectory";
import { startGateway } from "./backend/gateway";
import { appendRotatingLog } from "./logRotation";
import type { GatewayHandle } from "./backend/types";
import { ElectronSafeStorageSecretStore } from "./security/electronSafeStorageSecretStore";
import { migratePlaintextLlmSecret } from "./backend/security/migrateSecrets";
import { createUpdateController, type UpdateController } from "./updates";
import { isForwardedServiceUrl, readWindowState, restorableWindowState, writeWindowState } from "./windowState";

let mainWindow: BrowserWindow | null = null;
const detachedWindows = new Map<string, BrowserWindow>();
let gatewayUrl = "";
let gateway: GatewayHandle | null = null;
let gatewaySessionToken = "";
let gatewayReady: Promise<void> | null = null;
let gatewayShutdown: Promise<void> | null = null;
let quitAfterGatewayShutdown = false;
let updates: UpdateController | null = null;

type AppFolder = "root" | "logs" | "config" | "kubeconfigs";

const SENSITIVE_MARKERS = [
  "token",
  "password",
  "passwd",
  "secret",
  "client-key-data",
  "client-certificate-data",
  "certificate-authority-data",
  "authorization",
  "bearer",
  "api-key",
  "apikey",
  "private-key",
];

function appDataRoot() {
  return path.join(app.getPath("appData"), "KubeDeck");
}

function logsDir() {
  const dir = path.join(appDataRoot(), "logs");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function kubeconfigsDir() {
  const dir = path.join(appDataRoot(), "kubeconfigs");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function configFilePath() {
  fs.mkdirSync(appDataRoot(), { recursive: true });
  return path.join(appDataRoot(), "config.json");
}

function appFolderPath(folder: AppFolder) {
  if (folder === "logs") return logsDir();
  if (folder === "kubeconfigs") return kubeconfigsDir();
  if (folder === "config") return configFilePath();
  return appDataRoot();
}

function sanitizeLogText(value: string) {
  return String(value ?? "")
    .split(/\r?\n/)
    .map((line) => {
      const lowered = line.toLowerCase();
      return SENSITIVE_MARKERS.some((marker) => lowered.includes(marker)) ? "[redacted sensitive line]" : line;
    })
    .join("\n");
}

function logDesktop(message: string) {
  appendRotatingLog(path.join(logsDir(), "desktop.log"), `${new Date().toISOString()} ${sanitizeLogText(message)}\n`);
}

async function startNodeGateway() {
  if (gateway) return;

  gatewaySessionToken = randomBytes(32).toString("base64url");
  const secretStore = new ElectronSafeStorageSecretStore(appDataRoot());
  const migration = migratePlaintextLlmSecret(appDataRoot(), secretStore);
  if (migration.blocked) {
    logDesktop("LLM secret migration blocked: encrypted storage unavailable, plaintext key permissions tightened");
  } else if (migration.migrated) {
    logDesktop("LLM secret migration completed: API key moved to encrypted storage");
  }
  const helperDirectory = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), "build");
  const helperName = process.platform === "win32" ? "kubedeck-cluster.exe" : "kubedeck-cluster";
  gateway = await startGateway({
    clusterHelperPath: path.join(helperDirectory, "cluster-go", helperName),
    ...runtimeOptions(process.env.KUBEDECK_CLUSTER_BACKEND),
    sessionToken: gatewaySessionToken,
    appDataRoot: appDataRoot(),
    appVersion: app.getVersion(),
    log: logDesktop,
    secretStore,
    directApi: true,
  });
  gatewayUrl = gateway.baseUrl;
}

function stopNodeGateway(reason: string): Promise<void> {
  if (gatewayShutdown) return gatewayShutdown;
  if (!gateway) return Promise.resolve();
  logDesktop(`node gateway stop reason=${reason}`);
  const current = gateway;
  gateway = null;
  gatewayUrl = "";
  gatewayShutdown = current.close().catch((error: unknown) => {
    logDesktop(`node gateway stop failed: ${String(error)}`);
  });
  return gatewayShutdown;
}
// Built on first use rather than at startup: asking codesign whether this
// bundle is signed costs a process, and a run that never opens About never
// needs the answer.
function updateController(): UpdateController {
  if (updates) return updates;
  updates = createUpdateController({
    log: logDesktop,
    publish: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("kubedeck:updateState", state);
    },
    onInstallFailure: () => {
      if (!quitAfterGatewayShutdown) return;
      quitAfterGatewayShutdown = false;
      gatewayShutdown = null;
      gatewayReady = startNodeGateway();
      void gatewayReady.then(() => mainWindow?.webContents.reload()).catch((err) => dialog.showErrorBox("Gateway restart failed", String(err)));
    },
    prepareForRestart: async () => {
      await stopNodeGateway("update-install");
      // The shutdown `before-quit` exists to perform has already happened, so
      // the installer is not left waiting on a second one.
      quitAfterGatewayShutdown = true;
    },
  });
  return updates;
}

// Windows takes the window, taskbar and Alt+Tab icon from the running
// executable unless the window carries its own icon, so the packaged app used
// to show the default Electron icon even though the artifact had ours.
function resolveWindowIcon() {
  const iconPath = path.join(__dirname, "../../assets", process.platform === "win32" ? "icon.ico" : "icon-512.png");
  try {
    const image = nativeImage.createFromPath(iconPath);
    if (!image.isEmpty()) return image;
    logDesktop(`window icon is empty: ${iconPath}`);
  } catch (error) {
    logDesktop(`window icon could not be loaded: ${String(error)}`);
  }
  return undefined;
}

// The window paints its own background before the page exists, and it now does
// that while the gateway is still starting - so a fixed dark grey was a flash of
// the wrong colour for everyone not on a dark theme. These are the backgrounds
// of `renderer/public/boot-screen.js`, which paints next; the two lists are held
// together by tests/boot-screen.contract.test.cjs.
const THEME_BACKGROUNDS: Record<string, string> = {
  midnight: "#18212b",
  graphite: "#20252b",
  deepblue: "#0a1220",
  nord: "#242b38",
  forest: "#172623",
  plum: "#25212b",
  mocha: "#29231f",
  light: "#eef3f8",
};

function windowBackgroundColor() {
  let theme = "system";
  try {
    const stored = JSON.parse(fs.readFileSync(path.join(appDataRoot(), "config.json"), "utf-8"))?.settings?.theme;
    if (typeof stored === "string") theme = stored === "dark" ? "midnight" : stored;
  } catch {
    // No settings yet, or they are unreadable: the system theme decides.
  }
  return THEME_BACKGROUNDS[theme] ?? (nativeTheme.shouldUseDarkColors ? THEME_BACKGROUNDS.midnight : THEME_BACKGROUNDS.light);
}

async function createWindow() {
  const icon = resolveWindowIcon();
  const minimum = { width: 1120, height: 720 };
  const saved = restorableWindowState(
    readWindowState(appDataRoot()),
    screen.getAllDisplays().map((display) => display.workArea),
    minimum,
  );
  mainWindow = new BrowserWindow({
    ...(saved ? saved.bounds : { width: 1440, height: 920 }),
    minWidth: minimum.width,
    minHeight: minimum.height,
    backgroundColor: windowBackgroundColor(),
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: path.join(__dirname, "../preload/preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const owner = mainWindow;

  if (saved?.maximized) mainWindow.maximize();
  // Normal bounds, so a window closed maximized comes back maximized over the
  // size it had before, and un-maximizing it lands there.
  owner.webContents.on("will-prevent-unload", (event) => {
    if (dialog.showMessageBoxSync(owner, { type: "warning", message: "Discard unsaved changes and close KubeDeck?", buttons: ["Keep editing", "Discard and close"], cancelId: 0, defaultId: 0 }) === 1)
      event.preventDefault();
  });
  mainWindow.on("close", () => {
    if (!mainWindow) return;
    writeWindowState(appDataRoot(), { bounds: mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() });
  });
  owner.once("closed", closeDetachedWindows);

  owner.webContents.setWindowOpenHandler(({ url, frameName, postBody }) => {
    const terminal = frameName.startsWith(TERMINAL_WINDOW_PREFIX);
    const prefix = terminal ? TERMINAL_WINDOW_PREFIX : LOG_WINDOW_PREFIX;
    if (
      url === "about:blank" &&
      !postBody &&
      frameName.startsWith(prefix) &&
      /^[a-f0-9-]{36}$/.test(frameName.slice(prefix.length)) &&
      !detachedWindows.has(frameName) &&
      (!terminal || [...detachedWindows.keys()].filter((name) => name.startsWith(TERMINAL_WINDOW_PREFIX)).length < MAX_TERMINAL_SESSIONS)
    ) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 1000,
          height: 640,
          minWidth: 480,
          minHeight: 320,
          backgroundColor: windowBackgroundColor(),
          ...(icon ? { icon } : {}),
        },
      };
    }
    if (isForwardedServiceUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  owner.webContents.on("did-create-window", (detachedWindow, { frameName }) => {
    detachedWindows.set(frameName, detachedWindow);
    // A pending xterm paint can still be scheduled in the window it just left.
    // Keep those frames running even if that window is covered or minimized.
    owner.webContents.backgroundThrottling = false;
    detachedWindow.webContents.backgroundThrottling = false;
    detachedWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    detachedWindow.webContents.on("will-frame-navigate", (event) => event.preventDefault());
    detachedWindow.on("close", (event) => {
      if (owner.isDestroyed() || owner.webContents.isCrashed()) return;
      event.preventDefault();
      owner.webContents.send("kubedeck:returnDetachedWindow", frameName);
    });
    detachedWindow.on("closed", () => {
      detachedWindows.delete(frameName);
      if (detachedWindows.size === 0 && !owner.isDestroyed() && !owner.webContents.isDestroyed()) owner.webContents.backgroundThrottling = true;
    });
  });
  owner.webContents.on("render-process-gone", closeDetachedWindows);
  owner.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) closeDetachedWindows();
  });

  const devUrl = resolveDevServerUrl();
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    await mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
  }
  mainWindow.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    logDesktop(`renderer console level=${level} ${message} ${sourceId}:${line}`);
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedRendererNavigation(url, devUrl)) event.preventDefault();
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function closeDetachedWindows() {
  for (const detachedWindow of detachedWindows.values()) detachedWindow.destroy();
}

function focusWindow(target: BrowserWindow) {
  if (target.isMinimized()) target.restore();
  target.focus();
}

ipcMain.on("kubedeck:detachedWindowAction", (event, name: string, action: DetachedWindowAction) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) return;
  const detachedWindow = detachedWindows.get(name);
  if (!detachedWindow) return;
  if (action === "focus") focusWindow(detachedWindow);
  if (action === "focusMain") focusWindow(mainWindow);
  if (action === "close") {
    const wasFocused = detachedWindow.isFocused();
    detachedWindow.destroy();
    if (wasFocused) focusWindow(mainWindow);
  }
});

function resolveDevServerUrl() {
  const value = process.env.VITE_DEV_SERVER_URL;
  if (!value || app.isPackaged) return "";
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(parsed.hostname)) {
      logDesktop(`ignored unsafe VITE_DEV_SERVER_URL=${value}`);
      return "";
    }
    return parsed.toString();
  } catch {
    logDesktop(`ignored invalid VITE_DEV_SERVER_URL=${value}`);
    return "";
  }
}

function isAllowedRendererNavigation(url: string, devUrl: string) {
  try {
    const target = new URL(url);
    if (target.protocol === "file:") return !devUrl && fileURLToPath(target) === path.join(__dirname, "../renderer/index.html");
    if (!devUrl) return false;
    const developmentOrigin = new URL(devUrl).origin;
    return target.origin === developmentOrigin;
  } catch {
    return false;
  }
}

// The window is now opened while the gateway is still starting, so the first
// call from the renderer can arrive before there is an address to hand back.
ipcMain.handle("kubedeck:getBackendAuth", async () => {
  if (gatewayReady) await gatewayReady;
  return { baseUrl: gatewayUrl, token: gatewaySessionToken };
});
ipcMain.handle("kubedeck:selectKubeconfig", async () => {
  const result = await dialog.showOpenDialog({
    title: "Select kubeconfig",
    defaultPath: readLastKubeconfigDirectory(appDataRoot()),
    properties: ["openFile"],
    filters: [{ name: "Kubeconfig", extensions: ["yaml", "yml", "config", "*"] }],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  rememberKubeconfigDirectory(appDataRoot(), result.filePaths[0]);
  return result.filePaths[0];
});
ipcMain.handle("kubedeck:openLogsFolder", async () => {
  await shell.openPath(logsDir());
});

ipcMain.handle("kubedeck:openAppFolder", async (_event, folder: AppFolder) => {
  if (!["root", "logs", "config", "kubeconfigs"].includes(folder)) {
    throw new Error("Unknown KubeDeck folder");
  }
  const target = appFolderPath(folder);
  if (folder === "config") {
    if (fs.existsSync(target)) {
      shell.showItemInFolder(target);
      return;
    }
    await shell.openPath(appDataRoot());
    return;
  }
  await shell.openPath(target);
});

ipcMain.handle("kubedeck:getDesktopInfo", () => ({
  appName: app.getName(),
  appVersion: app.getVersion(),
  electronVersion: process.versions.electron ?? "",
  chromeVersion: process.versions.chrome ?? "",
  nodeVersion: process.versions.node ?? "",
  platform: process.platform,
  arch: process.arch,
  isPackaged: app.isPackaged,
  paths: {
    root: appDataRoot(),
    logs: logsDir(),
    config: configFilePath(),
    kubeconfigs: kubeconfigsDir(),
  },
}));
// The renderer asks; nothing is fetched or installed without someone pressing
// something. `kubedeck:updateState` carries progress the other way.
ipcMain.handle("kubedeck:getUpdateState", () => updateController().state());
ipcMain.handle("kubedeck:checkForUpdates", () => updateController().check());
ipcMain.handle("kubedeck:downloadUpdate", () => updateController().download());
ipcMain.handle("kubedeck:installUpdate", () => updateController().install());
ipcMain.handle("kubedeck:openReleases", () => updateController().openReleases());
// A terminal pastes on right-click. navigator.clipboard.readText waits on a
// permission and on document focus, and can hang where neither arrives; the
// main process reads the clipboard directly.
ipcMain.handle("kubedeck:readClipboardText", () => clipboard.readText());

// Without an explicit AppUserModelID Windows groups the window under the host
// process, which shows the wrong taskbar icon and breaks pinning. The value
// must stay in sync with `appId` in electron-builder.yml.
if (process.platform === "win32") {
  app.setAppUserModelId("dev.kubedeck.app");
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null);
      logDesktop("desktop startup");
      // Starting the gateway first meant nothing at all was on screen until it
      // was listening. The window now opens alongside it and shows the boot
      // screen from `renderer/public/boot-screen.js`, which waits on the same
      // promise through `kubedeck:getBackendAuth`.
      gatewayReady = startNodeGateway();
      await Promise.all([gatewayReady, createWindow()]);
    })
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      logDesktop(`startup failed: ${message}`);
      dialog.showErrorBox("KubeDeck startup failed", message);
      app.quit();
    });
}

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length > 0) return;
  void createWindow().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    logDesktop(`window activation failed: ${message}`);
    dialog.showErrorBox("KubeDeck window failed", message);
  });
});

app.on("window-all-closed", () => {
  if (process.platform === "darwin") return;
  app.quit();
});

app.on("before-quit", (event) => {
  if (quitAfterGatewayShutdown) {
    closeDetachedWindows();
    return;
  }
  event.preventDefault();
  const win = mainWindow;
  if (win && !win.isDestroyed()) {
    const finish = () => app.quit();
    win.once("closed", finish);
    win.webContents.once("will-prevent-unload", (event) => {
      if (!event.defaultPrevented) win.off("closed", finish);
    });
    win.close();
    return;
  }
  logDesktop("desktop shutdown");
  void stopNodeGateway("before-quit").finally(() => {
    quitAfterGatewayShutdown = true;
    app.quit();
  });
});
