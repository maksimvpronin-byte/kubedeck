import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import { readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { Agent, type IncomingMessage, request } from "node:http";
import { createInterface } from "node:readline";
import { WebSocket } from "ws";
import type { FullReason, SnapshotStats } from "../../../shared/tableDiagnostics";
import { tableKind } from "../../../shared/tableRows";
import { type Footprint, payloadBytes, retainRevision } from "../cache/revisionBudget";

import { errorInfo } from "../errors";
import { buildKubectlCommand, type KubectlCommand } from "../kubectl/command";
import { classifyKubectlError, KubectlError, sanitizeKubectlText, truncateKubectlText } from "../kubectl/errors";
import { boundedLogLines } from "../logs/boundedLogLines";
import { scopedSignal } from "../requestCancellation";
import { tableProjection } from "../resources/normalizers";
import { isRecord, RequestValidationError } from "../validation";
import type { InformerCallbacks, WatchInformer } from "../watch/apiInformer";
import { mergeWatchSnapshot, type WatchBase } from "./watchSnapshot";

export type StreamProbeMode = "finite" | "before-first" | "idle" | "bulk";

export type ClusterHelperSpawn = (executable: string) => ChildProcessWithoutNullStreams;

export type ClusterHelperStatus =
  | { state: "unconfigured" | "unavailable" | "idle" | "starting" | "failed" | "closing" }
  | { state: "ready"; version: string; protocolVersion: number; capabilities: string[] };

export function kubeconfigRevision(path: string) {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return "";
  }
}
type ConnectedCluster = {
  revision: string;
  kubeconfigPath: string;
  lifetime: AbortController;
  signal: AbortSignal;
  registration?: Promise<string>;
};

type RunningHelper = {
  child: ChildProcessWithoutNullStreams;
  token: string;
  ready: Promise<Handshake>;
  handshake?: Handshake;
  exited: Promise<void>;
};

function waitFor<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const listener = addAbortListener(signal, () => reject(signal.reason));
    void pending.then(resolve, reject).finally(() => listener[Symbol.dispose]());
  });
}

type Handshake = { port: number; version: string; protocolVersion: number; capabilities: string[] };

function readHandshake(child: ChildProcessWithoutNullStreams): Promise<Handshake> {
  return new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => finish(new Error("Go helper startup timed out")), 3000);

    function failed() {
      finish(new Error("Unable to start Go helper"));
    }

    function finish(result: Error | Handshake) {
      clearTimeout(timer);
      child.stdout.off("data", receive);
      child.off("error", failed);
      child.off("close", failed);
      if (result instanceof Error) reject(result);
      else resolve(result);
    }

    function receive(chunk: Buffer) {
      output += chunk.toString("utf8");
      const end = output.indexOf("\n");
      if (end < 0 && output.length <= 4096) return;
      if (end < 0 || end > 4096) return finish(new Error("Go helper handshake exceeds its size limit"));
      try {
        const { version = "unknown", protocolVersion, port, capabilities } = JSON.parse(output.slice(0, end));
        if (protocolVersion !== 1) return finish(new Error("Incompatible Go helper protocol version"));
        if (
          !Number.isInteger(port) ||
          port < 1 ||
          port > 65535 ||
          typeof version !== "string" ||
          !/^[-.0-9A-Za-z+]{1,64}$/.test(version) ||
          !Array.isArray(capabilities) ||
          !capabilities.every((value) => typeof value === "string" && /^[A-Za-z0-9]{1,64}$/.test(value)) ||
          !capabilities.includes("Health")
        ) {
          return finish(new Error("Invalid Go helper handshake"));
        }
        finish({ port, version, protocolVersion, capabilities });
      } catch {
        finish(new Error("Invalid Go helper handshake"));
      }
    }

    child.stdout.on("data", receive);
    child.once("error", failed);
    child.once("close", failed);
  });
}

export class ClusterHelper {
  private readonly agent = new Agent({ keepAlive: true });
  private readonly shutdown = new AbortController();
  private readonly watchBases = new Map<string, WatchBase & Footprint & { stats: SnapshotStats }>();
  private readonly clusters = new Map<string, ConnectedCluster>();
  private running: RunningHelper | null = null;
  private failed = false;
  private closing: Promise<void> | null = null;

  constructor(
    private readonly executable: string,
    private readonly launch: ClusterHelperSpawn = (executable) => spawn(executable, [], { stdio: "pipe", windowsHide: true }),
    private readonly currentPath?: (id: string) => string | undefined,
  ) {}

  profileChanged(clusterId: string) {
    const profile = this.clusters.get(clusterId);
    return !!profile && ((this.currentPath !== undefined && this.currentPath(clusterId) !== profile.kubeconfigPath) || profile.revision !== kubeconfigRevision(profile.kubeconfigPath));
  }
  connectCluster(clusterId: string, kubeconfigPath: string): void {
    const current = this.clusters.get(clusterId);
    if (current?.kubeconfigPath === kubeconfigPath) {
      if (this.profileChanged(clusterId)) throw new RequestValidationError(409, "KUBECONFIG_CHANGED", "Kubeconfig changed. Disconnect and reconnect.");
      return;
    }
    this.disconnectCluster(clusterId);
    const lifetime = new AbortController();
    this.clusters.set(clusterId, { kubeconfigPath, revision: kubeconfigRevision(kubeconfigPath), lifetime, signal: this.requestSignal(lifetime.signal) });
  }

  clusterSignal(clusterId: string): AbortSignal | undefined {
    return this.clusters.get(clusterId)?.lifetime.signal;
  }

  disconnectCluster(clusterId: string): void {
    const current = this.clusters.get(clusterId);
    this.clusters.delete(clusterId);
    current?.lifetime.abort(new DOMException("Cluster generation disconnected", "AbortError"));
  }

  async listNamespaces(clusterId: string, caller?: AbortSignal): Promise<Record<string, unknown>> {
    const { response, signal } = await this.openClusterRequest(clusterId, "ListNamespaces", "/namespaces", new URLSearchParams(), caller, 30_000);
    return this.readItems(response, signal, 64 * 1024 * 1024);
  }

  async discoverResources(clusterId: string, caller: AbortSignal): Promise<Record<string, unknown>> {
    const { response, signal } = await this.openClusterRequest(clusterId, "DiscoverResources", "/discovery", new URLSearchParams(), caller, 30_000);
    return this.readItems(response, signal, 16 * 1024 * 1024);
  }

  async listObjects(clusterId: string, resource: string, namespace: string, caller?: AbortSignal): Promise<Record<string, unknown>> {
    const query = new URLSearchParams({ resource, namespace });
    const { response, signal } = await this.openClusterRequest(clusterId, "ListObjects", "/objects", query, caller, 47_000);
    return this.readItems(response, signal, 64 * 1024 * 1024);
  }

  async panelObjects(panel: import("./panels").Panel, clusterId: string, resource: string, namespace: string, caller?: AbortSignal, name?: string): Promise<unknown[]> {
    const query = new URLSearchParams({ panel, resource, namespace });
    if (name) query.set("name", name);
    const timeout = name ? 30000 : panel === "search" ? 10000 : panel === "related" ? 25000 : 45000;
    const limit = name ? 16 : panel === "search" || panel === "related" ? 12 : 64;
    const deadline = AbortSignal.timeout(timeout);
    try {
      const reader = caller ? AbortSignal.any([caller, deadline]) : deadline;
      const { response, signal } = await this.openClusterRequest(clusterId, "PanelObjects", "/objects", query, reader, timeout + 2000);
      return (await this.readItems(response, signal, limit * 1024 * 1024)).items as unknown[];
    } catch (error) {
      if (deadline.aborted) throw new KubectlError(errorInfo("TIMEOUT", "Kubernetes API request timed out"));
      throw error;
    }
  }

  async objectDetails(operation: "events" | "endpoints", target: { clusterId: string; resource: string; namespace: string; name: string }, caller: AbortSignal): Promise<Record<string, unknown>> {
    const query = new URLSearchParams({ operation, resource: target.resource, namespace: target.namespace, name: target.name });
    const endpoints = operation === "endpoints";
    const { response, signal } = await this.openClusterRequest(target.clusterId, "ObjectDetails", "/object-details", query, caller, endpoints ? 17_000 : 62_000);
    return this.readItems(response, signal, (endpoints ? 8 : 16) * 1024 * 1024 + 1024);
  }

  async objectYaml(target: { clusterId: string; resource: string; namespace: string; name: string }, caller: AbortSignal) {
    const { clusterId, resource, namespace, name } = target;
    const query = new URLSearchParams({ operation: "yaml", resource: resource === "pod" ? "pods" : resource, namespace, name });
    const { response, signal } = await this.openClusterRequest(clusterId, "ObjectDetails", "/object-details", query, caller, 32000);
    return this.readText(response, signal, 16 * 1024 * 1024);
  }

  async kubectlDetail(operation: "yaml" | "describe", target: { clusterId: string; resource: string; namespace: string; name: string }, command: KubectlCommand, caller: AbortSignal): Promise<string> {
    const built = buildKubectlCommand(command);
    const body = JSON.stringify({
      operation,
      resource: target.resource,
      namespace: target.namespace,
      name: target.name,
      executable: built.executable,
      noProxy: built.environment.NO_PROXY ?? "",
    });
    const { response, signal } = await this.openClusterRequest(target.clusterId, "KubectlDetail", "/kubectl-detail", new URLSearchParams(), caller, 35_000, [200, 502], body);
    const failed = response.statusCode === 502;
    const output = await this.readText(response, signal, failed ? 12_000 : command.maxOutputBytes);
    if (!failed) return output;
    const rawStderr = truncateKubectlText(sanitizeKubectlText(output));
    const header = response.headers["x-kubedeck-error-code"];
    const code = typeof header === "string" && header !== "KUBECTL_COMMAND_FAILED" ? header : classifyKubectlError(output);
    const message = code === "KUBECTL_NOT_FOUND" ? "kubectl not found" : code === "TIMEOUT" ? "kubectl command timed out" : "kubectl command failed";
    throw new KubectlError({ code, message, rawStderr, commandPreview: built.preview });
  }

  async readMetrics(clusterId: string, operation: string, namespace: string, node: string, command: KubectlCommand, caller?: AbortSignal): Promise<string> {
    const query = new URLSearchParams({ operation, namespace, node, history: String(command.timeoutSeconds === 20) });
    const { response, signal } = await this.openClusterRequest(clusterId, "ReadMetrics", "/metrics", query, caller, (command.timeoutSeconds + 2) * 1000);
    return this.readText(response, signal, command.maxOutputBytes);
  }

  async startObjectWatch(clusterId: string, resource: string, namespace: string, callbacks: InformerCallbacks): Promise<WatchInformer> {
    const id = randomUUID();
    const controller = new AbortController();
    const query = new URLSearchParams({ watchId: id, resource, namespace, compact: String(tableProjection(resource) !== null) });
    const { response, signal } = await this.openClusterRequest(clusterId, "WatchObjects", "/watch", query, controller.signal, 60_000);
    let synced = true;
    const bases = this.watchBases;
    const stats: SnapshotStats = { full: 0, deltas: 0, evictions: 0, bytes: 0 };
    let checkedAt = 0;
    let nextFull: FullReason = "initial";
    function full(reason: FullReason) {
      stats.full++;
      stats.lastReason = reason;
    }
    let epoch = 0;
    const pending = new Map<string, { readers: number; controller: AbortController; result: Promise<Record<string, unknown> | null> }>();
    function invalidate() {
      synced = false;
      checkedAt = 0;
      nextFull = "resync";
      bases.delete(id);
      pending.clear();
      epoch++;
    }
    const consume = async () => {
      let failure = "WATCH_STREAM_ENDED";
      try {
        for await (const line of boundedLogLines(response, 16_384)) {
          const notice: unknown = JSON.parse(line);
          if (!isRecord(notice)) throw new Error("Invalid watch notification");
          if (notice.type === "UNSYNCED") {
            invalidate();
            callbacks.unsynced?.();
          } else if (notice.type === "RESYNC") {
            synced = true;
            callbacks.resynced();
          } else if (notice.type === "FAILED") {
            if (typeof notice.code === "string" && notice.code) failure = notice.code;
            break;
          } else if (typeof notice.type === "string" && typeof notice.name === "string" && typeof notice.namespace === "string") {
            pending.clear();
            callbacks.changed({ eventType: notice.type, name: notice.name, namespace: notice.namespace });
          }
        }
      } catch {
        failure = "WATCH_STREAM_FAILED";
      } finally {
        invalidate();
        response.destroy();
        if (!signal.aborted) callbacks.failed(new KubectlError(errorInfo(failure, "Go Kubernetes watch ended")));
      }
    };
    setImmediate(() => void consume());

    const read = async (filter?: string, caller?: AbortSignal): Promise<Record<string, unknown> | null> => {
      if (!synced || signal.aborted) return null;
      const { signal: requestSignal, dispose } = scopedSignal(signal, caller);
      try {
        const generation = epoch;
        const incremental = Boolean(tableKind(resource)) && !filter;
        const base = incremental ? bases.get(id) : undefined;
        const query = new URLSearchParams({ watchId: id, namespace: filter ?? "" });
        if (base) query.set("since", base.revision);
        for (;;) {
          const snapshot = await this.openClusterRequest(clusterId, "WatchObjects", "/watch-snapshot", query, requestSignal, 10_000, [200, 204]);
          if (snapshot.response.statusCode === 204) {
            snapshot.response.resume();
            return null;
          }
          const data = await this.readItems(snapshot.response, snapshot.signal, 64 * 1024 * 1024);
          if (epoch !== generation || requestSignal.aborted) return null;
          checkedAt = Date.now();
          if (!incremental || (data.revision === undefined && data.baseRevision === undefined)) {
            full(filter ? "filter" : "format");
            return data;
          }
          const merged = mergeWatchSnapshot(data, query.has("since") ? base : undefined, resource);
          if (merged) {
            if (data.baseRevision !== undefined) stats.deltas++;
            else full(query.has("since") ? "journal" : base ? "format" : stats.evictions && nextFull === "initial" ? "evicted" : nextFull);
            if (bases.get(id) === base && merged.base !== base) {
              const { ordered } = merged.base;
              const retained = retainRevision(bases, id, { ...merged.base, clusterId, count: ordered.length, bytes: payloadBytes(ordered), stats }, (entry) => entry.stats.evictions++);
              nextFull = retained ? "initial" : "limit";
            }
            return { ...merged.snapshot, tableSnapshotBytes: data.tableSnapshotBytes };
          }
          if (!query.has("since")) return null;
          query.delete("since");
        }
      } catch {
        return null;
      } finally {
        dispose();
      }
    };
    return {
      get synced() {
        return synced && !signal.aborted;
      },
      get diagnostics() {
        if (!tableKind(resource)) return undefined;
        return { ...stats, bytes: bases.get(id)?.bytes ?? 0, ageSeconds: checkedAt ? Math.max(0, (Date.now() - checkedAt) / 1000) : undefined };
      },
      preview: "Go Kubernetes LIST/WATCH",
      size: 0,
      snapshot: () => null,
      snapshotAsync: async (filter, caller) => {
        caller?.throwIfAborted();
        if (!tableKind(resource)) return read(filter, caller);
        // A change detaches the pending read. Existing readers can
        // finish, but a later request must check the new revision in Go.
        const key = filter ?? "";
        let load = pending.get(key);
        if (!load) {
          const owner = new AbortController();
          const result = read(filter, owner.signal).finally(() => {
            if (pending.get(key)?.controller === owner) pending.delete(key);
          });
          load = { readers: 0, controller: owner, result };
          pending.set(key, load);
        }
        load.readers++;
        try {
          return await (caller ? waitFor(load.result, caller) : load.result);
        } finally {
          if (--load.readers === 0) {
            if (pending.get(key) === load) pending.delete(key);
            load.controller.abort();
          }
        }
      },
      stop: () => {
        invalidate();
        controller.abort();
      },
    };
  }

  private async readItems(response: IncomingMessage, signal: AbortSignal, limit: number): Promise<Record<string, unknown>> {
    const data: unknown = JSON.parse(await this.readText(response, signal, limit));
    if (!isRecord(data) || !Array.isArray(data.items)) throw new Error("Invalid Go resource response");
    return data;
  }

  private async readText(response: IncomingMessage, signal: AbortSignal, limit: number): Promise<string> {
    try {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of response) {
        bytes += chunk.length;
        if (bytes > limit) throw new Error("Go response exceeds its size limit");
        chunks.push(chunk);
      }
      signal.throwIfAborted();
      return Buffer.concat(chunks, bytes).toString("utf8");
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      if (!response.complete) response.destroy();
    }
  }

  async session(clusterId: string, route: "terminal" | "forward", payload: object, caller?: AbortSignal) {
    const profile = this.clusters.get(clusterId);
    if (!profile) throw new Error("Cluster is disconnected");
    if (this.profileChanged(clusterId)) throw new RequestValidationError(409, "KUBECONFIG_CHANGED", "Kubeconfig changed. Disconnect and reconnect.");
    this.mutationScope.getStore()?.throwIfAborted();
    const lifetime = profile.signal;
    const signal = AbortSignal.any([lifetime, ...(caller ? [caller] : [])]);
    signal.throwIfAborted();
    const generation = await waitFor(profile.registration ?? this.registerCluster(profile, lifetime), signal);
    const running = this.running;
    if (!running) throw new Error("Go helper stopped");
    const { port, capabilities } = await waitFor(running.ready, signal);
    if (!capabilities.includes(route === "terminal" ? "PodTerminal" : "PortForward")) throw new Error("Unsupported Go session");
    return new Promise<{ socket: WebSocket; ready: string }>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/${route}?generation=${generation}`, {
        headers: { Authorization: "Bearer " + running.token },
        perMessageDeflate: false,
        // pause() cannot stop frames already in the same read as "ready".
        // Let the session caller attach its listener before the next message.
        allowSynchronousEvents: false,
      });
      const timer = setTimeout(() => socket.terminate(), 20000);
      const abort = addAbortListener(signal, () => socket.terminate());
      socket.once("open", () => socket.send(JSON.stringify(payload)));
      socket.on("error", () => socket.terminate());
      socket.once("close", () => {
        clearTimeout(timer);
        abort[Symbol.dispose]();
        reject(new Error("Go session could not be opened"));
      });
      socket.once("message", (data) => {
        clearTimeout(timer);
        socket.pause();
        resolve({ socket, ready: data.toString() });
      });
    });
  }

  private readonly mutationScope = new AsyncLocalStorage<AbortSignal>();
  withGeneration<T>(id: string, run: () => T): T {
    const signal = this.clusterSignal(id);
    return signal ? this.mutationScope.run(signal, run) : run();
  }

  async cliStream(command: KubectlCommand, caller?: AbortSignal) {
    const built = buildKubectlCommand(command);
    const payload = { args: command.args, executable: built.executable, noProxy: built.environment.NO_PROXY ?? "", seconds: command.timeoutSeconds, limit: command.maxOutputBytes };
    const { response, signal } = await this.openClusterRequest(
      command.clusterId,
      "CliRead",
      "/read",
      new URLSearchParams(),
      caller,
      command.timeoutSeconds ? command.timeoutSeconds * 1000 + 3000 : 20000,
      [200, 502],
      JSON.stringify(payload),
    );
    if (response.statusCode === 502) {
      const stderr = await this.readText(response, signal, 12000);
      const header = response.headers["x-kubedeck-error-code"];
      const code = typeof header === "string" && header !== "KUBECTL_COMMAND_FAILED" ? header : classifyKubectlError(stderr);
      throw new KubectlError({
        code,
        message: code === "KUBECTL_NOT_FOUND" ? "kubectl not found" : "kubectl read failed",
        rawStderr: truncateKubectlText(sanitizeKubectlText(stderr)),
        commandPreview: built.preview,
      });
    }
    return response;
  }

  async cliRead(command: KubectlCommand, caller?: AbortSignal) {
    const response = await this.cliStream(command, caller);
    const stdout = await this.readText(response, this.requestSignal(caller), command.maxOutputBytes);
    return { ok: true, stdout, stderr: "", returnCode: 0, commandPreview: buildKubectlCommand(command).preview };
  }

  async cliWatch(command: KubectlCommand, callbacks: InformerCallbacks): Promise<WatchInformer> {
    const controller = new AbortController();
    const response = await this.cliStream(command, controller.signal);
    const lines = createInterface({ input: response, crlfDelay: Infinity });
    lines.on("error", () => response.destroy());
    lines.on("line", (line) => {
      try {
        const item = JSON.parse(line);
        callbacks.changed({ ...item, namespace: item.namespace || "_cluster" });
      } catch {
        response.destroy();
      }
    });
    response.on("error", () => {});
    response.once("close", () => {
      lines.close();
      if (!controller.signal.aborted) callbacks.failed(new KubectlError(errorInfo("WATCH_FAILED", "kubectl watch closed")));
    });
    return { preview: buildKubectlCommand(command).preview, synced: false, size: 0, snapshot: () => null, stop: () => controller.abort() };
  }

  async checkNames(command: KubectlCommand) {
    const scope = this.mutationScope.getStore();
    scope?.throwIfAborted();
    const { stdout } = await this.cliRead(command, scope);
    return new Set(
      stdout
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((line) => line.split("/").at(-1)),
    );
  }
  async bulkPlan(clusterId: string, action: string, targets: { name: string; namespace: string; labels: string[] }[]) {
    if (this.profileChanged(clusterId)) throw new RequestValidationError(409, "KUBECONFIG_CHANGED", "Kubeconfig changed. Disconnect and reconnect.");
    this.mutationScope.getStore()?.throwIfAborted();
    const { response, signal } = await this.openClusterRequest(clusterId, "BulkPlan", "/bulk-plan", new URLSearchParams(), undefined, 10000, 200, JSON.stringify({ action, targets }));
    const groups: number[][] = JSON.parse(await this.readText(response, signal, 65536));
    const seen = new Set<number>();
    for (const group of groups) {
      if (!group.length) throw new Error("Empty batch");
      for (const i of group) {
        const t = targets[i],
          first = targets[group[0]];
        if (!Number.isInteger(i) || !t || seen.has(i) || t.namespace !== first.namespace || JSON.stringify(t.labels) !== JSON.stringify(first.labels)) throw new Error("Invalid batch");
        seen.add(i);
      }
    }
    if (seen.size !== targets.length) throw new Error("Incomplete batch");
    return groups;
  }
  async setNodeScheduling(clusterId: string, name: string, action: "cordon" | "uncordon", uid: string, caller?: AbortSignal) {
    const commandPreview = "Kubernetes " + action + " node/" + name;
    const failure = (code: string, message: string) => new KubectlError({ ...errorInfo(code, message), commandPreview });
    if (this.mutationScope.getStore()?.aborted || caller?.aborted) throw failure("KUBECTL_CANCELLED", "Request cancelled before operation started");
    try {
      const { response, signal } = await this.openClusterRequest(clusterId, "NodeScheduling", "/node-scheduling", new URLSearchParams(), caller, 32000, 200, JSON.stringify({ name, action, uid }));
      const result: unknown = JSON.parse(await this.readText(response, signal, 2048));
      if (!isRecord(result) || typeof result.Code !== "string" || typeof result.Changed !== "boolean") throw new Error("Invalid scheduling response");
      if (result.Code === "WRITE_OUTCOME_UNKNOWN") {
        const observed = typeof result.Observed === "boolean" ? " Latest state: " + (result.Observed ? "cordoned." : "uncordoned.") : " Reload before retrying.";
        throw failure(result.Code, "Node update outcome unknown." + observed);
      }
      if (result.Code) throw failure(result.Code, result.Code === "CONFLICT" ? "Node changed. Reload before retrying." : "Node scheduling request failed.");
      return { commandPreview, stdout: "node/" + name + (result.Changed ? " " : " already ") + action + "ed\n" };
    } catch (error) {
      if (error instanceof KubectlError) throw error;
      throw failure("WRITE_OUTCOME_UNKNOWN", "Node update outcome unknown. Reload before retrying.");
    }
  }

  async write(command: KubectlCommand) {
    const built = buildKubectlCommand(command);
    const operation = command.args.includes("--dry-run=server") ? "dry-run" : command.args[0];
    const payload = {
      operation,
      args: command.args,
      executable: built.executable,
      noProxy: built.environment.NO_PROXY ?? "",
      input: command.stdinText,
      seconds: command.timeoutSeconds,
      limit: command.maxOutputBytes,
    };
    const failure = (code: string, message: string, stderr = "", stdout = "") =>
      new KubectlError({ code, message, rawStderr: truncateKubectlText(sanitizeKubectlText(stderr)), commandPreview: built.preview }, stdout);
    if (this.mutationScope.getStore()?.aborted) throw failure("KUBECTL_CANCELLED", "Cluster disconnected before operation started");
    try {
      const { response, signal } = await this.openClusterRequest(
        command.clusterId,
        "Write",
        "/write",
        new URLSearchParams(),
        undefined,
        (command.timeoutSeconds + 5) * 1000,
        200,
        JSON.stringify(payload),
      );
      const data: unknown = JSON.parse(await this.readText(response, signal, command.maxOutputBytes * 6 + 1024));
      if (!isRecord(data) || typeof data.Stdout !== "string" || typeof data.Stderr !== "string" || typeof data.Code !== "string") throw new Error("Invalid write response");
      if (data.Code) {
        const code = data.Code === "KUBECTL_COMMAND_FAILED" ? classifyKubectlError(data.Stderr) : data.Code;
        throw failure(
          code,
          code === "WRITE_OUTCOME_UNKNOWN"
            ? "Operation result unknown. Reload before retrying."
            : code === "KUBECTL_NOT_FOUND"
              ? "kubectl not found"
              : (operation === "dry-run" || operation === "replace") && data.Stderr
                ? "kubectl: " + data.Stderr
                : "kubectl command failed",
          data.Stderr,
          data.Stdout,
        );
      }
      return { ok: true, stdout: data.Stdout, stderr: "", commandPreview: built.preview, returnCode: 0 };
    } catch (error) {
      if (error instanceof KubectlError) throw error;
      throw failure(operation === "dry-run" ? "KUBECTL_COMMAND_FAILED" : "WRITE_OUTCOME_UNKNOWN", "Operation result unavailable. Reload before retrying.");
    }
  }

  async secret(
    target: { clusterId: string; namespace: string; name: string; operation: string },
    key?: string,
    encoded?: string,
    expected?: { uid: string; resourceVersion: string },
  ): Promise<Record<string, unknown>> {
    this.mutationScope.getStore()?.throwIfAborted();
    try {
      return await this.requestSecret(target, key, encoded, expected);
    } catch (error) {
      if (target.operation !== "update" || error instanceof KubectlError || error instanceof RequestValidationError) throw error;
      throw new KubectlError(errorInfo("WRITE_OUTCOME_UNKNOWN", "Secret update outcome unknown. Reload before retrying."));
    }
  }
  private async requestSecret(
    target: { clusterId: string; namespace: string; name: string; operation: string },
    key?: string,
    encoded?: string,
    expected?: { uid: string; resourceVersion: string },
  ): Promise<Record<string, unknown>> {
    const { namespace, name, operation } = target;
    const { response, signal } = await this.openClusterRequest(
      target.clusterId,
      "Secret",
      "/secret",
      new URLSearchParams(),
      undefined,
      63000,
      [200, 401, 403, 404, 409, 410, 422, 423, 502, 504],
      JSON.stringify({ namespace, name, operation, key, encoded, uid: expected?.uid, resourceVersion: expected?.resourceVersion }),
    );
    const body = await this.readText(response, signal, 8 * 1024 * 1024);
    switch (response.statusCode) {
      case 409:
        throw new RequestValidationError(409, "SECRET_CONFLICT", "Secret changed or lacks a resourceVersion. Reload and try again.");
      case 410:
        throw new RequestValidationError(404, "SECRET_KEY_NOT_FOUND", "Secret key was not found");
      case 423:
        throw new RequestValidationError(409, "SECRET_IMMUTABLE", "Immutable Secret cannot be updated");
      case 422:
        throw new RequestValidationError(422, "SECRET_VALUE_INVALID_BASE64", "Invalid Secret value");
      case 403:
        throw new KubectlError(errorInfo("FORBIDDEN", "Secret access forbidden"));
      case 401:
        throw new KubectlError(errorInfo("UNAUTHORIZED", "Unauthorized Secret access. Sign in again."));
      case 404:
        throw new KubectlError(errorInfo("NOT_FOUND", "Secret not found"));
      case 200:
        return JSON.parse(body);
      default:
        throw new KubectlError(errorInfo(operation === "update" ? "WRITE_OUTCOME_UNKNOWN" : "CLUSTER_UNAVAILABLE", "Secret operation failed. Reload before retrying."));
    }
  }

  async canI(clusterId: string, attrs: { verb: string; resource: string; subresource?: string; namespace: string; name?: string }, caller?: AbortSignal) {
    const { response, signal } = await this.openClusterRequest(clusterId, "CanI", "/can-i", new URLSearchParams(), caller, 17000, 200, JSON.stringify(attrs));
    const data: unknown = JSON.parse(await this.readText(response, signal, 1024));
    if (!isRecord(data) || typeof data.allowed !== "boolean") throw new Error("Invalid access review response");
    return { stdout: data.allowed ? "yes" : "no", commandPreview: "Kubernetes SelfSubjectAccessReview" };
  }

  async podExec(target: { uid: string; clusterId: string; namespace: string; name: string }, plan: { container: string; shell: string; command: string }, caller: AbortSignal) {
    const { namespace, name } = target;
    const { container, shell, command } = plan;
    const commandPreview = `exec pod/${name} -n ${namespace}${container ? " -c " + container : ""} -- ${shell} -lc [redacted]`;
    const failure = (code: string, message: string) => new KubectlError({ ...errorInfo(code, message), commandPreview });
    try {
      const { response, signal } = await this.openClusterRequest(
        target.clusterId,
        "PodExec",
        "/pod-exec",
        new URLSearchParams(),
        caller,
        78000,
        [200, 401, 403, 404, 408, 409, 412, 413, 422, 503],
        JSON.stringify({ uid: target.uid, namespace, name, container, shell, command }),
      );
      const text = await this.readText(response, signal, 96 * 1024 * 1024 + 1024);
      switch (response.statusCode) {
        case 409:
          throw failure("UID_MISMATCH", "Pod identity changed. Reopen the Pod.");
        case 412:
          throw failure("KUBECTL_AUTH_DENIED", "Access review denied create pods/exec");
        case 401:
          throw failure("UNAUTHORIZED", "Kubernetes authentication required");
        case 403:
          throw failure("FORBIDDEN", "Kubernetes API request forbidden");
        case 404:
          throw failure("NOT_FOUND", "Kubernetes resource not found");
        case 408:
          throw failure("TIMEOUT", "Pod exec timed out. Execution outcome unknown.");
        case 413:
          throw failure("OUTPUT_TOO_LARGE", "Pod exec exceeded the combined output limit. Execution outcome unknown.");
        case 422:
          throw failure("POD_EXEC_FAILED", "Kubernetes could not execute the remote command");
        case 503:
          throw failure("CLUSTER_UNAVAILABLE", "Kubernetes access review failed");
      }
      const data: unknown = JSON.parse(text);
      if (!isRecord(data) || typeof data.stdout !== "string" || typeof data.stderr !== "string" || typeof data.returnCode !== "number" || !Number.isInteger(data.returnCode))
        throw new Error("Invalid exec response");
      return { stdout: data.stdout, stderr: data.stderr, returnCode: data.returnCode, commandPreview };
    } catch (error) {
      if (error instanceof KubectlError) throw error;
      throw failure("POD_EXEC_OUTCOME_UNKNOWN", "Pod exec result unavailable. The command may have run.");
    }
  }

  async getPodLogs(
    target: { clusterId: string; namespace: string; name: string },
    options: { tail: number; container: string; previous: boolean; timestamps: boolean; prefix?: boolean; allContainers?: boolean },
    caller: AbortSignal,
  ): Promise<string> {
    const query = new URLSearchParams({
      namespace: target.namespace,
      name: target.name,
      tail: String(options.tail),
      container: options.container,
      previous: String(options.previous),
      timestamps: String(options.timestamps),
      prefix: String(!!options.prefix),
      allContainers: String(!!options.allContainers),
    });
    const full = options.tail === -1;
    const { response, signal } = await this.openClusterRequest(target.clusterId, "GetPodLogs", "/pod-logs-once", query, caller, full ? 62000 : 37000);
    return this.readText(response, signal, (full ? 32 : 8) * 1024 * 1024);
  }

  async deploymentLogTargets(target: { clusterId: string; namespace: string; name: string; uid?: string }, caller: AbortSignal) {
    const query = new URLSearchParams({ namespace: target.namespace, name: target.name });
    if (target.uid) query.set("uid", target.uid);
    const { response, signal } = await this.openClusterRequest(target.clusterId, "DeploymentLogTargets", "/deployment-log-targets", query, caller, 62000);
    return this.readItems(response, signal, 16 * 1024 * 1024);
  }

  async followPodLogs(
    target: { clusterId: string; pod: string; namespace: string; container: string; tail: number; previous: boolean; timestamps: boolean },
    caller: AbortSignal,
  ): Promise<IncomingMessage> {
    const query = new URLSearchParams({
      pod: target.pod,
      namespace: target.namespace,
      container: target.container,
      tail: String(target.tail),
      previous: String(target.previous),
      timestamps: String(target.timestamps),
    });
    const { response } = await this.openClusterRequest(target.clusterId, "FollowPodLogs", "/pod-logs", query, caller, 30_000);
    return response;
  }

  private async openClusterRequest(
    clusterId: string,
    capability: string,
    route: string,
    query: URLSearchParams,
    caller: AbortSignal | undefined,
    timeoutMs: number,
    expectedStatus: number | readonly number[] = 200,
    body?: string,
  ): Promise<{ response: IncomingMessage; signal: AbortSignal }> {
    const profile = this.clusters.get(clusterId);
    if (!profile) throw new Error("Cluster is disconnected");
    if (this.profileChanged(clusterId)) throw new RequestValidationError(409, "KUBECONFIG_CHANGED", "Kubeconfig changed. Disconnect and reconnect.");
    this.mutationScope.getStore()?.throwIfAborted();
    const lifetime = profile.signal;
    const { signal, dispose } = scopedSignal(lifetime, caller);
    try {
      signal.throwIfAborted();
      const generation = await waitFor(profile.registration ?? this.registerCluster(profile, lifetime), signal);
      query.set("generation", generation);
      const response = await this.open(capability, `${route}?${query}`, expectedStatus, signal, body, timeoutMs);
      if (response.closed) dispose();
      else response.once("close", dispose);
      return { response, signal };
    } catch (error) {
      dispose();
      throw error;
    }
  }

  private registerCluster(profile: ConnectedCluster, signal: AbortSignal): Promise<string> {
    const generation = randomUUID();
    const registration = this.open("RegisterCluster", "/clusters", 200, signal, JSON.stringify({ generation, revision: profile.revision, kubeconfig: profile.kubeconfigPath })).then(
      (lease) => {
        lease.once("close", clear);
        lease.on("error", clear);
        lease.resume();
        return generation;
      },
      (error) => {
        clear();
        throw error;
      },
    );
    function clear() {
      if (profile.registration === registration) profile.registration = undefined;
    }
    profile.registration = registration;
    return registration;
  }

  async status(): Promise<ClusterHelperStatus> {
    // A configured location alone does not mean the build contains a binary.
    const exists = this.running
      ? true
      : await stat(this.executable).then(
          (file) => file.isFile(),
          () => false,
        );
    if (this.shutdown.signal.aborted) return { state: "closing" };
    if (this.failed) return { state: "failed" };
    if (!this.running) return { state: exists ? "idle" : "unavailable" };
    const handshake = this.running.handshake;
    if (!handshake) return { state: "starting" };
    const { version, protocolVersion, capabilities } = handshake;
    return { state: "ready", version, protocolVersion, capabilities };
  }

  async health(caller?: AbortSignal): Promise<void> {
    const response = await this.open("Health", "/health", 204, this.requestSignal(caller));
    response.resume();
  }

  async *streamProbe(mode: StreamProbeMode, caller?: AbortSignal): AsyncGenerator<Buffer> {
    const signal = this.requestSignal(caller);
    const response = await this.open("StreamProbe", `/stream-probe?mode=${encodeURIComponent(mode)}`, 200, signal);
    try {
      for await (const chunk of response) {
        signal.throwIfAborted();
        yield chunk;
      }
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      if (!response.complete) response.destroy();
    }
  }

  private requestSignal(caller?: AbortSignal): AbortSignal {
    return caller ? AbortSignal.any([caller, this.shutdown.signal]) : this.shutdown.signal;
  }

  private async open(capability: string, path: string, expectedStatus: number | readonly number[], signal: AbortSignal, body?: string, timeoutMs = 3000): Promise<IncomingMessage> {
    signal.throwIfAborted();
    const running = this.running ?? this.start();
    const { port, capabilities } = await waitFor(running.ready, signal);
    signal.throwIfAborted();
    if (this.running !== running) throw new Error("Go helper stopped");
    if (!capabilities.includes(capability)) throw new Error(`Go helper does not support ${capability}`);

    return new Promise<IncomingMessage>((resolve, reject) => {
      const probe = request(
        {
          hostname: "127.0.0.1",
          port,
          path,
          method: body === undefined ? "GET" : "POST",
          agent: this.agent,
          signal,
          headers: { Authorization: `Bearer ${running.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        },
        (response) => {
          clearTimeout(timer);
          if (typeof expectedStatus === "number" ? response.statusCode === expectedStatus : expectedStatus.includes(response.statusCode ?? 0)) {
            resolve(response);
          } else {
            response.destroy();
            if (
              capability === "CanI" ||
              capability === "GetPodLogs" ||
              capability === "DeploymentLogTargets" ||
              capability === "ListNamespaces" ||
              capability === "DiscoverResources" ||
              capability === "ListObjects" ||
              capability === "PanelObjects" ||
              capability === "WatchObjects" ||
              capability === "ObjectDetails" ||
              capability === "ReadMetrics"
            ) {
              const status = response.statusCode;
              if (capability === "DeploymentLogTargets" && status === 409) {
                reject(new RequestValidationError(409, "UID_MISMATCH", "Deployment was replaced. Reopen it."));
                return;
              }
              if (capability === "DeploymentLogTargets" && status === 422) {
                reject(new RequestValidationError(400, "DEPLOYMENT_SELECTOR_MISSING", "Deployment selector is missing"));
                return;
              }
              if (capability === "GetPodLogs" && status === 413) {
                reject(new KubectlError(errorInfo("OUTPUT_TOO_LARGE", "Pod logs exceed the output limit")));
                return;
              }
              const info =
                status === 401
                  ? errorInfo("UNAUTHORIZED", "You must be logged in to the server")
                  : status === 403
                    ? errorInfo("FORBIDDEN", "Kubernetes API request forbidden")
                    : status === 408
                      ? errorInfo("TIMEOUT", "Kubernetes API request timed out")
                      : status === 404
                        ? errorInfo("NOT_FOUND", "Kubernetes resource not found")
                        : status === 413
                          ? errorInfo("OUTPUT_TOO_LARGE", "Kubernetes resource list exceeds its size limit")
                          : errorInfo("CLUSTER_UNAVAILABLE", "Unable to connect to the Kubernetes API");
              reject(new KubectlError(info));
              return;
            }
            if (capability === "FollowPodLogs" && response.statusCode === 401) {
              reject(new Error("Pod log access unauthorized"));
              return;
            }
            const message =
              capability === "FollowPodLogs" && response.statusCode === 403
                ? "Pod log access forbidden"
                : capability === "FollowPodLogs" && response.statusCode === 404
                  ? "Pod log target not found"
                  : `Go helper rejected ${capability}`;
            reject(new Error(message));
          }
        },
      );
      const timer = setTimeout(() => probe.destroy(new Error(`Go helper ${capability} timed out`)), timeoutMs);
      probe.once("close", () => clearTimeout(timer));
      probe.once("error", reject);
      probe.end(body);
    });
  }

  private start(): RunningHelper {
    const token = randomBytes(32).toString("hex");
    const child = this.launch(this.executable);
    child.stderr.resume();
    child.stdin.on("error", () => {}); // The child can exit before reading the startup token.
    const ready = readHandshake(child);
    const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
    const running: RunningHelper = { child, token, ready, exited };
    this.failed = false;
    this.running = running;
    void ready.then(
      (handshake) => {
        running.handshake = handshake;
      },
      () => {
        if (this.running === running) this.failed = true;
        child.kill();
      },
    );
    void exited.then(() => {
      if (this.running !== running) return;
      this.running = null;
      this.failed = !this.shutdown.signal.aborted;
    });
    child.stdin.write(`${running.token}\n`);
    return running;
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.shutdown.abort(new DOMException("Go helper is closing", "AbortError"));
    this.agent.destroy();
    this.closing = this.stop();
    return this.closing;
  }

  private async stop(): Promise<void> {
    const running = this.running;
    if (!running) return;
    running.child.stdin.end();

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        running.exited,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            running.child.kill("SIGKILL");
            timer = setTimeout(() => reject(new Error("Go helper did not exit")), 1000);
          }, 1500);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
