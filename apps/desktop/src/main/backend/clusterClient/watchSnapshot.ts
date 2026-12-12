import { tableKind } from "../../../shared/tableRows";
import { isRecord } from "../validation";

type Payload = Record<string, unknown>;
export type WatchBase = { revision: string; objects: Map<string, unknown> };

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
  const objects = new Map(baseRevision === undefined ? undefined : base?.objects);
  const touched = new Set<string>();
  for (const key of removed) {
    if (typeof key !== "string" || !key.includes("/") || touched.has(key)) return null;
    touched.add(key);
    objects.delete(key);
  }
  for (const item of items) {
    if (!isRecord(item) || !isRecord(item.metadata)) return null;
    const { namespace = "", name } = item.metadata;
    if (typeof namespace !== "string" || (resource === "nodes" ? namespace !== "" : !namespace) || typeof name !== "string" || !name) return null;
    const key = namespace + "/" + name;
    if (touched.has(key)) return null;
    touched.add(key);
    objects.set(key, item);
  }
  return { base: { revision, objects }, snapshot: { kind, apiVersion, metadata, items: [...objects.keys()].sort().map((key) => objects.get(key)) } };
}
