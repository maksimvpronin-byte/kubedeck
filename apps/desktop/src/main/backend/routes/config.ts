import type { IncomingMessage, ServerResponse } from "node:http";
import type { ApiKeyUpdate, AppConfig } from "@kubedeck/shared-types";
import type { AuditStore } from "../audit/auditStore";
import type { ConfigStore } from "../config/configStore";
import { withKubeconfigServers } from "../config/kubeconfigName";
import { writeError } from "../errors";
import { RequestBodyError, readJsonBody, writeJson } from "../http";
import { migratePlaintextLlmSecret } from "../security/migrateSecrets";
import type { SecretStore } from "../security/secretStore";
import { isRecord } from "../validation";

const SECRET_NAME = "llm-api-key" as const;

function settingsFromBody(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) {
    throw new Error("Request body must be an object");
  }

  const settings = body.settings;
  if (!isRecord(settings)) {
    throw new Error("settings must be an object");
  }

  return settings;
}

function apiKeyUpdateFromBody(body: unknown): ApiKeyUpdate {
  if (!isRecord(body) || body.apiKeyUpdate === undefined) {
    return { action: "keep" };
  }

  const update = body.apiKeyUpdate;
  if (!isRecord(update) || typeof update.action !== "string") {
    throw new Error("apiKeyUpdate must be an object with an action");
  }

  if (update.action === "keep") return { action: "keep" };
  if (update.action === "clear") return { action: "clear" };
  if (update.action === "replace") {
    if (typeof update.value !== "string" || !update.value.trim()) {
      throw new Error("apiKeyUpdate.value must be a non-empty string");
    }
    return { action: "replace", value: update.value };
  }

  throw new Error("apiKeyUpdate.action must be keep, replace or clear");
}

class SecretStorageUnavailableError extends Error {
  constructor() {
    super("System secret storage is unavailable");
  }
}

function applyApiKeyUpdate(secretStore: SecretStore, update: ApiKeyUpdate, endpoint: string): void {
  if (update.action === "keep") return;
  try {
    if (update.action === "replace") {
      secretStore.write(SECRET_NAME, update.value, endpoint);
    } else {
      secretStore.delete(SECRET_NAME);
    }
  } catch {
    throw new SecretStorageUnavailableError();
  }
}

// `connectedClusterIds` is runtime state, not configuration: it rides along on
// the config response because the rail already re-reads it after every change,
// and it is never written back to disk.
//
// Every response that carries a whole AppConfig goes through here. Saving
// settings used to serialise its own copy without this field, and the renderer
// replaced its config with that - so pressing Save made every cluster look
// disconnected while the backend carried on talking to them.
export function configResponse(config: AppConfig, connectedClusterIds: string[]): AppConfig {
  return { ...config, clusters: withKubeconfigServers(config.clusters), connectedClusterIds };
}

export function writeConfig(response: ServerResponse, configStore: ConfigStore, connectedClusterIds: string[] = []): void {
  writeJson(response, configResponse(configStore.load(), connectedClusterIds));
}

export async function writeSettings(
  request: IncomingMessage,
  response: ServerResponse,
  configStore: ConfigStore,
  auditStore: AuditStore,
  secretStore: SecretStore,
  connectedClusterIds: () => string[] = () => [],
  onModeChanged?: () => Promise<void>,
): Promise<void> {
  try {
    const body = await readJsonBody(request);
    const settings = settingsFromBody(body);
    const previousMode = onModeChanged ? configStore.load().settings.directApi : undefined;
    const apiKeyUpdate = apiKeyUpdateFromBody(body);
    if (apiKeyUpdate.action === "keep" && secretStore.has(SECRET_NAME) && (!isRecord(settings.llm) || configStore.load().settings.llm.baseUrl.trim() !== String(settings.llm.baseUrl ?? "").trim()))
      throw new Error("Clear or replace the API key before changing the LLM URL");

    // The key changes before the settings are validated and saved, because
    // apiKeyConfigured is saved with them. A save that is then refused puts
    // the previous key back, so a rejected form leaves both as they were.
    let previousEndpoint: string | undefined;
    let previousKey: string | null = null;
    if (apiKeyUpdate.action !== "keep" && secretStore.has(SECRET_NAME)) {
      // The encrypted file can be removed even when the OS cannot decrypt it.
      // Require a usable rollback value before changing an existing key.
      try {
        if (secretStore.isAvailable()) {
          const previous = secretStore.entry(SECRET_NAME);
          previousKey = previous.value;
          previousEndpoint = previous.endpoint;
        }
      } catch {
        throw new SecretStorageUnavailableError();
      }
      if (!previousKey) throw new SecretStorageUnavailableError();
    }
    applyApiKeyUpdate(secretStore, apiKeyUpdate, isRecord(settings.llm) ? String(settings.llm.baseUrl ?? "").trim() : "");

    if (isRecord(settings.llm)) {
      settings.llm.apiKeyConfigured = secretStore.has(SECRET_NAME);
    }

    let updated: AppConfig;
    try {
      updated = configStore.updateSettings(settings);
    } catch (error) {
      if (apiKeyUpdate.action !== "keep") {
        try {
          if (previousKey === null) secretStore.delete(SECRET_NAME);
          else secretStore.write(SECRET_NAME, previousKey, previousEndpoint);
        } catch {
          // The original error is the one worth reporting.
        }
      }
      throw error;
    }

    // A committed user choice supersedes any pending legacy credential.
    if (apiKeyUpdate.action !== "keep") migratePlaintextLlmSecret(configStore.paths.root, secretStore, true);

    auditStore.append({
      action: "settings.update",
      status: "success",
      message: "Application settings updated",
    });

    if (onModeChanged && previousMode !== updated.settings.directApi) await onModeChanged();
    writeJson(response, configResponse(updated, connectedClusterIds()));
  } catch (error) {
    const message = error instanceof RequestBodyError ? error.message : error instanceof Error ? error.message : String(error);

    auditStore.append({
      action: "settings.update",
      status: "failed",
      message,
    });

    const code = error instanceof SecretStorageUnavailableError ? "SECRET_STORAGE_UNAVAILABLE" : "INVALID_SETTINGS";
    writeError(response, 400, code, message);
  }
}
