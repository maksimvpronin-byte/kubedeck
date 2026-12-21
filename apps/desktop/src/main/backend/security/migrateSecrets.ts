import fs from "node:fs";
import path from "node:path";
import type { SecretStore } from "./secretStore";

export interface SecretMigrationResult {
  migrated: boolean;
  blocked: boolean;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function secureRewrite(filePath: string, value: unknown): void {
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(temporary, filePath);
  if (process.platform !== "win32") fs.chmodSync(filePath, 0o600);
}

function extractSecret(value: unknown): string {
  const llm = record(record(record(value)?.settings)?.llm);
  const apiKey = typeof llm?.apiKey === "string" ? llm.apiKey.trim() : "";
  return apiKey;
}

function scrubSecret(value: unknown, configured: boolean): unknown {
  const llm = record(record(record(value)?.settings)?.llm);
  if (!llm) return value;
  delete llm.apiKey;
  llm.apiKeyConfigured = configured;
  return value;
}

function knownFiles(appDataRoot: string): string[] {
  const files = ["config.json", "config.backup.json", "config.broken.json"].map((name) => path.join(appDataRoot, name));
  const tempPattern = /^config\.json\.\d+\.\d+\.tmp$/;
  if (fs.existsSync(appDataRoot)) {
    for (const name of fs.readdirSync(appDataRoot)) {
      if (tempPattern.test(name) || /^config\.broken\.[a-f0-9-]+\.json$/.test(name)) files.push(path.join(appDataRoot, name));
    }
  }
  return files;
}

export function migratePlaintextLlmSecret(appDataRoot: string, secretStore: SecretStore, explicitKeyChange = false): SecretMigrationResult {
  const marker = path.join(appDataRoot, "secrets", "migration-v1.json");
  const completed = fs.existsSync(marker);

  const pending = path.join(appDataRoot, "secrets", "pending-llm.json");
  let plaintext = "";
  const parsed: Array<{ filePath: string; value: unknown }> = [];
  for (const filePath of [...knownFiles(appDataRoot), pending]) {
    const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    // Truncated JSON may still contain credentials. Restrict access before parsing.
    if (process.platform !== "win32" && stat.mode & 0o077) fs.chmodSync(filePath, 0o600);
    try {
      const value = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (!plaintext) plaintext = extractSecret(value);
      parsed.push({ filePath, value });
    } catch {
      // Invalid recovery copies remain untouched; ConfigStore handles them on load.
    }
  }

  function markCompleted() {
    if (completed) return;
    fs.mkdirSync(path.dirname(marker), { recursive: true, mode: 0o700 });
    secureRewrite(marker, { version: 1, completedAt: new Date().toISOString() });
  }

  // Persist an explicit choice before cleanup so interrupted cleanup cannot
  // reactivate a cleared credential. First-time migration commits at the end.
  if (explicitKeyChange || !plaintext) markCompleted();
  if (!plaintext) return { migrated: false, blocked: false };

  // A previous attempt may have saved the key and scrubbed config.json
  // before reaching the older recovery copies or writing the marker.
  const primary = parsed.find((item) => item.filePath === path.join(appDataRoot, "config.json"));
  const staged = parsed.find((item) => item.filePath === pending);
  // The encrypted credential is authoritative even if the marker was lost.
  const recovering = secretStore.has("llm-api-key");
  let available = secretStore.isAvailable();
  if (available && recovering) {
    try {
      available = Boolean(secretStore.read("llm-api-key").trim());
    } catch {
      available = false;
    }
  }
  if (!available && !explicitKeyChange && !completed) {
    // Ordinary profile saves rotate config.backup.json and strip legacy keys.
    // Keep only the pending credential and its original provider outside rotation.
    const source = primary ?? parsed.find((item) => item.filePath === path.join(appDataRoot, "config.backup.json"));
    const apiKey = extractSecret(source?.value);
    if (apiKey && !staged && !recovering) {
      const baseUrl = record(record(record(source?.value)?.settings)?.llm)?.baseUrl;
      fs.mkdirSync(path.dirname(pending), { recursive: true, mode: 0o700 });
      secureRewrite(pending, { settings: { llm: { apiKey, baseUrl } } });
    }
    return { migrated: false, blocked: true };
  }

  // Only the active configuration can authorize use of a provider key.
  const active = extractSecret(primary?.value) ? primary : (staged ?? primary ?? parsed.find((item) => item.filePath === path.join(appDataRoot, "config.backup.json")));
  const activeKey = extractSecret(active?.value);
  const endpoint = record(record(record(active?.value)?.settings)?.llm)?.baseUrl;
  if (!explicitKeyChange && !completed && !recovering && activeKey) secretStore.write("llm-api-key", activeKey, typeof endpoint === "string" ? endpoint.trim() : "");
  for (const item of parsed) {
    if (item.filePath !== pending && extractSecret(item.value)) secureRewrite(item.filePath, scrubSecret(item.value, secretStore.has("llm-api-key")));
  }

  if (!explicitKeyChange) markCompleted();
  if (staged) fs.unlinkSync(pending);
  return { migrated: true, blocked: false };
}
