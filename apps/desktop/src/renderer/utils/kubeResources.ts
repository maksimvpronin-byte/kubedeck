import type { TableBase } from "../../shared/tableRows";
import { namespaceExclusions, namespaceRequestScope } from "../../shared/namespaceScope";
import type { ResourceListApi } from "../api/contracts";
import type { ResourceDefinition, ResourceRow } from "../types";

export const MAX_NAMESPACE_PARALLEL_REQUESTS = 2;

export function normalizeNamespaceSelection(value: string | string[]) {
  const raw = Array.isArray(value) ? value : value.split(",");
  const entries = raw.filter((item) => typeof item === "string").map((item) => item.trim());
  const normalized = Array.from(new Set(entries.filter((item) => item && item !== "!")));
  if (normalized.includes("_cluster")) return ["_cluster"];
  if (normalized.includes("all") || normalized.length === 0) return ["all"];
  const excluded = namespaceExclusions(normalized);
  return excluded.length ? excluded.sort().map((name) => "!" + name) : normalized;
}

export function namespaceInScope(selection: readonly string[], namespace: string) {
  const excluded = namespaceExclusions(selection);
  return excluded.length ? !excluded.includes(namespace) : selection.includes("all") || selection.includes(namespace === "all" ? "=all" : namespace);
}

// Rows of a resource table belong to the scope they were loaded for. The key
// makes that scope comparable so a load can never apply, or leave behind, rows
// that belong to another cluster or namespace selection.
export function resourceScopeKey(clusterId: string, resource: string, namespaces: string | string[]) {
  return `${clusterId}\u0000${resource}\u0000${normalizeNamespaceSelection(namespaces).join(",")}`;
}

export function arraysEqual(left: string[], right: string[]) {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

export function findResourceDefinition(definitions: ResourceDefinition[], resource: string) {
  const isCore = (item: ResourceDefinition) => !item.apiGroup || item.apiGroup === "v1";
  // The core Pod and the metrics PodMetrics are both named "pods". For a
  // bare resource name use core v1 before an identically named extension.
  return (
    definitions.find((item) => item.name === resource && isCore(item)) ??
    definitions.find((item) => item.name === resource) ??
    definitions.find((item) => fullyQualifiedResource(item) === resource) ??
    definitions.find((item) => !isCore(item) && `${item.name}.${item.apiGroup.split("/")[0]}` === resource)
  );
}

// Locators created by Events, Related and Problems use colon-separated
// addresses until the first live read. A real UID must match exactly.
export function hasResourceUid(uid: unknown): uid is string {
  return typeof uid === "string" && uid.length > 0 && !uid.includes(":");
}

export function matchesResourceUid(expected: unknown, actual: unknown) {
  return !hasResourceUid(expected) || expected === actual;
}

export function sameResourceIdentity(target: ResourceRow, candidate: ResourceRow) {
  if (!matchesResourceUid(target.uid, candidate.uid)) return false;
  const targetName = String(target.name || "");
  const candidateName = String(candidate.name || "");
  const targetNamespace = String(target.namespace || "_cluster");
  const candidateNamespace = String(candidate.namespace || "_cluster");
  return Boolean(targetName) && targetName === candidateName && targetNamespace === candidateNamespace;
}

export function fullyQualifiedResource(definition: ResourceDefinition) {
  return definition.apiGroup ? `${definition.name}.${definition.apiGroup}` : definition.name;
}

export interface CrdGroupItem {
  group: string;
  kind: string;
  plural: string;
  resource: string;
}

export interface CrdGroup {
  group: string;
  items: CrdGroupItem[];
}

export function groupCrds(rows: ResourceRow[]): CrdGroup[] {
  const groups = new Map<string, Array<{ group: string; kind: string; plural: string; resource: string }>>();
  for (const row of rows) {
    const group = String(row.group || "unknown");
    const plural = String(row.plural || "");
    const kind = String(row.kind || "");
    const resource = String(row.resourceName || (plural && group !== "unknown" ? `${plural}.${group}` : plural));
    if (!resource) continue;
    const items = groups.get(group) ?? [];
    items.push({ group, kind, plural, resource });
    groups.set(group, items);
  }
  return Array.from(groups.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([group, items]) => ({
      group,
      items: items.sort((left, right) => (left.kind || left.plural).localeCompare(right.kind || right.plural)),
    }));
}

export function canDeleteResource(definition: ResourceDefinition | undefined) {
  if (!definition) return true;
  return String(definition.verbs ?? "")
    .split(/[\s,\[\]]+/)
    .includes("delete");
}

export async function loadNamespaceResourceBatches(
  api: ResourceListApi,
  clusterId: string,
  resource: string,
  namespaces: string[],
  signal?: AbortSignal,
  options: { useCache?: boolean; forceRefresh?: boolean; tableBases?: Array<TableBase<ResourceRow> | undefined> } = {},
) {
  const normalized = normalizeNamespaceSelection(namespaces);
  // KubeDeck 1.0.5 unavailable-cache hotfix:
  // main resource tables must be live. Silent auto-refresh must still hit
  // kubectl, otherwise a disconnected cluster keeps showing stale rows.
  // Batches keep the normalized namespace order. ApiClient also checks
  // each revision against its actual cluster and namespace before reuse.
  const liveOptions = (index: number) => ({ useCache: false, forceRefresh: true, ...(options.tableBases ? { tableBase: options.tableBases[index] ?? null } : {}) });
  const excluded = new Set(namespaceExclusions(normalized));
  if (normalized.length <= 1 || excluded.size) {
    const response = await api.resources(clusterId, resource, namespaceRequestScope(normalized), signal, liveOptions(0));
    if (!excluded.size) return [response];
    const items = response.items.filter((row) => !excluded.has(String(row.namespace ?? "")));
    return [{ ...response, items, rawCount: items.length }];
  }

  const responses: Array<{ items: ResourceRow[]; rawCount: number; tableBase?: TableBase<ResourceRow>; cached?: boolean; cacheTtlSeconds?: number }> = [];
  for (let index = 0; index < normalized.length; index += MAX_NAMESPACE_PARALLEL_REQUESTS) {
    const batch = normalized.slice(index, index + MAX_NAMESPACE_PARALLEL_REQUESTS);
    responses.push(...(await Promise.all(batch.map((item, offset) => api.resources(clusterId, resource, item, signal, liveOptions(index + offset))))));
  }
  return responses;
}
