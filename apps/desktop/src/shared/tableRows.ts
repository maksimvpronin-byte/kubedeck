export function tableKind(resource: string) {
  switch (resource) {
    case "pods":
      return "PodList";
    case "deployments":
      return "DeploymentList";
    case "services":
      return "ServiceList";
    case "nodes":
      return "NodeList";
    default:
      return undefined;
  }
}

// A range copies consecutive rows from the exact previous response. Omitted
// rows disappear. The order of the parts is the new server order.
type Row = { uid?: unknown };
export type TablePart<T> = T | [number, number];
export type TableBase<T> = { revision: string; scope: string; items: T[] };

export function tableParts<T extends Row>(before: T[], after: T[], equal: (a: T, b: T) => boolean) {
  const positions = new Map(before.map((row, index) => [row.uid, index]));
  const parts: TablePart<T>[] = [];
  for (const row of after) {
    const index = positions.get(row.uid);
    if (index === undefined || !equal(before[index], row)) {
      parts.push(row);
      continue;
    }
    const last = parts.at(-1);
    if (Array.isArray(last) && last[0] + last[1] === index) last[1]++;
    else parts.push([index, 1]);
  }
  return parts;
}

export function applyTableParts<T extends Row>(base: TableBase<T>, response: { scope?: string; revision?: string; baseRevision?: string; parts?: TablePart<T>[]; rawCount: number }): T[] | null {
  if (!response.revision || base.scope !== response.scope || base.revision !== response.baseRevision || !Array.isArray(response.parts)) return null;
  const items: T[] = [];
  const seen = new Set<string>();
  function add(row: T) {
    if (!row || typeof row.uid !== "string" || !row.uid || seen.has(row.uid)) return false;
    seen.add(row.uid);
    items.push(row);
    return true;
  }
  for (const part of response.parts) {
    if (Array.isArray(part)) {
      const [start, count] = part;
      if (part.length !== 2 || !Number.isSafeInteger(start) || !Number.isSafeInteger(count) || start < 0 || count < 1 || start + count > base.items.length) return null;
      for (let i = start; i < start + count; i++) if (!add(base.items[i])) return null;
    } else if (!add(part)) return null;
  }
  return items.length === response.rawCount ? items : null;
}
