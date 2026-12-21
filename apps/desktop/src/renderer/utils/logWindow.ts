import type { LogBlockView } from "./logHistory";

export interface VisibleBlock {
  block: LogBlockView;
  rows: LogBlockView["rows"];
  offset: number;
  start: number;
}

export function matchRow(blocks: VisibleBlock[], match: number) {
  for (const { block, offset, rows, start } of blocks) {
    if (match < offset || match >= offset + block.count) continue;
    const row = rows.findIndex((r) => r.matches.some((m) => m.index === match - offset));
    if (row >= 0) return start + row;
  }
  return -1;
}

export function windowRows(blocks: VisibleBlock[], count: number, top: number, height: number, lineHeight: number, pinned: number[]) {
  const from = Math.max(0, Math.floor(top / lineHeight) - 12);
  const to = Math.min(count, Math.ceil((top + height) / lineHeight) + 12);
  const indices = new Set(pinned.filter((i) => i >= 0 && i < count));
  for (let i = from; i < to; i++) indices.add(i);
  let b = 0;
  return Array.from(indices)
    .sort((a, b) => a - b)
    .map((position) => {
      while (b + 1 < blocks.length && blocks[b + 1].start <= position) b++;
      const { rows, start, offset } = blocks[b];
      return { position, offset, row: rows[position - start] };
    });
}

// Keep only the two endpoints mounted while Chromium extends a selection.
// Offsets include text inside colour spans and search highlights.
function endpoint(output: HTMLElement, node: Node | null, offset: number) {
  if (!node || !output.contains(node)) return;
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  const line = element?.closest<HTMLElement>("[data-log-row]");
  if (!line) return;
  const range = output.ownerDocument.createRange();
  range.selectNodeContents(line);
  range.setEnd(node, offset);
  return { position: Number(line.dataset.logRow), column: range.toString().length };
}
export function logSelection(output: HTMLElement) {
  const selection = output.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  const start = endpoint(output, range.startContainer, range.startOffset);
  const end = endpoint(output, range.endContainer, range.endOffset);
  if (start && end) return { start, end };
}

export function visibleLogText(blocks: VisibleBlock[]) {
  return blocks.map(({ rows }) => rows.map(({ line }) => line.text).join("\n")).join("\n");
}

export function selectedLogText(output: HTMLElement, blocks: VisibleBlock[]) {
  // A whole-pane range has no row endpoints. Native copy would skip unmounted rows.
  const selected = output.ownerDocument.getSelection();
  if (selected?.rangeCount === 1) {
    const range = selected.getRangeAt(0);
    if (range.startContainer === output && range.startOffset === 0 && range.endContainer === output && range.endOffset === output.childNodes.length) {
      return visibleLogText(blocks);
    }
  }
  const selection = logSelection(output);
  if (!selection) return;
  const { start, end } = selection;
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.start > end.position) break;
    const first = Math.max(0, start.position - block.start);
    const last = Math.min(block.rows.length - 1, end.position - block.start);
    for (let i = first; i <= last; i++) {
      const pos = block.start + i;
      const text = block.rows[i].line.text + "\n";
      parts.push(text.slice(pos === start.position ? start.column : 0, pos === end.position ? end.column : undefined));
    }
  }
  return parts.join("");
}
