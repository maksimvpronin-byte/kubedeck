import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isMap, isSeq, parseDocument } from "yaml";
import { normalizeClusterLabel } from "../../../shared/clusterLabel";
import { normalizeLogLimits } from "../../../shared/logLimits";
import { isRecord } from "../validation";
import { kubeconfigClusterName, MAX_KUBECONFIG_BYTES } from "./kubeconfigName";
import { type AppPaths, ensureAppPaths } from "./paths";
import type { AppConfig, Cluster, Language, LlmSettings, Settings, SshAuthMethod, SshSettings, Theme } from "./types";

const LANGUAGES = new Set<Language>(["system", "ru", "en"]);
const THEMES = new Set<Theme>(["system", "light", "midnight", "nord", "forest", "plum", "mocha", "graphite", "deepblue"]);
const SSH_AUTH_METHODS = new Set<SshAuthMethod>(["agent", "password", "privateKey"]);

function utcNow(): string {
  return new Date().toISOString();
}

const CLUSTER_PATH_FIELDS = ["certificate-authority"];
const USER_PATH_FIELDS = ["client-certificate", "client-key", "tokenFile"];

// A kubeconfig resolves its relative file references against its own
// directory. Imported, it is copied into KubeDeck's directory, where a
// `certificate-authority: ca.crt` would point at nothing - for the direct API
// client and for kubectl alike. Such paths are made absolute against where the
// file came from; the rest of the document, comments included, is kept as is.
// Null when nothing needs rewriting or the text is not YAML a copy can fix.
export function kubeconfigWithAbsolutePaths(text: string, baseDir: string): string | null {
  let document: ReturnType<typeof parseDocument>;
  try {
    document = parseDocument(text);
  } catch {
    return null;
  }
  if (document.errors.length > 0) return null;
  let changed = false;
  const absolutize = (map: unknown, field: string, onlyWithSeparator = false) => {
    if (!isMap(map)) return;
    const value = map.get(field);
    if (typeof value !== "string" || !value.trim() || path.isAbsolute(value)) return;
    // An exec command without a separator is looked up on PATH, not on disk.
    if (onlyWithSeparator && !/[\\/]/.test(value)) return;
    map.set(field, path.resolve(baseDir, value));
    changed = true;
  };
  const entries = (key: string, inner: string) => {
    const list = document.get(key);
    return isSeq(list) ? list.items.map((item) => (isMap(item) ? item.get(inner) : null)) : [];
  };
  for (const cluster of entries("clusters", "cluster")) {
    for (const field of CLUSTER_PATH_FIELDS) absolutize(cluster, field);
  }
  for (const user of entries("users", "user")) {
    for (const field of USER_PATH_FIELDS) absolutize(user, field);
    if (isMap(user)) absolutize(user.get("exec"), "command", true);
  }
  return changed ? document.toString() : null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asFiniteNumber(value: unknown, fallback: number): number {
  const numberValue = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numberValue) ? numberValue : fallback;
}

function asInteger(value: unknown, fallback: number): number {
  return Math.trunc(asFiniteNumber(value, fallback));
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export function defaultLlmSettings(): LlmSettings {
  return {
    enabled: false,
    provider: "openai_compatible",
    baseUrl: "",
    model: "",
    apiKeyConfigured: false,
    temperature: 0.2,
    timeoutSeconds: 60,
    maxContextChars: 60000,
    maxOutputTokens: 4096,
  };
}

export function defaultSshSettings(): SshSettings {
  return {
    defaultUsername: "",
    defaultPort: 22,
    defaultAuthMethod: "agent",
    useJumpHost: false,
    jumpHost: "",
    jumpPort: 22,
    jumpUsername: "",
    jumpAuthMethod: "agent",
  };
}

export function defaultSettings(): Settings {
  return {
    kubectlPath: String(process.env.KUBEDECK_KUBECTL_PATH ?? "").trim() || "kubectl",
    language: "system",
    theme: "system",
    refreshIntervalSeconds: 10,
    logsTailLines: 500,
    logHistory: normalizeLogLimits(undefined),
    restartProblemThreshold: 3,
    terminalFontSize: 13,
    logsSince: "",
    directApi: true,
    llm: defaultLlmSettings(),
    ssh: defaultSshSettings(),
  };
}

export function defaultConfig(): AppConfig {
  return {
    clusters: [],
    settings: defaultSettings(),
  };
}

function normalizeLlmSettings(value: unknown): LlmSettings {
  const input = isRecord(value) ? value : {};
  return {
    enabled: asBoolean(input.enabled, false),
    provider: "openai_compatible",
    baseUrl: asString(input.baseUrl).trim(),
    model: asString(input.model).trim(),
    apiKeyConfigured: asBoolean(input.apiKeyConfigured, false),
    temperature: clamp(asFiniteNumber(input.temperature, 0.2), 0, 2),
    timeoutSeconds: clamp(asInteger(input.timeoutSeconds, 60), 1, 600),
    maxContextChars: clamp(asInteger(input.maxContextChars, 60000), 1000, 250000),
    maxOutputTokens: asInteger(input.maxOutputTokens, 4096),
  };
}

function normalizeSshSettings(value: unknown): SshSettings {
  const input = isRecord(value) ? value : {};
  const defaultPort = asInteger(input.defaultPort, 22);
  const jumpPort = asInteger(input.jumpPort, 22);

  if (defaultPort < 1 || defaultPort > 65535) {
    throw new Error("SSH default port must be between 1 and 65535");
  }
  if (jumpPort < 1 || jumpPort > 65535) {
    throw new Error("SSH jump port must be between 1 and 65535");
  }

  const defaultAuthMethod = asString(input.defaultAuthMethod, "agent") as SshAuthMethod;
  const jumpAuthMethod = asString(input.jumpAuthMethod, "agent") as SshAuthMethod;

  if (!SSH_AUTH_METHODS.has(defaultAuthMethod)) {
    throw new Error("Invalid SSH default authentication method");
  }
  if (!SSH_AUTH_METHODS.has(jumpAuthMethod)) {
    throw new Error("Invalid SSH jump authentication method");
  }

  return {
    defaultUsername: asString(input.defaultUsername).trim(),
    defaultPort,
    defaultAuthMethod,
    useJumpHost: asBoolean(input.useJumpHost, false),
    jumpHost: asString(input.jumpHost).trim(),
    jumpPort,
    jumpUsername: asString(input.jumpUsername).trim(),
    jumpAuthMethod,
  };
}

export function normalizeSettings(value: unknown): Settings {
  if (!isRecord(value)) {
    throw new Error("settings must be an object");
  }

  const defaults = defaultSettings();
  const language = asString(value.language, defaults.language) as Language;
  const storedTheme = asString(value.theme, defaults.theme);
  const theme = (storedTheme === "dark" ? "midnight" : THEMES.has(storedTheme as Theme) ? storedTheme : "midnight") as Theme;

  if (!LANGUAGES.has(language)) {
    throw new Error(`Unsupported language: ${language}`);
  }
  return {
    kubectlPath: asString(value.kubectlPath, defaults.kubectlPath).trim(),
    language,
    theme,
    refreshIntervalSeconds: asInteger(value.refreshIntervalSeconds, defaults.refreshIntervalSeconds),
    logHistory: normalizeLogLimits(value.logHistory),
    logsTailLines: asInteger(value.logsTailLines, defaults.logsTailLines),
    restartProblemThreshold: asInteger(value.restartProblemThreshold, defaults.restartProblemThreshold),
    terminalFontSize: asInteger(value.terminalFontSize, defaults.terminalFontSize),
    logsSince: asString(value.logsSince, defaults.logsSince),
    directApi: asBoolean(value.directApi, defaults.directApi),
    llm: normalizeLlmSettings(value.llm),
    ssh: normalizeSshSettings(value.ssh),
  };
}

function normalizeCluster(value: unknown): Cluster {
  if (!isRecord(value)) {
    throw new Error("cluster must be an object");
  }

  const id = asString(value.id).trim();
  const displayName = asString(value.displayName).trim();
  const kubeconfigPath = asString(value.kubeconfigPath).trim();

  if (!id || !displayName || !kubeconfigPath) {
    throw new Error("cluster id, displayName and kubeconfigPath are required");
  }

  const railLabel = normalizeClusterLabel(asString(value.railLabel));
  return {
    id,
    displayName,
    ...(railLabel ? { railLabel } : {}),
    kubeconfigPath,
    lastOpened: asBoolean(value.lastOpened, false),
    createdAt: asString(value.createdAt, utcNow()),
    updatedAt: asString(value.updatedAt, utcNow()),
  };
}

class DuplicateClusterIdError extends Error {}

export function normalizeConfig(value: unknown): AppConfig {
  if (!isRecord(value)) {
    throw new Error("config must be an object");
  }

  const rawClusters = value.clusters;
  if (rawClusters !== undefined && !Array.isArray(rawClusters)) {
    throw new Error("clusters must be an array");
  }

  const clusters = (rawClusters ?? []).map(normalizeCluster);
  if (new Set(clusters.map((cluster) => cluster.id)).size !== clusters.length) {
    throw new DuplicateClusterIdError("Duplicate cluster ID in config.json");
  }

  return {
    clusters,
    settings: normalizeSettings(value.settings ?? defaultSettings()),
  };
}

export function validateKubectlPath(value: string): void {
  const text = String(value ?? "").trim();
  if (!text) {
    throw new Error("kubectlPath must not be empty");
  }

  if (text === "kubectl" || text === "kubectl.exe") {
    return;
  }

  const fileName = path.basename(text).toLowerCase();
  if (fileName !== "kubectl" && fileName !== "kubectl.exe") {
    throw new Error("kubectlPath must point to kubectl or kubectl.exe");
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(text);
  } catch {
    throw new Error(`kubectlPath does not exist: ${text}`);
  }

  if (!stat.isFile()) {
    throw new Error(`kubectlPath does not exist: ${text}`);
  }
}

export class ClusterNotFoundError extends Error {
  constructor(readonly clusterId: string) {
    super(`Cluster not found: ${clusterId}`);
  }
}

export class InvalidClusterOrderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidClusterOrderError";
  }
}

export class KubeconfigEditError extends Error {
  constructor(
    readonly code: "KUBECONFIG_CONFLICT" | "KUBECONFIG_NOT_EDITABLE" | "KUBECONFIG_TOO_LARGE" | "KUBECONFIG_UNREADABLE" | "INVALID_KUBECONFIG",
    message: string,
  ) {
    super(message);
    this.name = "KubeconfigEditError";
  }
}

export { MAX_KUBECONFIG_BYTES };

function managedPath(pathname: string, baseDirectory: string): boolean {
  // rename and unlink operate on the directory entry, not its symlink target.
  // Both the entry and its sibling backup must be inside managed storage.
  try {
    if (!fs.lstatSync(pathname).isFile()) return false;
    const relative = path.relative(fs.realpathSync.native(baseDirectory), fs.realpathSync.native(path.dirname(pathname)));
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}

function referencedByProfile(file: string, profiles: Cluster[]): boolean {
  try {
    const target = fs.statSync(file, { throwIfNoEntry: false });
    return profiles.some(({ kubeconfigPath }) => {
      if (path.relative(file, kubeconfigPath) === "") return true;
      if (!target) return false;
      const other = fs.statSync(kubeconfigPath, { throwIfNoEntry: false });
      return other?.dev === target.dev && other.ino === target.ino;
    });
  } catch {
    // If ownership is uncertain, keep the file intact.
    return true;
  }
}

export function uniqueClusterName(name: string, clusters: Cluster[]): string {
  const taken = new Set(clusters.map((cluster) => cluster.displayName.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  let index = 2;
  while (taken.has(`${name} (${index})`.toLowerCase())) index += 1;
  return `${name} (${index})`;
}

function readBackup(root: string): AppConfig | null {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(root, "config.backup.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    // A temporary read failure must not let defaults replace a valid backup.
    throw error;
  }
  try {
    return normalizeConfig(JSON.parse(raw));
  } catch (cause) {
    // Saving defaults would overwrite this last copy on the next settings change.
    throw new Error("Cannot recover profiles. Repair config.backup.json before restarting KubeDeck.", { cause });
  }
}

interface ConfigCacheEntry {
  dev: number;
  ino: number;
  ctimeMs: number;
  mtimeMs: number;
  size: number;
  value: AppConfig;
}

export class ConfigStore {
  readonly paths: AppPaths;
  // Every kubectl invocation resolves its cluster through `load()`, so this
  // file was read, parsed and normalized hundreds of times for one nodes table.
  // The cache is dropped by `save()` for this process, and validated against
  // the file stamp so a second instance - or a hand-edited file - is still
  // noticed.
  private cache: ConfigCacheEntry | null = null;

  constructor(rootOverride?: string) {
    this.paths = ensureAppPaths(rootOverride);
    if (!fs.existsSync(this.paths.config)) {
      this.save(readBackup(this.paths.root) ?? defaultConfig(), false);
    }
  }

  private configStamp(): Omit<ConfigCacheEntry, "value"> | null {
    try {
      const stat = fs.statSync(this.paths.config);
      const { dev, ino, ctimeMs, mtimeMs, size } = stat;
      return { dev, ino, ctimeMs, mtimeMs, size };
    } catch {
      return null;
    }
  }

  load(): AppConfig {
    const stamp = this.configStamp();
    // Callers own what they get back - `updateSettings` and the cluster
    // mutations write into it before saving - so the cached value is never
    // handed out itself.
    // Atomic replacements can preserve both size and modification time.
    if (
      stamp &&
      this.cache &&
      this.cache.dev === stamp.dev &&
      this.cache.ino === stamp.ino &&
      this.cache.ctimeMs === stamp.ctimeMs &&
      this.cache.mtimeMs === stamp.mtimeMs &&
      this.cache.size === stamp.size
    ) {
      return structuredClone(this.cache.value);
    }

    let raw: string;
    try {
      raw = fs.readFileSync(this.paths.config, "utf8");
    } catch (error) {
      this.cache = null;
      throw error;
    }

    try {
      const value = normalizeConfig(JSON.parse(raw));
      this.cache = stamp ? { ...stamp, value: structuredClone(value) } : null;
      return value;
    } catch (error) {
      // A backup could resolve the ambiguous ID to a different cluster.
      if (error instanceof DuplicateClusterIdError) throw error;
      const brokenPath = path.join(this.paths.root, "config.broken.json");
      const recovered = readBackup(this.paths.root);
      // Never replace the primary until its recoverable bytes are safely archived.
      const archive = fs.lstatSync(brokenPath, { throwIfNoEntry: false })?.isFile() ? path.join(this.paths.root, `config.broken.${randomUUID()}.json`) : brokenPath;
      fs.copyFileSync(this.paths.config, archive, fs.constants.COPYFILE_EXCL);
      if (process.platform !== "win32") fs.chmodSync(archive, 0o600);

      // save replaces the damaged primary by renaming a complete temporary file.
      return this.save(recovered ?? defaultConfig(), false);
    }
  }

  save(config: AppConfig, createBackup = true): AppConfig {
    // The write lands within the same millisecond as its own stat often enough
    // that the stamp alone cannot be trusted for this process.
    this.cache = null;
    const normalized = normalizeConfig(config);
    const serialized = `${JSON.stringify(normalized, null, 2)}\n`;
    const temporaryPath = `${this.paths.config}.${process.pid}.${Date.now()}.tmp`;
    const backupPath = path.join(this.paths.root, "config.backup.json");

    fs.writeFileSync(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });

    try {
      if (createBackup && fs.existsSync(this.paths.config)) {
        // A backup may have been hard-linked into a snapshot. Replace its
        // directory entry only once a complete private copy is available.
        const stagedBackup = `${backupPath}.${randomUUID()}.tmp`;
        try {
          fs.writeFileSync(stagedBackup, fs.readFileSync(this.paths.config), { mode: 0o600, flag: "wx" });
          fs.renameSync(stagedBackup, backupPath);
        } catch (error) {
          fs.rmSync(stagedBackup, { force: true });
          throw error;
        }
      }
      if (process.platform !== "win32") fs.chmodSync(temporaryPath, 0o600);
      fs.renameSync(temporaryPath, this.paths.config);
    } catch (error) {
      fs.rmSync(temporaryPath, { force: true });
      throw error;
    }

    return normalized;
  }

  updateSettings(value: unknown): AppConfig {
    const settings = normalizeSettings(value);
    validateKubectlPath(settings.kubectlPath);

    const config = this.load();
    config.settings = settings;
    return this.save(config);
  }

  listClusters(): Cluster[] {
    return this.load().clusters;
  }

  reorderClusters(clusterIds: string[]): Cluster[] {
    const config = this.load();
    const currentIds = config.clusters.map((cluster) => cluster.id);
    const requestedIds = clusterIds.map((clusterId) => String(clusterId).trim());
    const requestedSet = new Set(requestedIds);

    if (requestedIds.some((clusterId) => !clusterId)) {
      throw new InvalidClusterOrderError("clusterIds must contain non-empty strings");
    }
    if (requestedSet.size !== requestedIds.length) {
      throw new InvalidClusterOrderError("clusterIds must not contain duplicates");
    }
    if (requestedIds.length !== currentIds.length || currentIds.some((clusterId) => !requestedSet.has(clusterId))) {
      throw new InvalidClusterOrderError("clusterIds must contain every configured cluster exactly once");
    }

    const byId = new Map(config.clusters.map((cluster) => [cluster.id, cluster]));
    config.clusters = requestedIds.map((clusterId) => {
      const cluster = byId.get(clusterId);
      if (!cluster) {
        throw new InvalidClusterOrderError(`Unknown cluster id: ${clusterId}`);
      }
      return cluster;
    });
    return this.save(config).clusters;
  }

  getCluster(clusterId: string, config = this.load()): Cluster {
    const cluster = config.clusters.find((item) => item.id === clusterId);
    if (!cluster) {
      throw new ClusterNotFoundError(clusterId);
    }
    return cluster;
  }

  lastOpenedCluster(): Cluster | null {
    return this.load().clusters.find((cluster) => cluster.lastOpened) ?? null;
  }

  markOpened(clusterId: string): Cluster {
    const config = this.load();
    const selected = this.getCluster(clusterId, config);

    for (const cluster of config.clusters) {
      cluster.lastOpened = cluster.id === clusterId;
      if (cluster.id === clusterId) {
        cluster.updatedAt = utcNow();
      }
    }

    this.save(config);
    return selected;
  }

  importCluster(sourcePath: string, displayName?: string): Cluster {
    const source = path.resolve(sourcePath);
    let stat: fs.Stats;

    try {
      stat = fs.statSync(source);
    } catch {
      throw new Error(`Kubeconfig file not found: ${sourcePath}`);
    }

    if (!stat.isFile()) {
      throw new Error(`Kubeconfig file not found: ${sourcePath}`);
    }

    const clusterId = randomUUID();
    const target = path.join(this.paths.kubeconfigs, `${clusterId}.yaml`);

    const now = utcNow();
    const requestedName = typeof displayName === "string" ? displayName.trim() : "";
    const cluster: Cluster = {
      id: clusterId,
      displayName: requestedName || this.importedClusterName(source, stat) || path.parse(source).name,
      kubeconfigPath: target,
      lastOpened: false,
      createdAt: now,
      updatedAt: now,
    };

    // copyFileSync inherits the source mode. Stage inside a private directory
    // until the credential file has owner-only permissions.
    const staging = fs.mkdtempSync(path.join(this.paths.kubeconfigs, ".import-"));
    const temporaryTarget = path.join(staging, "config");
    try {
      const relocated = stat.size <= MAX_KUBECONFIG_BYTES ? kubeconfigWithAbsolutePaths(fs.readFileSync(source, "utf8"), path.dirname(source)) : null;
      if (relocated === null) {
        fs.copyFileSync(source, temporaryTarget);
        if (process.platform !== "win32") fs.chmodSync(temporaryTarget, 0o600);
      } else fs.writeFileSync(temporaryTarget, relocated, { encoding: "utf8", mode: 0o600 });
      fs.renameSync(temporaryTarget, target);

      const config = this.load();
      // A name taken from the kubeconfig repeats when the same file is imported
      // twice, and two rail buttons and two cards that read the same cannot be
      // told apart. A name somebody typed is kept as typed.
      if (!requestedName) cluster.displayName = uniqueClusterName(cluster.displayName, config.clusters);
      config.clusters.push(cluster);
      this.save(config);
      return cluster;
    } catch (error) {
      fs.rmSync(target, { force: true });
      throw error;
    } finally {
      try {
        fs.rmSync(staging, { recursive: true, force: true });
      } catch {
        // Cleanup must not report a committed import as failed.
      }
    }
  }

  // A file too large to be a kubeconfig, or one that cannot be read, is still
  // imported as before; it only goes by its file name.
  private importedClusterName(source: string, stat: fs.Stats): string {
    if (stat.size > MAX_KUBECONFIG_BYTES) return "";
    try {
      return kubeconfigClusterName(fs.readFileSync(source, "utf8"));
    } catch {
      return "";
    }
  }

  renameCluster(clusterId: string, displayName: string, railLabel?: string): Cluster {
    const config = this.load();
    const cluster = this.getCluster(clusterId, config);
    cluster.displayName = displayName.trim() || cluster.displayName;
    if (railLabel !== undefined) {
      const label = normalizeClusterLabel(railLabel);
      if (label) cluster.railLabel = label;
      else delete cluster.railLabel;
    }
    cluster.updatedAt = utcNow();
    this.save(config);
    return cluster;
  }

  removeCluster(clusterId: string): { cluster: Cluster; removedManagedFile: boolean } {
    const config = this.load();
    const cluster = this.getCluster(clusterId, config);
    config.clusters = config.clusters.filter((item) => item.id !== clusterId);
    this.save(config);

    let removedManagedFile = false;
    if (managedPath(cluster.kubeconfigPath, this.paths.kubeconfigs) && !referencedByProfile(cluster.kubeconfigPath, config.clusters)) {
      const stat = fs.statSync(cluster.kubeconfigPath);
      if (stat.isFile()) {
        try {
          fs.unlinkSync(cluster.kubeconfigPath);
          removedManagedFile = true;
          const backup = cluster.kubeconfigPath + ".bak";
          if (path.resolve(cluster.kubeconfigPath) === path.resolve(this.paths.kubeconfigs, cluster.id + ".yaml") && !referencedByProfile(backup, config.clusters)) fs.rmSync(backup, { force: true });
        } catch {
          // The cluster is already removed from config; keep the orphaned managed copy recoverable.
        }
      }
    }

    return { cluster, removedManagedFile };
  }

  // Only the copies KubeDeck owns inside app-data may be rewritten. A kubeconfig
  // referenced from anywhere else stays read-only, so the editor can never write
  // outside the application directory.
  private editableKubeconfig(clusterId: string): { cluster: Cluster; editable: boolean } {
    const config = this.load();
    const cluster = this.getCluster(clusterId, config);
    const others = config.clusters.filter((item) => item.id !== clusterId);
    const editable =
      managedPath(cluster.kubeconfigPath, this.paths.kubeconfigs) && !referencedByProfile(cluster.kubeconfigPath, others) && !referencedByProfile(cluster.kubeconfigPath + ".bak", others);
    return { cluster, editable };
  }

  readKubeconfig(clusterId: string): { path: string; editable: boolean; content: string; revision: string; sizeBytes: number } {
    const { cluster, editable } = this.editableKubeconfig(clusterId);

    let stat: fs.Stats;
    try {
      stat = fs.statSync(cluster.kubeconfigPath);
    } catch {
      throw new KubeconfigEditError("KUBECONFIG_UNREADABLE", "Kubeconfig file is missing or unreadable");
    }
    if (!stat.isFile()) {
      throw new KubeconfigEditError("KUBECONFIG_UNREADABLE", "Kubeconfig path is not a file");
    }
    if (stat.size > MAX_KUBECONFIG_BYTES) {
      throw new KubeconfigEditError("KUBECONFIG_TOO_LARGE", `Kubeconfig is larger than ${MAX_KUBECONFIG_BYTES} bytes and cannot be edited here`);
    }

    const bytes = fs.readFileSync(cluster.kubeconfigPath);
    return { path: cluster.kubeconfigPath, editable, content: bytes.toString("utf8"), revision: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length };
  }

  writeKubeconfig(
    clusterId: string,
    content: string,
    revision: string,
    identity?: { displayName: string; railLabel: string },
    onReplaced?: () => void,
  ): { cluster: Cluster; path: string; sizeBytes: number; backupPath: string } {
    const { cluster, editable } = this.editableKubeconfig(clusterId);
    if (!editable) {
      throw new KubeconfigEditError("KUBECONFIG_NOT_EDITABLE", "Editing requires a managed kubeconfig and backup exclusive to this profile.");
    }

    const sizeBytes = Buffer.byteLength(content, "utf8");
    if (sizeBytes > MAX_KUBECONFIG_BYTES) {
      throw new KubeconfigEditError("KUBECONFIG_TOO_LARGE", `Kubeconfig must not exceed ${MAX_KUBECONFIG_BYTES} bytes`);
    }

    const target = cluster.kubeconfigPath;
    const backupPath = `${target}.bak`;
    const temporaryTarget = target + "." + randomUUID() + ".tmp";
    const temporaryBackup = temporaryTarget + ".bak";
    const config = this.load();
    const stored = this.getCluster(clusterId, config);
    if (identity) {
      stored.displayName = identity.displayName.trim() || stored.displayName;
      const label = normalizeClusterLabel(identity.railLabel);
      if (label) stored.railLabel = label;
      else delete stored.railLabel;
    }
    stored.updatedAt = utcNow();
    const previousBackup = temporaryTarget + ".previous";
    let preserved = false;
    let rotated = false;
    let replaced = false;
    // Compare the exact bytes captured for rollback, before replacing either file.
    try {
      fs.writeFileSync(temporaryTarget, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
      fs.copyFileSync(target, temporaryBackup, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(temporaryBackup, 0o600);
      if (!revision || fs.statSync(temporaryBackup).size > MAX_KUBECONFIG_BYTES || createHash("sha256").update(fs.readFileSync(temporaryBackup)).digest("hex") !== revision) {
        throw new KubeconfigEditError("KUBECONFIG_CONFLICT", "Kubeconfig changed since it was opened. Copy your edits and reopen the file.");
      }
      // Keep the last known backup until both the file and profile are committed.
      if (fs.lstatSync(backupPath, { throwIfNoEntry: false })) {
        fs.linkSync(backupPath, previousBackup);
        preserved = true;
      }
      fs.renameSync(temporaryBackup, backupPath);
      rotated = true;
      fs.renameSync(temporaryTarget, target);
      replaced = true;
      onReplaced?.();
      this.save(config);
    } catch (error) {
      if (replaced) fs.renameSync(backupPath, target);
      if (preserved && rotated) fs.renameSync(previousBackup, backupPath);
      else if (preserved) fs.unlinkSync(previousBackup);
      else if (rotated && !replaced) fs.unlinkSync(backupPath);
      fs.rmSync(temporaryTarget, { force: true });
      fs.rmSync(temporaryBackup, { force: true });
      throw error;
    }

    if (preserved) {
      try {
        fs.unlinkSync(previousBackup);
      } catch {
        // Both writes committed. Cleanup failure must not prompt a second save.
      }
    }

    return { cluster: stored, path: target, sizeBytes, backupPath };
  }
}
