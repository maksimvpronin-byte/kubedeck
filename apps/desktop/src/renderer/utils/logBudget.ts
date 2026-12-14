import { defaultLogLimits, type LogLimits } from "../../shared/logLimits";
import { emptyLogs, type LogHistory, trimLogs } from "./logHistory";

const MiB = 1024 * 1024;
type Entry = { history: LogHistory; notify: () => void };

// A workspace owns the dock and all popup sessions. Account for each only
// once, even when its portal moves between documents.
export class LogBudget {
  private entries = new Set<Entry>();
  constructor(private limits: LogLimits = defaultLogLimits) {}
  configure(limits: LogLimits) {
    this.limits = limits;
    this.balance();
  }
  session() {
    const entry: Entry = { history: emptyLogs, notify: () => {} };
    return {
      subscribe: (notify: () => void) => {
        entry.notify = notify;
        this.entries.add(entry);
        return () => {
          this.entries.delete(entry);
          entry.notify = () => {};
        };
      },
      read: () => entry.history,
      write: (action: LogHistory | ((current: LogHistory) => LogHistory)) => {
        const next = typeof action === "function" ? action(entry.history) : action;
        if (next === entry.history) return;
        entry.history = next;
        this.balance(entry);
      },
    };
  }
  private balance(changed?: Entry) {
    const { lines, sessionMiB, totalMiB } = this.limits;
    const pending = new Set<Entry>();
    if (changed) pending.add(changed);
    const limit = (entry: Entry, bytes: number) => {
      const next = trimLogs(entry.history, lines, bytes);
      if (next !== entry.history) {
        entry.history = next;
        pending.add(entry);
      }
    };
    const entries = Array.from(this.entries);
    for (const entry of entries) limit(entry, sessionMiB * MiB);
    // Small histories keep their actual usage. Divide the rest equally
    // between larger ones, returning unused space after whole-line eviction.
    let available = totalMiB * MiB;
    entries.sort((a, b) => a.history.bytes - b.history.bytes);
    entries.forEach((entry, i) => {
      limit(entry, Math.floor(available / (entries.length - i)));
      available -= entry.history.bytes;
    });
    for (const entry of pending) entry.notify();
  }
}
