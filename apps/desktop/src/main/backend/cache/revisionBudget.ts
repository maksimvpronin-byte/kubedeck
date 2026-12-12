// Each layer has its own budget. A miss costs a full read, never an
// incomplete response. A very large scope must not evict other windows.
export const MAX_REVISION_ITEMS = 10000;
const MAX_REVISIONS = 8;

export function retainRevision<T>(versions: Map<string, T>, key: string, value: T, count: (entry: T) => number) {
  versions.delete(key);
  let total = count(value);
  if (total > MAX_REVISION_ITEMS) return;
  for (const entry of versions.values()) total += count(entry);
  for (const [oldest, entry] of versions) {
    if (versions.size < MAX_REVISIONS && total <= MAX_REVISION_ITEMS) break;
    total -= count(entry);
    versions.delete(oldest);
  }
  versions.set(key, value);
}
