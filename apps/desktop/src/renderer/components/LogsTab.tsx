import { ChevronDown, ChevronUp, Copy, Download, ExternalLink, Search } from "lucide-react";
import type { ReactNode, RefCallback } from "react";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useControlledAsyncActionFeedback } from "../hooks/useAsyncActionFeedback";
import { type AnsiLine } from "../utils/ansi";
import { createLogSearch, type LogBlockView, type LogHistory, type LogMatch } from "../utils/logHistory";
import { logSelection, matchRow, selectedLogText, visibleLogText, windowRows } from "../utils/logWindow";
import { horizontalShift, verticalShift } from "../utils/revealMatch";
import { nextMatchIndex } from "../utils/searchMatches";
import { AsyncActionButton, refreshActionLabels } from "./AsyncActionButton";

interface LogsTabProps {
  connected?: boolean;
  content: LogHistory;
  loading: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  filterMatches: boolean;
  onFilterMatchesChange: (value: boolean) => void;
  tail: number;
  onTailChange: (value: number) => void;
  previous: boolean;
  onPreviousChange: (value: boolean) => void;
  timestamps: boolean;
  onTimestampsChange: (value: boolean) => void;
  follow: boolean;
  reconnecting?: boolean;
  onFollowChange: (value: boolean) => void;
  containers: string[];
  // Which of the containers are init containers; they are marked in the list.
  initContainers?: string[];
  selectedContainer: string;
  onContainerChange: (value: string) => void;
  allowAllContainers?: boolean;
  targetPods?: string[];
  selectedTargetPod?: string;
  onTargetPodChange?: (value: string) => void;
  // Deployment logs are read across its pods; the full download says so.
  deploymentLogs?: boolean;
  onRefresh: () => void;
  refreshFailed: boolean;
  t: (key: string) => string;
  onCopy: () => void;
  downloadLoading: boolean;
  onDownloadVisible: (visibleText: string) => void;
  onDownloadFull: () => Promise<void> | void;
  onDetach?: () => void;
}

export function LogsTab({
  connected = true,
  content,
  loading,
  query,
  onQueryChange,
  filterMatches,
  onFilterMatchesChange,
  tail,
  onTailChange,
  previous,
  onPreviousChange,
  timestamps,
  onTimestampsChange,
  follow,
  reconnecting,
  onFollowChange,
  containers,
  initContainers = [],
  selectedContainer,
  onContainerChange,
  allowAllContainers = false,
  targetPods = [],
  selectedTargetPod = "",
  onTargetPodChange,
  deploymentLogs = false,
  onRefresh,
  refreshFailed,
  t,
  onCopy,
  downloadLoading,
  onDownloadVisible,
  onDownloadFull,
  onDetach,
}: LogsTabProps) {
  const outputRef = useRef<HTMLPreElement | null>(null);
  const stickToBottomRef = useRef(true);
  const [viewport, setViewport] = useState({ top: 0, height: 600, lineHeight: 18, pinned: [] as number[] });
  const previousContentRef = useRef(content);
  const pendingJump = useRef(false);
  const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
  const [matchIndex, setMatchIndex] = useState(-1);
  const currentMarkRef = useRef<HTMLElement | null>(null);
  const refreshFeedback = useControlledAsyncActionFeedback(loading, refreshFailed);
  const normalizedQuery = query.trim().toLowerCase();
  // Programs that colour their output write terminal escapes into the log.
  // They are read for their colours and taken out of the text, so the filter,
  // the search and the visible download all work on what is on screen.
  const search = useMemo(() => createLogSearch(normalizedQuery), [normalizedQuery]);
  const filtering = filterMatches && Boolean(normalizedQuery);
  const markRef = useCallback((node: HTMLElement | null) => {
    currentMarkRef.current = node;
  }, []);
  const { blocks, matchCount, visibleCount, columns } = useMemo(() => {
    let columns = 0,
      matchCount = 0,
      visibleCount = 0;
    const blocks = [];
    for (const chunk of content.blocks) {
      const block = search(chunk);
      const rows = filtering ? block.matching : block.rows;
      if (rows.length) blocks.push({ block, offset: matchCount, rows, start: visibleCount });
      columns = Math.max(columns, filtering ? block.matchingColumns : block.columns);
      visibleCount += rows.length;
      matchCount += block.count;
    }
    return { blocks, matchCount, visibleCount, columns };
  }, [content, search, filtering]);
  const previousBlocks = useRef(blocks);
  const hasText = visibleCount > 1 || Boolean(blocks[0]?.rows[0].line.text);
  // Following logs keeps adding lines under the reader, so the step reached can
  // outlive the occurrence it counted; neither the counter nor the accent may
  // point past the end.
  const currentMatch = matchIndex < matchCount ? matchIndex : -1;

  function jumpMatch(direction: 1 | -1) {
    if (matchCount === 0) return;
    const next = nextMatchIndex(currentMatch, direction, matchCount);
    pendingJump.current = true;
    if (next === currentMatch) {
      setViewport((old) => ({ ...old }));
    }
    setMatchIndex(next);
  }

  const updateWindow = useCallback(() => {
    const output = outputRef.current;
    if (!output?.clientHeight || !output.ownerDocument.defaultView) return;
    const top = output.scrollTop;
    const height = output.clientHeight;
    const lineHeight = parseFloat(output.ownerDocument.defaultView.getComputedStyle(output).lineHeight) || 18;
    const selection = logSelection(output);
    const pinned = selection ? [selection.start.position, selection.end.position] : [];
    setViewport((old) => (old.top === top && old.height === height && old.lineHeight === lineHeight && old.pinned.join() === pinned.join() ? old : { top, height, lineHeight, pinned }));
  }, []);

  useLayoutEffect(() => {
    const output = outputRef.current!;
    // A changed row window can itself change the scrollbars. Avoid writing
    // layout during ResizeObserver delivery, especially when detaching.
    let resize: number | undefined;
    const observer = new ResizeObserver(() => {
      if (resize !== undefined) return;
      resize = window.requestAnimationFrame(() => {
        resize = undefined;
        if (stickToBottomRef.current && output.clientHeight) output.scrollTop = output.scrollHeight;
        updateWindow();
      });
    });
    observer.observe(output);
    updateWindow();
    return () => {
      observer.disconnect();
      if (resize !== undefined) window.cancelAnimationFrame(resize);
    };
  }, [updateWindow]);

  function updateScrollStickiness() {
    const output = outputRef.current;
    if (!output?.clientHeight) return;
    stickToBottomRef.current = output.scrollHeight - output.scrollTop - output.clientHeight < 2;
    updateWindow();
  }

  useLayoutEffect(() => {
    const output = outputRef.current!;
    const previous = previousContentRef.current;
    const changed = previous !== content;
    if (changed && content.removed > previous.removed) {
      let lostRows = 0,
        lostMatches = 0;
      for (const block of previousBlocks.current) {
        if (block.block.start >= content.removed) break;
        for (const row of block.rows) {
          if (row.index >= content.removed) break;
          lostRows++;
          lostMatches += row.matches.length;
        }
      }
      // A wheel event may have moved the pane since the last React render.
      // Lowering a limit can also clamp scrollTop before layout effects run.
      if (!stickToBottomRef.current) {
        const clamped = content.length < previous.length && output.scrollTop + output.clientHeight >= output.scrollHeight - 1;
        const top = clamped ? Math.max(viewport.top, output.scrollTop) : output.scrollTop;
        output.scrollTop = Math.max(0, top - lostRows * viewport.lineHeight);
      }
      if (lostMatches) setMatchIndex((old) => Math.max(-1, old - lostMatches));
    }
    previousBlocks.current = blocks;
    previousContentRef.current = content;
    if (changed && stickToBottomRef.current) output.scrollTop = output.scrollHeight;
    updateWindow();
  }, [content, blocks, updateWindow]);

  // First move the window to the match. On the following layout pass its
  // mark exists and we can reveal the exact column, even on a long line.
  useLayoutEffect(() => {
    if (!pendingJump.current) return;
    const output = outputRef.current!;
    const mark = currentMarkRef.current;
    if (!mark) {
      const row = matchRow(blocks, currentMatch);
      if (row >= 0 && output.clientHeight) {
        output.scrollTop = Math.max(0, row * viewport.lineHeight - output.clientHeight / 2);
        updateScrollStickiness();
      }
      return;
    }
    pendingJump.current = false;
    const outputBox = output.getBoundingClientRect();
    const markBox = mark.getBoundingClientRect();
    output.scrollTop += verticalShift(markBox.top - outputBox.top, markBox.height, output.clientHeight);
    output.scrollLeft += horizontalShift(markBox.left - outputBox.left, markBox.width, output.clientWidth);
    updateScrollStickiness();
  });

  // Blank space before each range keeps pinned selection endpoints in
  // document order. Only the tail spacer needs its own element.
  const mounted = windowRows(blocks, visibleCount, viewport.top, viewport.height, viewport.lineHeight, viewport.pinned);
  const remaining = visibleCount - (mounted.at(-1)?.position ?? -1) - 1;
  async function downloadFullAndClose() {
    await onDownloadFull();
    setDownloadMenuOpen(false);
  }

  function downloadVisibleAndClose() {
    onDownloadVisible(visibleLogText(blocks));
    setDownloadMenuOpen(false);
  }

  return (
    <section className="logs-viewer">
      <div className="logs-toolbar">
        {targetPods.length > 1 ? (
          <label>
            {t("logs.pod")}
            <select disabled={!connected} value={selectedTargetPod} onChange={(event) => onTargetPodChange?.(event.target.value)}>
              <option value="">{t("logs.allPods")}</option>
              {targetPods.map((name) => (
                <option value={name} key={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {containers.length > 1 || allowAllContainers ? (
          <label>
            {t("logs.container")}
            <select disabled={!connected} value={selectedContainer} onChange={(event) => onContainerChange(event.target.value)}>
              {allowAllContainers ? <option value="">{t("logs.allContainers")}</option> : null}
              {containers.map((name) => (
                <option value={name} key={name}>
                  {initContainers.includes(name) ? `${name} (init)` : name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          {t("logs.tail")}
          <select disabled={!connected} value={tail} onChange={(event) => onTailChange(Number(event.target.value))}>
            {[100, 300, 500, 1000, 2000, 5000].map((value) => (
              <option value={value} key={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <label className="logs-checkbox">
          <input type="checkbox" disabled={!connected} checked={timestamps} onChange={(event) => onTimestampsChange(event.target.checked)} />
          {t("logs.timestamps")}
        </label>
        <label className="logs-checkbox">
          <input type="checkbox" disabled={!connected} checked={previous} onChange={(event) => onPreviousChange(event.target.checked)} />
          {t("logs.previous")}
        </label>
        <label className="logs-checkbox">
          <input type="checkbox" disabled={!connected} checked={follow} onChange={(event) => onFollowChange(event.target.checked)} />
          {t("logs.follow")}
        </label>
        <span className="logs-action-tooltip" data-tooltip={t("logs.refresh")}>
          <AsyncActionButton
            className="icon-button logs-icon-action"
            phase={refreshFeedback.phase}
            labels={refreshActionLabels(t)}
            onClick={() => refreshFeedback.trigger(onRefresh)}
            disabled={!connected || loading}
          />
        </span>
        <span className="logs-action-tooltip" data-tooltip={t("logs.copy")}>
          <button className="icon-button logs-icon-action" onClick={onCopy} disabled={!content.length} aria-label={t("logs.copy")}>
            <Copy size={18} />
          </button>
        </span>
        <span className="logs-action-tooltip" data-tooltip={t("logs.download")}>
          <button className="icon-button logs-icon-action" onClick={() => setDownloadMenuOpen((current) => !current)} disabled={!content.length || downloadLoading} aria-label={t("logs.download")}>
            <Download size={18} />
          </button>
        </span>
        {onDetach ? (
          <span className="logs-action-tooltip" data-tooltip={t("logs.detach")}>
            <button type="button" className="icon-button logs-icon-action" onClick={onDetach} aria-label={t("logs.detach")}>
              <ExternalLink size={18} />
            </button>
          </span>
        ) : null}
      </div>
      {downloadMenuOpen ? (
        <section className="logs-download-choice" aria-label={t("logs.download")}>
          <div>
            <strong>{t("logs.download")}</strong>
            <p>{t(deploymentLogs ? "logs.downloadHintDeployment" : "logs.downloadHintPod")}</p>
          </div>
          <div className="logs-download-choice-actions">
            <button onClick={downloadVisibleAndClose} disabled={!hasText || downloadLoading}>
              {t("logs.currentView")}
            </button>
            <button onClick={downloadFullAndClose} disabled={!connected || downloadLoading}>
              {downloadLoading ? t("logs.downloading") : t(deploymentLogs ? "logs.fullDeployment" : "logs.fullPod")}
            </button>
            <button onClick={() => setDownloadMenuOpen(false)} disabled={downloadLoading}>
              {t("common.cancel")}
            </button>
          </div>
        </section>
      ) : null}
      <div className="logs-search-row">
        <label className="logs-search">
          <Search size={14} />
          <input
            value={query}
            onChange={(event) => {
              onQueryChange(event.target.value);
              pendingJump.current = false;
              setMatchIndex(-1);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                jumpMatch(event.shiftKey ? -1 : 1);
              }
            }}
            placeholder={t("logs.search")}
            aria-label={t("logs.search")}
          />
          <span data-removed={content.removed}>{loading ? t("common.refreshing") : filtering ? `${visibleCount}/${content.length}` : `${content.length} ${t("logs.lines")}`}</span>
        </label>
        <div className="logs-search-actions">
          <label className="logs-checkbox">
            <input
              type="checkbox"
              checked={filterMatches}
              onChange={(event) => {
                pendingJump.current = currentMatch >= 0;
                onFilterMatchesChange(event.target.checked);
              }}
            />
            {t("logs.matchesOnly")}
          </label>
          <span className="match-counter">{normalizedQuery ? `${currentMatch >= 0 ? currentMatch + 1 : 0}/${matchCount}` : ""}</span>
          <span className="logs-action-tooltip" data-tooltip={`${t("logs.previousMatch")} (Shift+Enter)`}>
            <button className="icon-button logs-icon-action" disabled={matchCount === 0} onClick={() => jumpMatch(-1)} aria-label={t("logs.previousMatch")}>
              <ChevronUp size={18} />
            </button>
          </span>
          <span className="logs-action-tooltip" data-tooltip={`${t("logs.nextMatch")} (Enter)`}>
            <button className="icon-button logs-icon-action" disabled={matchCount === 0} onClick={() => jumpMatch(1)} aria-label={t("logs.nextMatch")}>
              <ChevronDown size={18} />
            </button>
          </span>
        </div>
      </div>
      {content.removed > 0 && (
        <p className="log-retention-notice">
          {t("logs.evicted")} {content.removed.toLocaleString()}. {t("logs.retainedHint")}
        </p>
      )}
      {follow ? (
        <p className="terminal-muted" role="status">
          {t(reconnecting ? "logs.reconnecting" : deploymentLogs ? "logs.deploymentFollowHint" : "logs.followHint")}
        </p>
      ) : null}
      <pre
        className="logs-output"
        ref={outputRef}
        onScroll={updateScrollStickiness}
        onCopy={(event) => {
          const text = selectedLogText(event.currentTarget, blocks);
          if (text) {
            event.clipboardData.setData("text/plain", text);
            event.preventDefault();
          }
        }}
      >
        {visibleCount === 0 ? (
          <span className="terminal-muted">{t(filtering && content.length > 0 ? "logs.noMatches" : "logs.empty")}</span>
        ) : (
          mounted.map(({ row, position, offset }, i) => (
            <LogRows
              key={row.index}
              row={row}
              position={position}
              columns={i === 0 ? columns : 0}
              gap={(position - (mounted[i - 1]?.position ?? -1) - 1) * viewport.lineHeight}
              last={position === visibleCount - 1}
              current={currentMatch - offset}
              markRef={markRef}
            />
          ))
        )}
        {remaining > 0 && <span aria-hidden="true" style={{ display: "block", height: remaining * viewport.lineHeight }} />}
      </pre>
    </section>
  );
}

const LogRows = memo(function LogRows({
  row,
  position,
  columns,
  gap,
  last,
  current,
  markRef,
}: {
  row: LogBlockView["rows"][number];
  position: number;
  columns: number;
  gap: number;
  last: boolean;
  current: number;
  markRef: RefCallback<HTMLElement>;
}) {
  return (
    <span className="log-line" data-log-row={position} style={{ marginTop: gap, minWidth: columns ? columns + "ch" : undefined }}>
      {renderLogLine(row.line, row.matches, current, markRef)}
      {last ? "" : "\n"}
    </span>
  );
});

// Every occurrence in the line is marked, not just the first one, and the one
// the arrows are standing on is picked out of them. The marks are decoration
// only - the log pane is not editable, and nothing here is selected. A mark is
// one element even when it spans two colours, so the arrows land on the whole
// occurrence.
function renderLogLine(line: AnsiLine, lineMatches: LogMatch[], current: number, currentRef: RefCallback<HTMLElement>): ReactNode {
  if (!lineMatches.length) return renderColored(line, 0, line.text.length, "t");
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of lineMatches) {
    if (match.from > cursor) parts.push(renderColored(line, cursor, match.from, `t${cursor}`));
    const isCurrent = match.index === current;
    parts.push(
      <mark className={isCurrent ? "is-current" : undefined} key={match.index} ref={isCurrent ? currentRef : undefined}>
        {renderColored(line, match.from, match.to, `m${match.index}`)}
      </mark>,
    );
    cursor = match.to;
  }
  if (cursor < line.text.length) parts.push(renderColored(line, cursor, line.text.length, `t${cursor}`));
  return parts;
}

// The stretch [from, to) of a line, with the coloured parts of it in spans.
function renderColored(line: AnsiLine, from: number, to: number, keyPrefix: string): ReactNode {
  const runs = line.runs.filter((run) => run.to > from && run.from < to);
  if (!runs.length) return line.text.slice(from, to);
  const parts: ReactNode[] = [];
  let cursor = from;
  for (const run of runs) {
    const start = Math.max(run.from, from);
    const end = Math.min(run.to, to);
    if (start > cursor) parts.push(line.text.slice(cursor, start));
    parts.push(
      <span style={run.style} key={`${keyPrefix}-${start}`}>
        {line.text.slice(start, end)}
      </span>,
    );
    cursor = end;
  }
  if (cursor < to) parts.push(line.text.slice(cursor, to));
  return parts;
}
