import { tableKind } from "../../../shared/tableRows";
import { isRecord } from "../validation";

type Payload = Record<string, unknown>;
export type WatchBase = { revision: string; ordered: Payload[] };

// Only these arrays contain immutable JSON objects retained by a watch base.
// A full response (including a relist) always provides fresh object identities.
const snapshots = new WeakMap<unknown[], string>();
export function isTableSnapshot(resource: string, items: unknown[]): items is object[] {
  return snapshots.get(items) === resource;
}

export function mergeWatchSnapshot(data: Payload, base?: WatchBase, resource = "pods") {
  const { revision, baseRevision, removed = [], items, kind, apiVersion, metadata } = data;
  if (
    !tableKind(resource) ||
    kind !== tableKind(resource) ||
    apiVersion !== (resource === "deployments" ? "apps/v1" : "v1") ||
    !Array.isArray(items) ||
    !Array.isArray(removed) ||
    typeof revision !== "string" ||
    !revision
  )
    return null;
  if (baseRevision !== undefined && (!base || baseRevision !== base.revision)) return null;
  if (baseRevision === undefined && removed.length) return null;
  if (base && baseRevision === base.revision && revision === baseRevision && !items.length && !removed.length) {
    return { base, snapshot: { kind, apiVersion, metadata, items: base.ordered } };
  }
  const changed = new Map<string, Payload>();
  const touched = new Set<string>();
  for (const key of removed) {
    if (typeof key !== "string" || !key.includes("/") || touched.has(key)) return null;
    touched.add(key);
  }
  for (const item of items) {
    if (!isRecord(item) || !isRecord(item.metadata)) return null;
    const { namespace = "", name } = item.metadata;
    if (typeof namespace !== "string" || (resource === "nodes" ? namespace !== "" : !namespace) || typeof name !== "string" || !name) return null;
    const key = namespace + "/" + name;
    if (touched.has(key)) return null;
    touched.add(key);
    changed.set(key, item);
  }
  // Keep just the ordered array. Only touched keys need an index during
  // a merge. The previous array stays intact for concurrent readers.
  const keys = [...changed.keys()].sort();
  const ordered: Payload[] = [];
  let i = 0;
  if (base && baseRevision !== undefined) {
    for (const item of base.ordered) {
      const meta = item.metadata as Payload;
      const key = (meta.namespace ?? "") + "/" + meta.name;
      while (i < keys.length && keys[i] < key) ordered.push(changed.get(keys[i++])!);
      if (!touched.has(key)) ordered.push(item);
    }
  }
  while (i < keys.length) ordered.push(changed.get(keys[i++])!);
  snapshots.set(ordered, resource);
  return { base: { revision, ordered }, snapshot: { kind, apiVersion, metadata, items: ordered } };
}
