import { type AnsiLine, parseAnsiBatch, type SgrState } from "./ansi";
import { matchRanges, type SearchMatch } from "./searchMatches";

interface Block {
  start: number;
  sizes: number[];
  bytes: number;
  lines: AnsiLine[];
}
export interface LogHistory {
  blocks: Block[];
  length: number;
  bytes: number;
  removed: number;
  state: SgrState;
  snapshot?: string;
}
export const emptyLogs: LogHistory = { blocks: [], length: 0, bytes: 0, removed: 0, state: {}, snapshot: "" };

// Include ANSI escapes and reserve one UTF-8 newline per stored line.
const encoder = new TextEncoder();
const scratch = new Uint8Array(4096);
function lineBytes(text: string) {
  if (text.length * 3 <= scratch.length) return encoder.encodeInto(text, scratch).written + 1;
  return encoder.encode(text).length + 1;
}

// A stream batch contains whole lines. Keep previous blocks immutable so a
// concurrent render can still read the old tail while the next one is built.
export function appendLogs(previous: LogHistory, raw: string[]): LogHistory {
  if (!raw.length) return previous;
  const blocks = previous.blocks.slice();
  let { length, state, bytes, removed } = previous;
  for (let i = 0; i < raw.length; i += 512) {
    const chunk = raw.slice(i, i + 512);
    const sizes = chunk.map(lineBytes);
    const blockBytes = sizes.reduce((a, b) => a + b, 0);
    bytes += blockBytes;
    const parsed = parseAnsiBatch(chunk, state);
    blocks.push({ start: removed + length, sizes, bytes: blockBytes, lines: parsed.lines });
    length += parsed.lines.length;
    state = parsed.state;
  }
  return { blocks, length, state, bytes, removed };
}
// Discard complete blocks first. Only the boundary block needs slicing.
// Preserve the terminal colour state and absolute positions of surviving rows.
export function trimLogs(history: LogHistory, maxLines: number, maxBytes: number): LogHistory {
  let { length, bytes, removed } = history;
  if (length <= maxLines && bytes <= maxBytes) return history;
  let first = 0;
  while (first < history.blocks.length) {
    const block = history.blocks[first];
    if (length - block.lines.length < maxLines && bytes - block.bytes < maxBytes) break;
    length -= block.lines.length;
    removed += block.lines.length;
    bytes -= block.bytes;
    first++;
    if (length <= maxLines && bytes <= maxBytes) break;
  }
  const blocks = history.blocks.slice(first);
  if (length > maxLines || bytes > maxBytes) {
    const block = blocks[0];
    let skip = 0,
      freed = 0;
    while (length > maxLines || bytes > maxBytes) {
      const n = block.sizes[skip++];
      freed += n;
      bytes -= n;
      length--;
      removed++;
    }
    if (skip === block.lines.length) blocks.shift();
    else blocks[0] = { start: block.start + skip, lines: block.lines.slice(skip), sizes: block.sizes.slice(skip), bytes: block.bytes - freed };
  }
  // V8 can keep an entire one-shot response alive through a short substring.
  // Detach surviving text only on the first eviction from that response.
  if (history.snapshot) {
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      const texts = structuredClone(block.lines.map((line) => line.text));
      blocks[i] = { ...block, lines: block.lines.map((line, j) => ({ ...line, text: texts[j] })) };
    }
  }
  return { blocks, bytes, length, removed, state: history.state };
}
export function logSnapshot(text: string): LogHistory {
  return text ? { ...appendLogs(emptyLogs, text.split("\n")), snapshot: text } : emptyLogs;
}
export function logText(history: LogHistory) {
  return history.blocks.map((b) => b.lines.map((l) => l.text).join("\n")).join("\n");
}
export interface LogMatch extends SearchMatch {
  index: number;
}
interface Row {
  line: AnsiLine;
  index: number;
  matches: LogMatch[];
}
export interface LogBlockView {
  start: number;
  rows: Row[];
  matching: Row[];
  columns: number;
  matchingColumns: number;
  count: number;
}

// Cache only this query. Match indices are block-local, so changing a filter
// never invalidates the search or the identities of the lines.
export function createLogSearch(normalizedQuery: string) {
  const cache = new WeakMap<Block, LogBlockView>();
  return (block: Block) => {
    const known = cache.get(block);
    if (known) return known;
    let count = 0;
    const rows = block.lines.map((line, i) => ({
      line,
      index: block.start + i,
      matches: matchRanges(line.text, normalizedQuery).map((range) => ({ ...range, index: count++ })),
    }));
    const matching = rows.filter((r) => r.matches.length);
    // Reserve horizontal space for offscreen lines in the monospace pane.
    const widest = (items: Row[]) => items.reduce((max, row) => Math.max(max, row.line.text.length), 0);
    const view = { start: block.start, rows, matching, count, columns: widest(rows), matchingColumns: widest(matching) };
    cache.set(block, view);
    return view;
  };
}
