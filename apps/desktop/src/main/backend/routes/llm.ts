import type { IncomingMessage, ServerResponse } from "node:http";
import type { ConfigStore } from "../config/configStore";
import type { ApiKeyUpdate, LlmSettings } from "../config/types";
import { writeError } from "../errors";
import { writeJson } from "../http";
import { chatCompletion, LlmClientError, type ResolvedLlmSettings, validateLlmSettings } from "../llm/client";
import { buildResourceContext } from "../llm/context";
import { buildUserPrompt, SYSTEM_PROMPT } from "../llm/prompts";
import type { LlmAnalyzeResourceRequest, LlmMessage, LlmPromptBuildResult, LlmTestRequest } from "../llm/types";
import type { SecretStore } from "../security/secretStore";
import { isRecord, RequestValidationError } from "../validation";

const SECRET_NAME = "llm-api-key" as const;

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const MAX_IDENTITY_CHARS = 512;
const MAX_USER_REQUEST_CHARS = 20_000;

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function requiredString(value: unknown, field: string, maximum = MAX_IDENTITY_CHARS): string {
  const text = asString(value).trim();
  if (!text) {
    throw new RequestValidationError(400, "INVALID_LLM_REQUEST", `${field} is required`);
  }
  if (text.length > maximum) {
    throw new RequestValidationError(400, "INVALID_LLM_REQUEST", `${field} must be at most ${maximum} characters`);
  }
  return text;
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_REQUEST_BYTES) {
      throw new RequestValidationError(413, "REQUEST_TOO_LARGE", `LLM request body exceeds ${MAX_REQUEST_BYTES} bytes`);
    }
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RequestValidationError(400, "INVALID_JSON", "Request body must be valid JSON");
  }
}

function normalizeAnalyzeRequest(value: unknown): LlmAnalyzeResourceRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError(400, "INVALID_LLM_REQUEST", "Request body must be an object");
  }
  if (Object.hasOwn(value, "logs") || Object.hasOwn(value, "previousLogs")) {
    throw new RequestValidationError(400, "LLM_LOG_CONTEXT_FORBIDDEN", "KubeDeck does not send Kubernetes logs to LLM providers.");
  }
  const userRequest = asString(value.userRequest).trim();
  if (userRequest.length > MAX_USER_REQUEST_CHARS) {
    throw new RequestValidationError(400, "INVALID_LLM_REQUEST", `userRequest must be at most ${MAX_USER_REQUEST_CHARS} characters`);
  }
  return {
    clusterId: requiredString(value.clusterId, "clusterId"),
    resource: requiredString(value.resource, "resource"),
    kind: asString(value.kind).trim() || undefined,
    namespace: asString(value.namespace).trim() || undefined,
    name: requiredString(value.name, "name"),
    resourceObject: isRecord(value.resourceObject) ? value.resourceObject : {},
    yaml: asString(value.yaml),
    events: Array.isArray(value.events) ? value.events : undefined,
    describe: asString(value.describe),
    relatedResources: Array.isArray(value.relatedResources) ? value.relatedResources : undefined,
    usageHistory: isRecord(value.usageHistory) ? value.usageHistory : undefined,
    relatedLinks: Array.isArray(value.relatedLinks) ? value.relatedLinks : undefined,
    related: Array.isArray(value.related) ? value.related : undefined,
    userRequest: userRequest || undefined,
  };
}

function finiteNumber(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function mergeSettings(base: LlmSettings, candidate: Partial<LlmSettings> | undefined): LlmSettings {
  if (!candidate || !isRecord(candidate)) return { ...base };
  return {
    enabled: typeof candidate.enabled === "boolean" ? candidate.enabled : base.enabled,
    provider: typeof candidate.provider === "string" ? (candidate.provider as LlmSettings["provider"]) : base.provider,
    baseUrl: asString(candidate.baseUrl, base.baseUrl).trim(),
    model: asString(candidate.model, base.model).trim(),
    apiKeyConfigured: base.apiKeyConfigured,
    temperature: Math.min(2, Math.max(0, finiteNumber(candidate.temperature, base.temperature))),
    timeoutSeconds: Math.min(600, Math.max(1, Math.trunc(finiteNumber(candidate.timeoutSeconds, base.timeoutSeconds)))),
    maxContextChars: Math.min(250_000, Math.max(1_000, Math.trunc(finiteNumber(candidate.maxContextChars, base.maxContextChars)))),
    maxOutputTokens: Math.min(65_536, Math.max(1, Math.trunc(finiteNumber(candidate.maxOutputTokens, base.maxOutputTokens)))),
  };
}

export function publicLlmStatus(
  settings: LlmSettings,
  secretStorageAvailable: boolean,
): {
  enabled: boolean;
  configured: boolean;
  provider: LlmSettings["provider"];
  baseUrl: string;
  model: string;
  secretStorageAvailable: boolean;
} {
  return {
    enabled: settings.enabled,
    configured: Boolean(settings.baseUrl.trim() && settings.model.trim()),
    provider: settings.provider,
    baseUrl: settings.baseUrl,
    model: settings.model,
    secretStorageAvailable,
  };
}

function apiKeyUpdateFromRequest(value: unknown): ApiKeyUpdate {
  if (!isRecord(value) || value.apiKeyUpdate === undefined) {
    return { action: "keep" };
  }

  const update = value.apiKeyUpdate;
  if (!isRecord(update) || typeof update.action !== "string") {
    throw new RequestValidationError(400, "INVALID_LLM_REQUEST", "apiKeyUpdate must be an object with an action");
  }

  if (update.action === "keep") return { action: "keep" };
  if (update.action === "clear") return { action: "clear" };
  if (update.action === "replace") {
    if (typeof update.value !== "string" || !update.value.trim()) {
      throw new RequestValidationError(400, "INVALID_LLM_REQUEST", "apiKeyUpdate.value must be a non-empty string");
    }
    return { action: "replace", value: update.value };
  }

  throw new RequestValidationError(400, "INVALID_LLM_REQUEST", "apiKeyUpdate.action must be keep, replace or clear");
}

function resolveApiKey(secretStore: SecretStore, update: ApiKeyUpdate, settings: LlmSettings): string {
  if (update.action === "replace") return update.value;
  if (update.action === "clear") return "";
  if (!settings.apiKeyConfigured && !secretStore.has(SECRET_NAME)) return "";
  const unavailable = () => new RequestValidationError(503, "SECRET_STORAGE_UNAVAILABLE", "Unlock system secret storage before contacting the LLM provider.");
  if (!secretStore.isAvailable()) throw unavailable();
  let entry: ReturnType<SecretStore["entry"]>;
  try {
    entry = secretStore.entry(SECRET_NAME);
  } catch {
    throw unavailable();
  }
  const { value: key, endpoint } = entry;
  if (!key.trim()) throw unavailable();
  if (endpoint !== undefined && endpoint !== settings.baseUrl.trim()) {
    throw new RequestValidationError(400, "LLM_KEY_ENDPOINT_MISMATCH", "Re-enter or clear the API key for this LLM URL.");
  }
  return key;
}

export function buildLlmPrompt(settings: LlmSettings, request: LlmAnalyzeResourceRequest): LlmPromptBuildResult {
  const built = buildResourceContext(request, settings.maxContextChars);
  const messages: LlmMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: buildUserPrompt(built.context, request.userRequest) },
  ];
  return {
    messages,
    context: built.context,
    contextChars: built.contextChars,
    truncated: built.truncated,
    maxOutputTokens: settings.maxOutputTokens,
  };
}

async function handleStatus(response: ServerResponse, configStore: ConfigStore, secretStore: SecretStore): Promise<void> {
  writeJson(response, publicLlmStatus(configStore.load().settings.llm, secretStore.isAvailable()));
}

async function handleTest(request: IncomingMessage, response: ServerResponse, configStore: ConfigStore, secretStore: SecretStore): Promise<void> {
  const body = (await readJsonBody(request)) as LlmTestRequest;
  const base = configStore.load().settings.llm;
  const settings = mergeSettings(base, isRecord(body) && isRecord(body.settings) ? (body.settings as Partial<LlmSettings>) : undefined);
  const update = apiKeyUpdateFromRequest(body);
  const apiKey = update.action === "keep" && base.baseUrl.trim() !== settings.baseUrl.trim() ? "" : resolveApiKey(secretStore, update, settings);
  const resolved: ResolvedLlmSettings = { ...settings, apiKey, enabled: true };
  try {
    validateLlmSettings(resolved, false);
    const completion = await chatCompletion(resolved, [
      { role: "system", content: "You are a health check endpoint. Reply with OK." },
      { role: "user", content: "Reply with OK." },
    ]);
    writeJson(response, {
      ok: true,
      message: "Connection successful.",
      model: completion.model,
      elapsedMs: completion.elapsedMs,
      status: publicLlmStatus(settings, secretStore.isAvailable()),
    });
  } catch (error) {
    if (error instanceof LlmClientError) {
      writeJson(response, {
        ok: false,
        code: error.code,
        message: error.publicMessage,
        status: publicLlmStatus(settings, secretStore.isAvailable()),
      });
      return;
    }
    throw error;
  }
}

async function handlePreview(request: IncomingMessage, response: ServerResponse, configStore: ConfigStore): Promise<void> {
  const input = normalizeAnalyzeRequest(await readJsonBody(request));
  const settings = configStore.load().settings.llm;
  writeJson(response, buildLlmPrompt(settings, input));
}

async function handleAnalyze(request: IncomingMessage, response: ServerResponse, configStore: ConfigStore, secretStore: SecretStore): Promise<void> {
  const input = normalizeAnalyzeRequest(await readJsonBody(request));
  const settings = configStore.load().settings.llm;
  const prompt = buildLlmPrompt(settings, input);
  const resolved: ResolvedLlmSettings = { ...settings, apiKey: resolveApiKey(secretStore, { action: "keep" }, settings) };
  const completion = await chatCompletion(resolved, prompt.messages);
  writeJson(response, {
    answer: completion.answer,
    model: completion.model,
    elapsedMs: completion.elapsedMs,
    contextChars: prompt.contextChars,
    truncated: prompt.truncated,
    maxOutputTokens: settings.maxOutputTokens,
  });
}

function writeRouteError(response: ServerResponse, error: unknown, log: (message: string) => void): void {
  if (error instanceof RequestValidationError) {
    writeError(response, error.statusCode, error.code, error.message);
    return;
  }
  if (error instanceof LlmClientError) {
    log(`gateway llm request failed code=${error.code}`);
    writeError(response, 400, error.code, error.publicMessage);
    return;
  }
  log(`gateway llm request failed: ${error instanceof Error ? error.name : "unknown error"}`);
  writeError(response, 500, "LLM_REQUEST_FAILED", "Unable to process LLM request");
}

export function handleLlmRequest(request: IncomingMessage, response: ServerResponse, pathname: string, configStore: ConfigStore, secretStore: SecretStore, log: (message: string) => void): boolean {
  let operation: Promise<void> | null = null;
  if (request.method === "GET" && pathname === "/llm/status") {
    operation = handleStatus(response, configStore, secretStore);
  } else if (request.method === "POST" && pathname === "/llm/test") {
    operation = handleTest(request, response, configStore, secretStore);
  } else if (request.method === "POST" && pathname === "/llm/preview-resource-prompt") {
    operation = handlePreview(request, response, configStore);
  } else if (request.method === "POST" && pathname === "/llm/analyze-resource") {
    operation = handleAnalyze(request, response, configStore, secretStore);
  } else {
    return false;
  }

  void operation.catch((error) => writeRouteError(response, error, log));
  return true;
}
