import type { ClusterHelper } from "../clusterClient/helper";
import { panelSignal, panelDefinitions, searchItems } from "../clusterClient/panels";
import type { IncomingMessage, ServerResponse } from "node:http";
import { namespaceExclusions } from "../../../shared/namespaceScope";
import { type ConfigStore } from "../config/configStore";
import { writeJson } from "../http";
import { clusterCommand } from "../kubectl/clusterCommand";
import { KubectlError } from "../kubectl/errors";
import type { KubectlRunner } from "../kubectl/runner";
import { ApiResourcesWaitAbandoned, getApiResourcesOutput } from "../resources/apiResourcesCache";
import {
  buildSearchResourceSpecs,
  compareSearchResults,
  deduplicateSearchResults,
  parseApiResources,
  rankRawItems,
  type ApiResourceDefinition,
  type SearchResourceSpec,
  type SearchResultRow,
} from "../search/searchEngine";
import { isRequestCancelled, requestAbortSignal } from "../requestCancellation";
import { RequestValidationError, decodePathPart, isRecord, parseNamespaceExclusions, validateIdentifier } from "../validation";
import { writeRouteError } from "./routeErrors";

const SEARCH_QUERY_MAX_CHARS = 128;
const SEARCH_TOTAL_TIMEOUT_SECONDS = 12;
const SEARCH_KUBECTL_TIMEOUT_SECONDS = 10;
const SEARCH_CONCURRENCY = 3;
const SEARCH_MAX_OUTPUT_BYTES = 12 * 1024 * 1024;
const SEARCH_MAX_CRD_INSTANCE_RESOURCES = 12;

interface SearchTarget {
  clusterId: string;
}

interface SearchOptions {
  query: string;
  namespaces: string[];
  limit: number;
  includeCrdInstances: boolean;
}

interface SearchSourceResult {
  spec: SearchResourceSpec;
  items: SearchResultRow[];
  rawCount: number;
  error: Record<string, unknown> | null;
}

function asItems(value: unknown): unknown[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const items = (value as Record<string, unknown>).items;
  return Array.isArray(items) ? items : [];
}

function normalizeSearchQuery(value: string): string {
  const query = value.trim().split(/\s+/).filter(Boolean).join(" ");
  if (query.length < 2) {
    throw new RequestValidationError(400, "SEARCH_QUERY_TOO_SHORT", "Search query must contain at least 2 characters");
  }
  if (query.length > SEARCH_QUERY_MAX_CHARS) {
    throw new RequestValidationError(400, "SEARCH_QUERY_TOO_LONG", `Search query must be at most ${SEARCH_QUERY_MAX_CHARS} characters`);
  }
  return query;
}

function normalizeSearchNamespaces(value: string): string[] {
  const raw = (value || "all")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const exclusions = parseNamespaceExclusions(raw);
  if (exclusions) return exclusions;
  if (raw.length === 0 || raw.includes("all")) return ["all"];
  if (raw.includes("_cluster")) return ["_cluster"];
  return [...new Set(raw.map((item) => (item === "=all" ? item : validateIdentifier(item, "namespace"))))];
}

function parseLimit(value: string | null): number {
  if (value === null || value.trim() === "") return 200;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
    throw new RequestValidationError(400, "INVALID_SEARCH_LIMIT", "Search limit must be an integer between 1 and 500");
  }
  return parsed;
}

function parseBoolean(value: string | null, fallback: boolean): boolean {
  if (value === null || value.trim() === "") return fallback;
  const normalized = value.trim().toLocaleLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  throw new RequestValidationError(400, "INVALID_BOOLEAN", "includeCrdInstances must be true or false");
}

function requestOptions(request: IncomingMessage): SearchOptions {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  return {
    query: normalizeSearchQuery(url.searchParams.get("q") ?? ""),
    namespaces: normalizeSearchNamespaces(url.searchParams.get("namespace") ?? "all"),
    limit: parseLimit(url.searchParams.get("limit")),
    includeCrdInstances: parseBoolean(url.searchParams.get("includeCrdInstances"), true),
  };
}

export function matchSearchRoute(method: string | undefined, pathname: string): SearchTarget | null {
  if (method !== "GET") return null;
  const match = pathname.match(/^\/clusters\/([^/]+)\/search$/);
  if (!match) return null;
  return {
    clusterId: validateIdentifier(decodePathPart(match[1], "cluster_id"), "cluster_id", 128),
  };
}

async function discoverResourceDefinitions(configStore: ConfigStore, runner: KubectlRunner, clusterId: string, wait: { signal?: AbortSignal; timeoutMs?: number }): Promise<ApiResourceDefinition[]> {
  const output = await getApiResourcesOutput(configStore, runner, clusterId, Date.now, wait);
  return parseApiResources(output.stdout);
}

function resourceArgs(spec: SearchResourceSpec, namespaceMode: string): string[] {
  const args = ["get", spec.resource];
  if (spec.scope === "namespaced") {
    if (namespaceMode === "all") args.push("-A");
    else if (namespaceMode && namespaceMode !== "_cluster") {
      args.push("-n", namespaceMode);
    }
  }
  args.push("-o", "json");
  return args;
}

async function searchSource(
  configStore: ConfigStore,
  runner: KubectlRunner,
  clusterId: string,
  spec: SearchResourceSpec,
  namespaces: string[],
  query: string,
  limitPerResource: number,
  signal?: AbortSignal,
  helper?: ClusterHelper,
): Promise<SearchSourceResult> {
  const excluded = new Set(spec.scope === "namespaced" ? namespaceExclusions(namespaces) : []);
  const literal = spec.scope === "namespaced" && namespaces.includes("=all");
  const namespaceModes = spec.scope === "cluster" ? ["_cluster"] : excluded.size || literal ? ["all"] : namespaces;
  const collected: SearchResultRow[] = [];
  let rawCount = 0;
  try {
    for (const namespaceMode of namespaceModes) {
      signal?.throwIfAborted();
      const data = helper
        ? { items: await searchItems(runner, helper, clusterId, spec.resource, namespaceMode, signal) }
        : await runner.runJson(clusterCommand(configStore, clusterId, resourceArgs(spec, namespaceMode), SEARCH_KUBECTL_TIMEOUT_SECONDS, SEARCH_MAX_OUTPUT_BYTES), signal);
      const rawItems = asItems(data);
      const items =
        excluded.size || literal
          ? rawItems.filter((item) => {
              const metadata = isRecord(item) && isRecord(item.metadata) ? item.metadata : null;
              return literal ? namespaces.includes(metadata?.namespace === "all" ? "=all" : String(metadata?.namespace)) : !excluded.has(String(metadata?.namespace ?? ""));
            })
          : rawItems;
      rawCount += items.length;
      collected.push(...rankRawItems(spec, items, query, limitPerResource));
      // Keep the best matches across namespaces without retaining a full
      // page for every namespace in a wide selection.
      if (collected.length > limitPerResource) {
        collected.sort(compareSearchResults);
        collected.length = limitPerResource;
      }
    }
    return {
      spec,
      items: collected.sort(compareSearchResults).slice(0, limitPerResource),
      rawCount,
      error: null,
    };
  } catch (error) {
    if (error instanceof KubectlError) {
      return {
        spec,
        items: [],
        rawCount: 0,
        error: {
          ...error.info,
          resource: spec.resource,
          namespace: namespaces.join(","),
        },
      };
    }
    return {
      spec,
      items: [],
      rawCount: 0,
      error: {
        code: "SEARCH_SOURCE_FAILED",
        message: error instanceof Error ? error.message : String(error),
        rawStderr: "",
        commandPreview: "",
        resource: spec.resource,
        namespace: namespaces.join(","),
      },
    };
  }
}

async function collectSearchSources(
  specs: SearchResourceSpec[],
  worker: (spec: SearchResourceSpec) => Promise<void>,
  timeoutSeconds: number,
  concurrency: number,
  onTimeout: () => void,
): Promise<boolean> {
  let index = 0;
  let completed = false;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(1, specs.length)) }, async () => {
    while (true) {
      const current = index;
      index += 1;
      if (current >= specs.length) return;
      await worker(specs[current]);
    }
  });
  const work = Promise.all(workers).then(() => {
    completed = true;
  });
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    work,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutSeconds * 1000);
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (!completed) onTimeout();
  return completed;
}

export async function buildSearchResponse(
  configStore: ConfigStore,
  runner: KubectlRunner,
  clusterId: string,
  options: SearchOptions,
  log: (message: string) => void = () => {},
  now: () => Date = () => new Date(),
  runtime: { totalTimeoutSeconds?: number; concurrency?: number } = {},
  signal?: AbortSignal,
  helper?: ClusterHelper,
): Promise<{
  items: SearchResultRow[];
  summary: Record<string, unknown>;
  errors: Array<Record<string, unknown>>;
}> {
  const config = configStore.load();
  configStore.getCluster(clusterId, config);
  if (!config.settings.directApi) helper = undefined;
  signal = panelSignal(helper, clusterId, signal);

  // The budget covers discovery too. It used to start after it, and discovery
  // alone may take 30 seconds on a cold cache - a search the user was told
  // stops after 12 could run for 42. Discovery gets at most half: without it
  // the built-in kinds are still searched, only custom resources are missing,
  // and the response says so.
  const totalTimeoutSeconds = runtime.totalTimeoutSeconds ?? SEARCH_TOTAL_TIMEOUT_SECONDS;
  const startedAt = Date.now();
  const errors: Array<Record<string, unknown>> = [];
  let definitions: ApiResourceDefinition[] = [];
  try {
    definitions = helper
      ? await panelDefinitions(helper, clusterId, signal, totalTimeoutSeconds * 500)
      : await discoverResourceDefinitions(configStore, runner, clusterId, { signal, timeoutMs: (totalTimeoutSeconds * 1000) / 2 });
  } catch (error) {
    if (signal?.aborted) {
      return { items: [], summary: { query: options.query, total: 0, sources: {}, errors: 0, limited: false, generatedAt: now().toISOString() }, errors: [] };
    }
    const message = error instanceof Error ? error.message : String(error);
    log(`global search: api-resources unavailable message=${message}`);
    errors.push({
      code: error instanceof ApiResourcesWaitAbandoned ? "SEARCH_DISCOVERY_TIMEOUT" : "SEARCH_DISCOVERY_FAILED",
      message: "Custom resource discovery was unavailable; only built-in kinds were searched.",
      rawStderr: "",
      commandPreview: "kubectl api-resources",
    });
  }
  const specs = buildSearchResourceSpecs(options.query, options.includeCrdInstances, definitions, SEARCH_MAX_CRD_INSTANCE_RESOURCES);
  const results: SearchResultRow[] = [];
  const sources: Record<string, number> = {};
  // One extra candidate detects overflow even if all matches share a kind.
  const limitPerResource = options.limit + 1;
  let stopCollecting = false;
  const controller = new AbortController();
  // The renderer aborts the previous search on every keystroke. Folding that
  // into the same controller the total timeout uses means the fan-out stops on
  // whichever comes first, and the sources still queued never start at all.
  const abandon = () => {
    stopCollecting = true;
    controller.abort();
  };
  if (signal?.aborted) abandon();
  else signal?.addEventListener("abort", abandon, { once: true });

  const concurrency = runtime.concurrency ?? SEARCH_CONCURRENCY;
  const remainingSeconds = Math.max(0, totalTimeoutSeconds - (Date.now() - startedAt) / 1000);
  const completed = await collectSearchSources(
    specs,
    async (spec) => {
      if (stopCollecting) return;
      const source = await searchSource(configStore, runner, clusterId, spec, options.namespaces, options.query, limitPerResource, controller.signal, helper);
      if (stopCollecting) return;
      sources[spec.resource] = source.rawCount;
      if (source.error) errors.push(source.error);
      results.push(...source.items);
    },
    remainingSeconds,
    concurrency,
    () => {
      stopCollecting = true;
      controller.abort();
    },
  );

  signal?.removeEventListener("abort", abandon);
  if (!completed) {
    errors.push({
      code: "SEARCH_TIMEOUT",
      message: `Global search stopped after ${totalTimeoutSeconds}s. Narrow the query or namespace.`,
      rawStderr: "",
      commandPreview: "",
    });
  }

  const unique = deduplicateSearchResults(results);
  const ranked = unique.sort(compareSearchResults).slice(0, options.limit);
  return {
    items: ranked,
    summary: {
      query: options.query,
      total: ranked.length,
      sources: { ...sources },
      errors: errors.length,
      limited: unique.length > ranked.length,
      generatedAt: now().toISOString(),
    },
    errors,
  };
}

export function handleSearchRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  configStore: ConfigStore,
  runner: KubectlRunner,
  log: (message: string) => void,
  helper?: ClusterHelper,
): boolean {
  try {
    const target = matchSearchRoute(request.method, pathname);
    if (!target) return false;
    const options = requestOptions(request);
    const signal = requestAbortSignal(request, response);
    void buildSearchResponse(configStore, runner, target.clusterId, options, log, undefined, undefined, signal, helper)
      .then((body) => writeJson(response, body))
      .catch((error) => {
        if (isRequestCancelled(error, signal)) return;
        writeRouteError(response, error, log, { label: "search", fallbackCode: "SEARCH_FAILED", fallbackMessage: "Unable to search Kubernetes resources" });
      });
    return true;
  } catch (error) {
    writeRouteError(response, error, log, { label: "search", fallbackCode: "SEARCH_FAILED", fallbackMessage: "Unable to search Kubernetes resources" });
    return true;
  }
}
