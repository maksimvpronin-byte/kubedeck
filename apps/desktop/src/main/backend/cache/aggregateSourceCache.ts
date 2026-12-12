// Overview and Problems share raw lists, never normalized rows. Node usage
// and disk metrics are applied separately to each panel's own rows.
const AGGREGATE_SOURCE_TTL_MS = 5_000;

interface Source {
  clusterId: string;
  resource: string;
  namespace: string;
  lifetime?: AbortSignal;
  revision?: string;
}

interface Load {
  controller: AbortController;
  readers: number;
  result: Promise<unknown[]>;
}

interface Entry {
  source: Source;
  expiresAt: number;
  items?: unknown[];
  pending?: Load;
}

const entries = new Map<string, Entry>();

// One reader can leave without cancelling another panel's request.
async function join(entry: Entry, load: Load, signal?: AbortSignal) {
  load.readers++;
  let leave: (() => void) | undefined;
  try {
    if (!signal) return await load.result;
    const cancelled = new Promise<never>((_, reject) => {
      leave = () => reject(signal.reason);
      signal.addEventListener("abort", leave, { once: true });
    });
    return await Promise.race([load.result, cancelled]);
  } finally {
    if (leave) signal?.removeEventListener("abort", leave);
    if (--load.readers === 0 && entry.pending === load) load.controller.abort();
  }
}

export async function loadAggregateSource(source: Source, read: (signal: AbortSignal) => Promise<unknown[]>, signal?: AbortSignal): Promise<unknown[]> {
  signal?.throwIfAborted();
  source.lifetime?.throwIfAborted();
  const key = JSON.stringify([source.clusterId, source.resource, source.namespace]);
  const now = Date.now();
  const entry = entries.get(key);
  if (entry && entry.source.lifetime === source.lifetime && entry.source.revision === source.revision) {
    if (entry.items && now < entry.expiresAt) return entry.items;
    if (entry.pending && !entry.pending.controller.signal.aborted) return join(entry, entry.pending, signal);
  }

  sweepAggregateSources(now);
  const next: Entry = { source, expiresAt: 0 };
  const controller = new AbortController();
  const shared = source.lifetime ? AbortSignal.any([controller.signal, source.lifetime]) : controller.signal;
  const result = Promise.resolve()
    .then(() => {
      shared.throwIfAborted();
      return read(shared);
    })
    .then((items) => {
      shared.throwIfAborted();
      next.items = items;
      next.expiresAt = Date.now() + AGGREGATE_SOURCE_TTL_MS;
      return items;
    })
    .finally(() => {
      next.pending = undefined;
      // A clear, a new connection or a later Watch revision may have replaced
      // this entry while the read was outstanding. Never restore the old one.
      if (!next.items && entries.get(key) === next) entries.delete(key);
    });
  next.pending = { controller, readers: 0, result };
  entries.set(key, next);
  return join(next, next.pending, signal);
}

export function clearAggregateSourceCache(clusterId?: string, resource?: string): void {
  for (const [key, { source }] of entries) {
    if ((!clusterId || source.clusterId === clusterId) && (!resource || source.resource === resource)) entries.delete(key);
  }
}

export function sweepAggregateSources(now = Date.now()) {
  for (const [id, value] of entries) if (!value.pending && value.expiresAt <= now) entries.delete(id);
}
