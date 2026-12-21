import { parseCpuMillicores, parseMemoryBytes } from "../quantity";
import { type JsonObject, meta, numberValue, record, records, type ResourceRow, text } from "./primitives";

function containerResource(container: JsonObject, section: "requests" | "limits", resource: "cpu" | "memory"): number | null {
  const resources = record(container.resources);
  const values = record(resources[section]);
  return resource === "cpu" ? parseCpuMillicores(values.cpu) : parseMemoryBytes(values.memory);
}

function effectivePodResource(spec: JsonObject, section: "requests" | "limits", resource: "cpu" | "memory"): number | null {
  const containers = records(spec.containers);
  const overhead = resource === "cpu" ? parseCpuMillicores(record(spec.overhead).cpu) : parseMemoryBytes(record(spec.overhead).memory);
  const podValue = containerResource(spec, section, resource);
  if (podValue !== null) return podValue + (overhead ?? 0);
  const regularValues = containers.map((container) => containerResource(container, section, resource));
  if (section === "limits" && regularValues.some((value) => value === null)) return null;
  const regularTotal = regularValues.reduce<number>((total, value) => total + (value ?? 0), 0);
  // The scheduler's formula: a native sidecar (an init container with
  // restartPolicy Always) keeps running beside everything started after it,
  // so it adds to every later init step and to the regular containers, while
  // ordinary init containers run one at a time and count only at their peak.
  let sidecars = 0;
  let initMaximum = 0;
  for (const container of records(spec.initContainers)) {
    const value = containerResource(container, section, resource);
    if (text(container.restartPolicy) === "Always") {
      if (section === "limits" && value === null) return null;
      sidecars += value ?? 0;
      initMaximum = Math.max(initMaximum, sidecars);
    } else {
      initMaximum = Math.max(initMaximum, (value ?? 0) + sidecars);
    }
  }
  return Math.max(regularTotal + sidecars, initMaximum) + (overhead ?? 0);
}

function formatContainerPorts(containers: JsonObject[]): string {
  const ports: string[] = [];

  for (const container of containers) {
    for (const port of records(container.ports)) {
      const containerPort = port.containerPort;
      if (containerPort === undefined || containerPort === null || containerPort === "") {
        continue;
      }

      const protocol = text(port.protocol, "TCP");
      const name = text(port.name);
      const label = `${String(containerPort)}/${protocol}`;
      ports.push(name ? `${label} (${name})` : label);
    }
  }

  return ports.join(", ");
}

export interface RestartDiagnostic {
  container: string;
  restartCount: number;
  ready: boolean;
  currentState: string;
  currentReason: string;
  currentMessage: string;
  lastReason: string;
  lastExitCode: unknown;
  lastSignal: unknown;
  lastStartedAt: string;
  lastFinishedAt: string;
  lastMessage: string;
}

export function podRestartDiagnostics(containerStatuses: JsonObject[]): RestartDiagnostic[] {
  const diagnostics: RestartDiagnostic[] = [];

  for (const container of containerStatuses) {
    const restartCount = Math.trunc(numberValue(container.restartCount));
    const state = record(container.state);
    const waiting = record(state.waiting);
    const running = record(state.running);
    const terminated = record(state.terminated);
    const lastState = record(container.lastState);
    const lastTerminated = record(lastState.terminated);

    let currentState = "";
    if (Object.keys(waiting).length > 0) currentState = "waiting";
    else if (Object.keys(terminated).length > 0) currentState = "terminated";
    else if (Object.keys(running).length > 0) currentState = "running";

    if (restartCount === 0 && Object.keys(lastTerminated).length === 0 && Object.keys(waiting).length === 0 && Object.keys(terminated).length === 0) {
      continue;
    }

    diagnostics.push({
      container: text(container.name),
      restartCount,
      ready: container.ready === true,
      currentState,
      currentReason: text(waiting.reason) || text(terminated.reason),
      currentMessage: text(waiting.message) || text(terminated.message),
      lastReason: text(lastTerminated.reason),
      lastExitCode: lastTerminated.exitCode ?? "",
      lastSignal: lastTerminated.signal ?? "",
      lastStartedAt: text(lastTerminated.startedAt),
      lastFinishedAt: text(lastTerminated.finishedAt),
      lastMessage: text(lastTerminated.message),
    });
  }

  return diagnostics;
}

function containerStateSummary(containerName: string, status: JsonObject | undefined): JsonObject {
  const state = record(status?.state);
  const waiting = record(state.waiting);
  const running = record(state.running);
  const terminated = record(state.terminated);
  const ready = status?.ready === true;

  let currentState = "unknown";
  if (Object.keys(waiting).length > 0) currentState = "waiting";
  else if (Object.keys(terminated).length > 0) currentState = "terminated";
  else if (Object.keys(running).length > 0) currentState = ready ? "ready" : "running";
  else if (ready) currentState = "ready";

  return {
    name: containerName,
    ready,
    state: currentState,
    reason: text(waiting.reason) || text(terminated.reason),
    message: text(waiting.message) || text(terminated.message),
    restartCount: Math.trunc(numberValue(status?.restartCount)),
  };
}

// An init container that ran to exit 0 is done, not a problem: it says nothing
// about the pod any more.
function initContainerCompleted(status: JsonObject | undefined): boolean {
  const terminated = record(record(status?.state).terminated);
  return Object.keys(terminated).length > 0 && numberValue(terminated.exitCode) === 0;
}

// Init containers run before the others, one at a time; while one of them
// fails, the pod's own containers only wait (PodInitializing) and have no logs
// to show. They are listed apart from the regular containers - the Ready count
// and the terminal are about those - but the drawer reads their logs and the
// row says when one of them is what holds the pod back.
function initContainerStates(spec: JsonObject, statuses: JsonObject[]): JsonObject[] {
  const statusByName = new Map(statuses.map((container) => [text(container.name), container]));
  return records(spec.initContainers).flatMap((container) => {
    const name = text(container.name);
    if (!name) return [];
    const status = statusByName.get(name);
    const summary = containerStateSummary(name, status);
    summary.init = true;
    summary.completed = initContainerCompleted(status);
    // A native sidecar (restartPolicy: Always) keeps running beside the pod's
    // containers; it never completes, and is not the step the pod waits on.
    if (text(container.restartPolicy) === "Always") summary.sidecar = true;
    const image = text(container.image);
    if (image) summary.image = image;
    return [summary];
  });
}

function firstRestartDiagnosticValue(diagnostics: RestartDiagnostic[], key: keyof RestartDiagnostic): unknown {
  for (const diagnostic of diagnostics) {
    const value = diagnostic[key];
    if (diagnostic.restartCount > 0 && value !== undefined && value !== null && value !== "") {
      return value;
    }
  }

  for (const diagnostic of diagnostics) {
    const value = diagnostic[key];
    if (value !== undefined && value !== null && value !== "") {
      return value;
    }
  }

  return "";
}

export function podSummary(item: JsonObject): ResourceRow {
  const status = record(item.status);
  const spec = record(item.spec);
  const containerStatuses = records(status.containerStatuses);
  const initStatuses = records(status.initContainerStatuses);
  // Init containers come first, as they run first: while one of them fails it
  // is the cause, and the regular containers' PodInitializing only the effect.
  const activeInitStatuses = initStatuses.filter((container) => !initContainerCompleted(container));
  const specContainers = records(spec.containers);
  const containerStatusByName = new Map(containerStatuses.map((container) => [text(container.name), container]));
  const restarts = [...initStatuses, ...containerStatuses].reduce((total, container) => total + Math.trunc(numberValue(container.restartCount)), 0);
  const restartDiagnostics = podRestartDiagnostics([...activeInitStatuses, ...containerStatuses]);
  const ready = containerStatuses.filter((container) => container.ready === true).length;
  const desiredContainers = Math.max(containerStatuses.length, specContainers.length);

  const containerStates: JsonObject[] = [];
  const seenContainers = new Set<string>();
  for (const container of specContainers) {
    const name = text(container.name);
    if (!name) continue;
    seenContainers.add(name);
    containerStates.push(containerStateSummary(name, containerStatusByName.get(name)));
    const image = text(container.image);
    if (image) containerStates[containerStates.length - 1].image = image;
  }
  for (const container of containerStatuses) {
    const name = text(container.name);
    if (!name || seenContainers.has(name)) continue;
    containerStates.push(containerStateSummary(name, container));
  }

  const containerProblems: Array<{ summary: string; oomDetails: string }> = [];
  const oomKills: string[] = [];
  for (const container of [...activeInitStatuses, ...containerStatuses]) {
    const state = record(container.state);
    const waiting = record(state.waiting);
    const terminated = record(state.terminated);
    const reason = text(waiting.reason) || text(terminated.reason);
    const message = text(waiting.message) || text(terminated.message);
    const name = text(container.name);
    const currentlyTerminated = Object.keys(terminated).length > 0;
    const lastTermination = currentlyTerminated ? terminated : record(record(container.lastState).terminated);
    let oomDetails = "";
    if (lastTermination.reason === "OOMKilled") {
      const exitCode = lastTermination.exitCode;
      const exit = typeof exitCode === "number" ? ` · exit ${exitCode}` : "";
      const details = `${name}: ${currentlyTerminated ? "" : "last termination "}OOMKilled${exit}`;
      oomKills.push(details);
      if (currentlyTerminated || waiting.reason === "CrashLoopBackOff") {
        const context = currentlyTerminated ? message : `${reason} ${message}`.trim();
        oomDetails = context ? `${details} · ${context}` : details;
      }
    }
    if (reason || message) {
      containerProblems.push({ summary: `${name}: ${reason} ${message}`.trim(), oomDetails });
    }
  }
  const oomKillProblemDetails = containerProblems.some((problem) => problem.oomDetails) ? containerProblems.map((problem) => problem.oomDetails || problem.summary).join("; ") : "";

  const conditionSummary: string[] = [];
  for (const condition of records(status.conditions)) {
    if (condition.status !== "True") {
      conditionSummary.push(`${text(condition.type)}=${text(condition.status)} ${text(condition.reason)} ${text(condition.message)}`.trim());
    }
  }

  const base = meta(item);
  const deleting = Boolean(base.deletionTimestamp);
  const podCpuRequestValue = effectivePodResource(spec, "requests", "cpu");
  const podCpuLimitValue = effectivePodResource(spec, "limits", "cpu");
  const podMemoryRequestValue = effectivePodResource(spec, "requests", "memory");
  const podMemoryLimitValue = effectivePodResource(spec, "limits", "memory");
  return {
    ...base,
    phase: deleting ? "Terminating" : text(status.phase),
    status: deleting ? "Terminating" : text(status.phase),
    podReady: records(status.conditions).some((condition) => condition.type === "Ready" && condition.status === "True"),
    ready: `${ready}/${desiredContainers}`,
    restarts,
    node: text(spec.nodeName),
    nodeIp: text(status.hostIP),
    serviceAccountName: text(spec.serviceAccountName, "default"),
    podIp: text(status.podIP),
    reason: text(status.reason),
    statusMessage: text(status.message),
    containerProblems: containerProblems.map((problem) => problem.summary).join("; "),
    ...(oomKills.length ? { oomKillDetails: oomKills.join("; ") } : {}),
    ...(oomKillProblemDetails ? { oomKillProblemDetails } : {}),
    conditions: conditionSummary.join("; "),
    containers: specContainers.map((container) => text(container.name)).filter(Boolean),
    containerStates,
    initContainers: records(spec.initContainers)
      .map((container) => text(container.name))
      .filter(Boolean),
    initContainerStates: initContainerStates(spec, initStatuses),
    restartDiagnostics,
    lastRestartReason: firstRestartDiagnosticValue(restartDiagnostics, "lastReason"),
    lastRestartExitCode: firstRestartDiagnosticValue(restartDiagnostics, "lastExitCode"),
    lastRestartFinishedAt: firstRestartDiagnosticValue(restartDiagnostics, "lastFinishedAt"),
    ports: formatContainerPorts(specContainers),
    cpuUsage: "",
    memoryUsage: "",
    podCpuRequestValue,
    podCpuLimitValue,
    podMemoryRequestValue,
    podMemoryLimitValue,
  };
}
