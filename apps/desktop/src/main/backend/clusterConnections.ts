import { AsyncLocalStorage } from "node:async_hooks";

// Every cluster the user has opened leaves background work behind it: a usage
// sampler polling on a timer and one kubectl watch process per resource kind
// being viewed. Nothing used to stop that when the user moved on, so a session
// spent across eight clusters ended with eight samplers and eight sets of watch
// processes still running against clusters nobody was looking at.
//
// This registry is the switch. A cluster is connected only while KubeDeck is
// allowed to talk to it on its own; disconnecting releases the runtime and
// keeps it released, so a stray list load cannot quietly revive it.
export class ClusterConnectionRegistry {
  private readonly connected = new Set<string>();

  private readonly sessions = new Map<string, symbol>();
  private readonly requestSession = new AsyncLocalStorage<symbol>();

  withSession<T>(clusterId: string, run: () => T) {
    return this.requestSession.run(this.sessions.get(clusterId) ?? Symbol(), run);
  }

  private readonly profileChecks = new Map<string, () => boolean>();

  profileChanged(clusterId: string) {
    const expected = this.requestSession.getStore();
    if (expected && expected !== this.sessions.get(clusterId)) return true;
    return this.profileChecks.get(clusterId)?.() ?? false;
  }

  private sequence = 0;
  private lastSuccess = 0;
  private readonly opening = new Map<string, number>();

  // Different clusters can connect concurrently. Only the newest successful
  // choice owns the preference restored on the next launch.
  beginOpen(clusterId: string, profileChanged: () => boolean) {
    const ticket = ++this.sequence;
    this.opening.set(clusterId, ticket);
    return {
      commit: <T>(persist: (remember: boolean) => T): T => {
        if (this.opening.get(clusterId) !== ticket) throw new DOMException("Connection superseded", "AbortError");
        const result = persist(ticket > this.lastSuccess);
        this.lastSuccess = Math.max(this.lastSuccess, ticket);
        this.opening.delete(clusterId);
        this.profileChecks.set(clusterId, profileChanged);
        this.connect(clusterId);
        return result;
      },
      release: () => {
        if (this.opening.get(clusterId) !== ticket) return false;
        this.opening.delete(clusterId);
        return !this.isConnected(clusterId);
      },
    };
  }

  connect(clusterId: string): void {
    if (clusterId && !this.connected.has(clusterId)) this.sessions.set(clusterId, Symbol());
    if (clusterId) this.connected.add(clusterId);
  }

  disconnect(clusterId: string): void {
    this.opening.delete(clusterId);
    this.profileChecks.delete(clusterId);
    this.sessions.delete(clusterId);
    this.connected.delete(clusterId);
  }

  isConnected(clusterId: string): boolean {
    return this.connected.has(clusterId);
  }

  list(): string[] {
    return [...this.connected];
  }

  // Removing a cluster takes its connection state with it, so re-importing the
  // same kubeconfig does not come back pre-connected.
  forget(clusterId: string): void {
    this.disconnect(clusterId);
  }
}
