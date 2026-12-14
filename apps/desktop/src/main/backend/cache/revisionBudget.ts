// Each layer accounts for its own serialized payload. This is a bound on
// retained JSON, not a prediction of V8 heap size or a response size limit.
export const MAX_REVISION_ITEMS = 10000;
export const MAX_REVISION_BYTES = 16 * 1024 * 1024;
const MAX_REVISIONS = 8;

export type Footprint = { clusterId: string; count: number; bytes: number };

// Rows shared by successive table versions are immutable after enrichment.
const sizes = new WeakMap<object, number>();
export function payloadBytes(items: readonly object[]) {
  let bytes = 2;
  for (const item of items) {
    let size = sizes.get(item);
    if (size === undefined) {
      size = Buffer.byteLength(JSON.stringify(item));
      sizes.set(item, size);
    }
    bytes += size + 1;
    if (bytes > MAX_REVISION_BYTES) break;
  }
  return bytes;
}

export function retainRevision<T extends Footprint>(versions: Map<string, T>, key: string, value: T, onEvict?: (entry: T) => void) {
  versions.delete(key);
  if (value.count > MAX_REVISION_ITEMS || value.bytes > MAX_REVISION_BYTES) return false;

  // Plan eviction before touching other clusters. A noisy newcomer may
  // have to use a full response instead of evicting a smaller neighbour.
  const next = new Map(versions);
  next.set(key, value);
  for (;;) {
    const totals = new Map<string, { count: number; bytes: number; slots: number }>();
    let count = 0,
      bytes = 0;
    for (const entry of next.values()) {
      const usage = totals.get(entry.clusterId) ?? { count: 0, bytes: 0, slots: 0 };
      usage.slots++;
      usage.bytes += entry.bytes;
      usage.count += entry.count;
      totals.set(entry.clusterId, usage);
      count += entry.count;
      bytes += entry.bytes;
    }
    const limit = bytes > MAX_REVISION_BYTES ? "bytes" : count > MAX_REVISION_ITEMS ? "count" : next.size > MAX_REVISIONS ? "slots" : null;
    if (!limit) break;
    let largest = -1,
      owner = "";
    for (const [id, usage] of totals)
      if (usage[limit] > largest) {
        owner = id;
        largest = usage[limit];
      }
    const victim = [...next].find(([, entry]) => entry.clusterId === owner)!;
    if (victim[0] === key) return false;
    next.delete(victim[0]);
  }
  for (const [id, entry] of versions)
    if (!next.has(id)) {
      versions.delete(id);
      onEvict?.(entry);
    }
  versions.set(key, value);
  return true;
}
