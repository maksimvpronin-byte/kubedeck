import type { IncomingMessage, ServerResponse } from "node:http";
import { deleteArgs } from "../../../shared/resourceDelete";
import type { AuditStore } from "../audit/auditStore";
import { type ConfigStore } from "../config/configStore";
import { readJsonBody } from "../http";
import { clusterCommand } from "../kubectl/clusterCommand";
import { KubectlError } from "../kubectl/errors";
import type { KubectlRunner } from "../kubectl/runner";
import { requestAbortSignal } from "../requestCancellation";
import { confirmationString, decodePathPart, isRecord, RequestValidationError, validateIdentifier } from "../validation";
import { confirmedUid, guardedDelete } from "./guardedDelete";
import { guardedDrain, preflightDrain } from "./guardedDrain";
import { RouteInfoError, writeRouteError } from "./routeErrors";

const ACTION_REQUEST_MAX_BYTES = 64 * 1024;
const ACTION_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const AUTH_MAX_OUTPUT_BYTES = 1024 * 1024;
const ACTION_TIMEOUT_SECONDS = 45;
const DRAIN_TIMEOUT_SECONDS = 330;
const AUTH_TIMEOUT_SECONDS = 15;

export type ResourceAction = "delete" | "restart" | "redeploy" | "scale" | "cordon" | "uncordon" | "drain" | "trigger" | "label";

const RESOURCE_ACTIONS = ["delete", "restart", "redeploy", "scale", "cordon", "uncordon", "drain", "trigger", "label"];

// A Job created by hand needs a name of its own, and Kubernetes will only take a
// DNS-1123 label for it. The name arrives from the caller rather than being
// invented here, so the command the confirmation showed is the command that runs.
const JOB_NAME_PATTERN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const MAX_JOB_NAME_LENGTH = 63;

// A label key is an optional DNS-subdomain prefix and a name; a value is empty
// or a name. Both reach kubectl as one argument each, and neither pattern can
// begin with "-", so nothing the caller sends is read as a flag.
const LABEL_PREFIX_PATTERN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;
const LABEL_NAME_PATTERN = /^[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?$/;
const MAX_LABEL_PREFIX_LENGTH = 253;
const MAX_LABEL_NAME_LENGTH = 63;
const MAX_LABEL_CHANGES = 100;

// Labels kubelet writes from the machine itself and restores at every
// registration. The renderer does not offer them, and they are refused here
// too, so a hand-made request cannot change them either.
const PROTECTED_NODE_LABELS = new Set([
  "kubernetes.io/hostname",
  "kubernetes.io/os",
  "kubernetes.io/arch",
  "beta.kubernetes.io/os",
  "beta.kubernetes.io/arch",
  "beta.kubernetes.io/instance-type",
  "node.kubernetes.io/instance-type",
]);

export interface NodeLabelChanges {
  expected?: Record<string, string | null>;
  set: Record<string, string>;
  remove: string[];
}

interface OperationConfirmation {
  generation?: number;
  uid?: unknown;
  clusterId?: unknown;
  action?: unknown;
  typedName?: unknown;
  namespace?: unknown;
  resource?: unknown;
  name?: unknown;
}

interface ResourceActionRequestPayload {
  action: ResourceAction;
  replicas?: number;
  jobName?: string;
  labels?: NodeLabelChanges;
  confirmation?: OperationConfirmation;
}

export interface ResourceActionRouteTarget {
  drainPods?: ReadonlySet<string>;
  generation?: number;
  uid?: string;
  clusterId: string;
  resource: string;
  namespace: string;
  name: string;
}

export interface AuthorizationCheck {
  verb: string;
  resource: string;
  namespace: string;
  allNamespaces?: boolean;
}

export interface ResourceActionPlan {
  action: ResourceAction;
  args: string[];
  namespace: string;
  replicas?: number;
  jobName?: string;
  labels?: NodeLabelChanges;
  authorizationChecks: AuthorizationCheck[];
  timeoutSeconds: number;
  maxOutputBytes: number;
}

type CacheInvalidator = (clusterId: string) => Promise<void>;

export { deleteArgs };

// CLI equivalent for the action plan. Writes use a versioned patch per node.
export function labelArgs(names: string[], changes: NodeLabelChanges): string[] {
  const setArgs = Object.entries(changes.set).map(([key, value]) => `${key}=${value}`);
  // --overwrite only when a value is set: it is what lets a label the node
  // already has take the new value, and a removal does not need it.
  return ["label", "nodes", ...names, ...setArgs, ...changes.remove.map((key) => `${key}-`), ...(setArgs.length ? ["--overwrite"] : [])];
}

function actionExtra(plan: ResourceActionPlan): { extra?: Record<string, unknown> } {
  if (plan.action === "scale") return { extra: { replicas: plan.replicas } };
  if (plan.action === "trigger") return { extra: { jobName: plan.jobName } };
  if (plan.action === "label") return { extra: { labels: plan.labels } };
  return {};
}

// A Kubernetes name or namespace begins with a letter or digit. One that
// begins with "-" would reach kubectl as a flag - `--all` among them - so it is
// refused before it becomes an argument.
export function objectIdentifier(value: string, field: string): string {
  const text = validateIdentifier(value, field);
  if (text.startsWith("-")) {
    throw new RequestValidationError(400, "INVALID_IDENTIFIER", `${field} must not begin with "-"`);
  }
  return text;
}

export function matchResourceActionRoute(method: string | undefined, pathname: string): ResourceActionRouteTarget | null {
  if (method !== "POST") return null;

  const match = pathname.match(/^\/clusters\/([^/]+)\/resources\/([^/]+)\/([^/]+)\/([^/]+)\/action$/);
  if (!match) return null;

  const namespaceValue = decodePathPart(match[3], "namespace");

  return {
    clusterId: validateIdentifier(decodePathPart(match[1], "cluster_id"), "cluster_id", 128),
    resource: validateIdentifier(decodePathPart(match[2], "resource"), "resource", 128).toLowerCase(),
    namespace: namespaceValue === "_cluster" ? "_cluster" : objectIdentifier(namespaceValue, "namespace"),
    name: objectIdentifier(decodePathPart(match[4], "name"), "name"),
  };
}

function normalizeAction(value: unknown): ResourceAction {
  if (typeof value !== "string" || !value.trim()) {
    throw new RequestValidationError(422, "INVALID_REQUEST", "action must be a non-empty string");
  }

  const action = value.trim().toLowerCase();
  if (!RESOURCE_ACTIONS.includes(action)) {
    throw new RequestValidationError(400, "UNSUPPORTED_ACTION", `Unsupported action: ${value}`);
  }

  return action as ResourceAction;
}

function normalizeJobName(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new RequestValidationError(400, "INVALID_JOB_NAME", "jobName must be a non-empty string");
  }
  const name = value.trim();
  if (name.length > MAX_JOB_NAME_LENGTH || !JOB_NAME_PATTERN.test(name)) {
    throw new RequestValidationError(400, "INVALID_JOB_NAME", `jobName must be a DNS-1123 label of at most ${MAX_JOB_NAME_LENGTH} characters`);
  }
  return name;
}

function normalizeReplicas(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 2147483647) {
    throw new RequestValidationError(400, "INVALID_REPLICAS", "replicas must be a non-negative integer");
  }
  return value;
}

function labelKey(value: unknown): string {
  const key = typeof value === "string" ? value : "";
  const parts = key.split("/");
  const [prefix, name] = parts.length === 2 ? parts : [null, parts[0]];
  const valid =
    parts.length <= 2 && (prefix === null || (prefix.length <= MAX_LABEL_PREFIX_LENGTH && LABEL_PREFIX_PATTERN.test(prefix))) && name.length <= MAX_LABEL_NAME_LENGTH && LABEL_NAME_PATTERN.test(name);
  if (!valid) {
    throw new RequestValidationError(400, "INVALID_LABEL_KEY", `Invalid label key: ${key.slice(0, 80)}`);
  }
  if (PROTECTED_NODE_LABELS.has(key)) {
    throw new RequestValidationError(400, "PROTECTED_LABEL", `${key} is set by kubelet and cannot be changed`);
  }
  return key;
}

function labelValue(key: string, value: unknown): string {
  if (typeof value !== "string" || (value !== "" && (value.length > MAX_LABEL_NAME_LENGTH || !LABEL_NAME_PATTERN.test(value)))) {
    throw new RequestValidationError(400, "INVALID_LABEL_VALUE", `Invalid value for label ${key}`);
  }
  return value;
}

export function normalizeNodeLabelChanges(value: unknown): NodeLabelChanges {
  if (!isRecord(value)) {
    throw new RequestValidationError(400, "INVALID_LABELS", "labels must be an object with set and remove");
  }
  const setValue = value.set ?? {};
  const removeValue = value.remove ?? [];
  if (!isRecord(setValue) || !Array.isArray(removeValue)) {
    throw new RequestValidationError(400, "INVALID_LABELS", "labels.set must be an object and labels.remove an array");
  }
  const set: Record<string, string> = {};
  for (const [key, entry] of Object.entries(setValue)) set[labelKey(key)] = labelValue(key, entry);
  const remove = [...new Set(removeValue.map(labelKey))];
  if (remove.some((key) => key in set)) {
    throw new RequestValidationError(400, "INVALID_LABELS", "A label cannot be set and removed at once");
  }
  const count = Object.keys(set).length + remove.length;
  if (count === 0) {
    throw new RequestValidationError(400, "INVALID_LABELS", "No label changes were requested");
  }
  if (count > MAX_LABEL_CHANGES) {
    throw new RequestValidationError(400, "INVALID_LABELS", `At most ${MAX_LABEL_CHANGES} label changes per request`);
  }
  if (value.expected !== undefined) {
    const before = value.expected;
    if (!isRecord(before)) throw new RequestValidationError(400, "INVALID_LABELS", "Missing original label values");
    const expected = Object.fromEntries([...Object.keys(set), ...remove].map((key) => [key, before[key] === null ? null : labelValue(key, before[key])]));
    return { set, remove, expected };
  }
  return { set, remove };
}

async function readActionPayload(request: IncomingMessage): Promise<ResourceActionRequestPayload> {
  const body = await readJsonBody(request, ACTION_REQUEST_MAX_BYTES);
  if (!isRecord(body)) {
    throw new RequestValidationError(422, "INVALID_REQUEST", "Request body must be an object");
  }

  return {
    action: normalizeAction(body.action),
    ...(body.replicas !== undefined ? { replicas: normalizeReplicas(body.replicas) } : {}),
    ...(body.jobName !== undefined ? { jobName: normalizeJobName(body.jobName) } : {}),
    ...(body.labels !== undefined ? { labels: normalizeNodeLabelChanges(body.labels) } : {}),
    ...(isRecord(body.confirmation) ? { confirmation: body.confirmation as OperationConfirmation } : {}),
  };
}

function unsupported(action: ResourceAction, resource: string): never {
  throw new RequestValidationError(400, "UNSUPPORTED_ACTION", `${action} is not supported for ${resource}`);
}

export function buildResourceActionPlan(target: ResourceActionRouteTarget, action: ResourceAction, replicas?: number, jobName?: string, labels?: NodeLabelChanges): ResourceActionPlan {
  const resource = target.resource;
  const namespaced = target.namespace !== "_cluster";
  const namespaceArgs = namespaced ? ["-n", target.namespace] : [];

  if (action === "delete") {
    return {
      action,
      args: deleteArgs(resource, [target.name], target.namespace),
      namespace: target.namespace,
      authorizationChecks: [
        {
          verb: "delete",
          resource,
          namespace: target.namespace,
        },
      ],
      timeoutSeconds: ACTION_TIMEOUT_SECONDS,
      maxOutputBytes: ACTION_MAX_OUTPUT_BYTES,
    };
  }

  if (action === "restart" || action === "redeploy") {
    if (["pod", "pods"].includes(resource)) {
      return {
        action,
        args: ["delete", "pod", target.name, "--wait=false", ...namespaceArgs],
        namespace: target.namespace,
        authorizationChecks: [
          {
            verb: "delete",
            resource,
            namespace: target.namespace,
          },
        ],
        timeoutSeconds: ACTION_TIMEOUT_SECONDS,
        maxOutputBytes: ACTION_MAX_OUTPUT_BYTES,
      };
    }

    if (["deployment", "deployments", "statefulset", "statefulsets", "daemonset", "daemonsets"].includes(resource)) {
      return {
        action,
        args: ["rollout", "restart", `${resource}/${target.name}`, ...namespaceArgs],
        namespace: target.namespace,
        authorizationChecks: [
          {
            verb: "patch",
            resource,
            namespace: target.namespace,
          },
        ],
        timeoutSeconds: ACTION_TIMEOUT_SECONDS,
        maxOutputBytes: ACTION_MAX_OUTPUT_BYTES,
      };
    }

    return unsupported(action, resource);
  }

  if (action === "scale") {
    if (replicas === undefined || !Number.isInteger(replicas) || replicas < 0 || replicas > 2147483647) {
      throw new RequestValidationError(400, "INVALID_REPLICAS", "replicas must be a non-negative integer");
    }

    if (!["deployment", "deployments", "statefulset", "statefulsets", "replicaset", "replicasets"].includes(resource)) {
      return unsupported(action, resource);
    }

    return {
      action,
      args: ["scale", `${resource}/${target.name}`, `--replicas=${replicas}`, ...namespaceArgs],
      namespace: target.namespace,
      replicas,
      authorizationChecks: [
        {
          verb: "update",
          resource: `${resource}/scale`,
          namespace: target.namespace,
        },
      ],
      timeoutSeconds: ACTION_TIMEOUT_SECONDS,
      maxOutputBytes: ACTION_MAX_OUTPUT_BYTES,
    };
  }

  if (action === "trigger") {
    if (!["cronjob", "cronjobs"].includes(resource)) {
      return unsupported(action, resource);
    }
    if (!namespaced) {
      throw new RequestValidationError(400, "INVALID_NAMESPACE", "trigger requires a namespaced CronJob");
    }

    // What kubectl does for `create job --from=cronjob/x`: it copies the job
    // template out of the CronJob and creates one Job from it. The schedule is
    // untouched, and the CronJob keeps running as it did.
    const name = normalizeJobName(jobName);
    return {
      action,
      args: ["create", "job", name, `--from=cronjob/${target.name}`, ...namespaceArgs],
      namespace: target.namespace,
      jobName: name,
      authorizationChecks: [
        {
          verb: "create",
          resource: "jobs",
          namespace: target.namespace,
        },
      ],
      timeoutSeconds: ACTION_TIMEOUT_SECONDS,
      maxOutputBytes: ACTION_MAX_OUTPUT_BYTES,
    };
  }

  if (!["node", "nodes"].includes(resource)) {
    return unsupported(action, resource);
  }

  if (action === "label") {
    const changes = normalizeNodeLabelChanges(labels);
    return {
      action,
      args: labelArgs([target.name], changes),
      namespace: "_cluster",
      labels: changes,
      authorizationChecks: [{ verb: "patch", resource: "nodes", namespace: "_cluster" }],
      timeoutSeconds: ACTION_TIMEOUT_SECONDS,
      maxOutputBytes: ACTION_MAX_OUTPUT_BYTES,
    };
  }

  if (action === "drain") {
    return {
      action,
      args: ["drain", target.name, "--ignore-daemonsets", "--delete-emptydir-data", "--timeout=300s"],
      namespace: "_cluster",
      authorizationChecks: [
        { verb: "patch", resource: "nodes", namespace: "_cluster" },
        {
          verb: "create",
          resource: "pods/eviction",
          namespace: "_cluster",
          allNamespaces: true,
        },
      ],
      timeoutSeconds: DRAIN_TIMEOUT_SECONDS,
      maxOutputBytes: ACTION_MAX_OUTPUT_BYTES,
    };
  }

  return {
    action,
    args: [action, target.name],
    namespace: "_cluster",
    authorizationChecks: [
      {
        verb: "patch",
        resource: "nodes",
        namespace: "_cluster",
      },
    ],
    timeoutSeconds: ACTION_TIMEOUT_SECONDS,
    maxOutputBytes: ACTION_MAX_OUTPUT_BYTES,
  };
}

export function requireResourceActionConfirmation(confirmation: OperationConfirmation | undefined, target: ResourceActionRouteTarget, plan: ResourceActionPlan): void {
  if (!confirmation || !isRecord(confirmation)) {
    throw new RequestValidationError(400, "CONFIRMATION_REQUIRED", "Confirmation is required for resource action");
  }

  const checks: Array<[unknown, string, string, string]> = [
    [confirmation.clusterId, target.clusterId, "CONFIRMATION_CLUSTER_MISMATCH", "cluster"],
    [confirmation.action, plan.action, "CONFIRMATION_ACTION_MISMATCH", "action"],
    [confirmation.resource, target.resource, "CONFIRMATION_RESOURCE_MISMATCH", "resource"],
    [confirmation.namespace, plan.namespace, "CONFIRMATION_NAMESPACE_MISMATCH", "namespace"],
    [confirmation.name, target.name, "CONFIRMATION_NAME_MISMATCH", "name"],
  ];

  for (const [actual, expected, code, field] of checks) {
    if (confirmationString(actual) !== expected) {
      throw new RequestValidationError(400, code, `Confirmation ${field} does not match request`);
    }
  }

  confirmedUid(confirmation.uid);
  if (["restart", "redeploy", "scale", "trigger"].includes(plan.action)) {
    if (confirmationString(confirmation.typedName) !== target.name) {
      throw new RequestValidationError(400, "CONFIRMATION_TYPED_NAME_MISMATCH", "Typed confirmation value is invalid");
    }
  }
}

// Keep the checked identity on the write itself. A successful read alone
// does not exclude a same-name replacement before kubectl sends the change.
export async function runConfirmedAction(store: ConfigStore, runner: KubectlRunner, target: ResourceActionRouteTarget, plan: ResourceActionPlan, signal?: AbortSignal) {
  const uid = confirmedUid(target.uid);
  const { clusterId, resource, name } = target;
  const cmd = (args: string[]) => clusterCommand(store, clusterId, args, args[0] === "get" ? ACTION_TIMEOUT_SECONDS : plan.timeoutSeconds, plan.maxOutputBytes);
  const action = plan.action;
  if (plan.args[0] === "delete") return guardedDelete(store, runner, target, uid, plan.args.includes("--force"), signal);
  const ns = plan.namespace === "_cluster" ? [] : ["-n", plan.namespace];
  if (runner.helper && cmd(plan.args).directApi && (action === "cordon" || action === "uncordon")) return runner.helper.setNodeScheduling(clusterId, name, action, uid, signal);
  const mismatch = () => new KubectlError({ code: "CONFLICT", message: "Resource identity changed. Reload before retrying.", rawStderr: "", commandPreview: "" });
  if (action === "trigger") {
    // Freeze the confirmed CronJob template instead of asking kubectl to
    // resolve its name again when creating the Job.
    const { stdout } = await runner.run(cmd(["get", resource, name, ...ns, "-o", "json"]), signal);
    const cron = JSON.parse(stdout);
    if (target.generation !== undefined && cron.metadata?.generation !== target.generation) throw mismatch();
    const template = cron.spec?.jobTemplate;
    if (cron.metadata?.uid !== uid || cron.metadata.name !== name || cron.metadata.namespace !== plan.namespace || !template?.spec) throw mismatch();
    const create = cmd(["create", "-f", "-"]);
    create.stdinText = JSON.stringify({
      apiVersion: "batch/v1",
      kind: "Job",
      metadata: {
        name: plan.jobName,
        namespace: plan.namespace,
        labels: template.metadata?.labels,
        annotations: { ...template.metadata?.annotations, "cronjob.kubernetes.io/instantiate": "manual" },
        ownerReferences: [{ apiVersion: cron.apiVersion, kind: "CronJob", name, uid, controller: true }],
      },
      spec: template.spec,
    });
    signal?.throwIfAborted();
    return runner.run(create);
  }
  const fields = "jsonpath={.metadata.uid}|{.metadata.resourceVersion}|{.spec.paused}" + (target.generation !== undefined ? "|{.metadata.generation}" : "");
  const expected = plan.labels?.expected;
  const { stdout } = await runner.run(cmd(["get", resource, name, ...ns, "-o", expected ? "json" : fields]), signal);
  const node = expected ? JSON.parse(stdout).metadata : undefined;
  if (expected && Object.entries(expected).some(([key, value]) => (node?.labels?.[key] ?? null) !== value)) {
    throw new KubectlError({ code: "CONFLICT", message: "Node labels changed. Review the changes again.", rawStderr: "", commandPreview: "" });
  }
  const [actual, resourceVersion, paused, generation] = expected ? [node?.uid, node?.resourceVersion] : stdout.trim().split("|");
  if (target.generation !== undefined && generation !== String(target.generation)) throw mismatch();
  if (actual !== uid || !resourceVersion) throw mismatch();
  signal?.throwIfAborted();
  if (action === "scale") return runner.run(cmd([...plan.args, "--resource-version=" + resourceVersion]));
  if (action === "drain") return guardedDrain(store, runner, target, signal);
  const metadata = { uid, resourceVersion };
  let patch;
  if (plan.labels) {
    patch = { metadata: { ...metadata, labels: { ...plan.labels.set, ...Object.fromEntries(plan.labels.remove.map((key) => [key, null])) } } };
  } else if (action === "cordon" || action === "uncordon") {
    patch = { metadata, spec: { unschedulable: action === "cordon" } };
  } else {
    if (paused === "true") throw new KubectlError({ code: "CONFLICT", message: "Resume the paused deployment before restarting.", rawStderr: "", commandPreview: "" });
    patch = { metadata, spec: { template: { metadata: { annotations: { "kubectl.kubernetes.io/restartedAt": new Date().toISOString() } } } } };
  }
  return runner.run(cmd(["patch", resource, name, "--type=merge", "-p", JSON.stringify(patch), ...ns]));
}

export async function verifyAuthorization(configStore: ConfigStore, runner: KubectlRunner, clusterId: string, check: AuthorizationCheck): Promise<void> {
  // kubectl reads "deployments/scale" as TYPE/NAME - a Deployment called
  // "scale" - so a subresource is named with --subresource instead.
  const [resource, subresource] = check.resource.split("/", 2);
  const args = ["auth", "can-i", check.verb, resource];
  if (subresource) args.push(`--subresource=${subresource}`);
  if (check.allNamespaces) {
    args.push("--all-namespaces");
  } else if (check.namespace !== "_cluster") {
    args.push("-n", check.namespace);
  }

  const command = clusterCommand(configStore, clusterId, args, AUTH_TIMEOUT_SECONDS, AUTH_MAX_OUTPUT_BYTES);
  const result = runner.helper
    ? await runner.helper.canI(clusterId, { verb: check.verb, resource, subresource, namespace: check.allNamespaces || check.namespace === "_cluster" ? "" : check.namespace })
    : await runner.run(command);
  const output = result.stdout.trim().toLowerCase();

  if (!new Set(["yes", "y"]).has(output)) {
    throw new RouteInfoError(403, {
      code: "KUBECTL_AUTH_DENIED",
      message: `kubectl auth can-i ${check.verb} ${check.resource} returned ${output || "no"}`,
      rawStderr: "",
      commandPreview: result.commandPreview,
    });
  }
}

export function appendActionAudit(
  auditStore: AuditStore,
  target: ResourceActionRouteTarget,
  plan: ResourceActionPlan,
  outcome: { status: "success" | "failed" | "unknown"; commandPreview: string; message?: string },
): void {
  auditStore.append({
    action: `resource.${plan.action}`,
    status: outcome.status,
    clusterId: target.clusterId,
    namespace: plan.namespace,
    resource: target.resource,
    name: target.name,
    commandPreview: outcome.commandPreview,
    ...(outcome.message !== undefined ? { message: outcome.message } : {}),
    ...actionExtra(plan),
  });
}

function writePlainText(response: ServerResponse, body: string): void {
  response.statusCode = 200;
  response.setHeader("Content-Type", "text/plain; charset=utf-8");
  response.setHeader("Content-Length", Buffer.byteLength(body));
  response.end(body);
}

async function executeResourceAction(
  request: IncomingMessage,
  response: ServerResponse,
  target: ResourceActionRouteTarget,
  configStore: ConfigStore,
  auditStore: AuditStore,
  runner: KubectlRunner,
  log: (message: string) => void,
  invalidateResourceCache: CacheInvalidator,
): Promise<void> {
  const signal = requestAbortSignal(request, response);
  const payload = await readActionPayload(request);
  const plan = buildResourceActionPlan(target, payload.action, payload.replicas, payload.jobName, payload.labels);
  requireResourceActionConfirmation(payload.confirmation, target, plan);

  for (const check of plan.authorizationChecks) {
    await verifyAuthorization(configStore, runner, target.clusterId, check);
  }

  try {
    const confirmed = { ...target, uid: confirmedUid(payload.confirmation?.uid), generation: payload.confirmation?.generation };
    if (plan.action === "drain") {
      await preflightDrain(configStore, runner, confirmed, signal);
      await runConfirmedAction(configStore, runner, confirmed, buildResourceActionPlan(confirmed, "cordon"), signal);
    }
    const result = await runConfirmedAction(configStore, runner, confirmed, plan, signal);
    appendActionAudit(auditStore, target, plan, { status: "success", commandPreview: result.commandPreview });

    try {
      await invalidateResourceCache(target.clusterId);
    } catch (error) {
      log(`gateway resource action cache invalidation failed cluster=${target.clusterId}: ${String(error)}`);
    }

    writePlainText(response, result.stdout);
  } catch (error) {
    if (plan.action === "drain" && !(error instanceof KubectlError)) {
      await Promise.resolve()
        .then(() => invalidateResourceCache(target.clusterId))
        .catch(() => {});
      appendActionAudit(auditStore, target, plan, {
        status: "unknown",
        commandPreview: "Drain node/" + target.name,
        message: signal.aborted ? "Drain interrupted. Check scheduling and remaining Pods." : "Drain failed. Verify node state.",
      });
    }
    if (error instanceof KubectlError) {
      const unknown = error.info.code === "WRITE_OUTCOME_UNKNOWN";
      if (unknown && plan.action === "trigger" && plan.jobName && runner.helper) {
        const args = ["get", "jobs", plan.jobName, "-n", target.namespace, "--ignore-not-found", "-o", "name"];
        const names = await runner.helper.checkNames(clusterCommand(configStore, target.clusterId, args, 10, 65536)).catch(() => null);
        if (names) error.info.message += names.has(plan.jobName) ? " A Job with that name exists. Verify its owner." : " No Job with that name was found on refresh.";
      }
      if (unknown || plan.action === "drain")
        await Promise.resolve()
          .then(() => invalidateResourceCache(target.clusterId))
          .catch(() => {});
      appendActionAudit(auditStore, target, plan, { status: unknown ? "unknown" : "failed", commandPreview: error.info.commandPreview, message: error.info.message });
    }
    if (error instanceof KubectlError && error.info.code === "CONFLICT") throw new RouteInfoError(409, error.info);
    throw error;
  }
}

export function handleResourceActionRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  configStore: ConfigStore,
  auditStore: AuditStore,
  runner: KubectlRunner,
  log: (message: string) => void,
  invalidateResourceCache: CacheInvalidator = async () => {},
): boolean {
  let target: ResourceActionRouteTarget | null;
  try {
    target = matchResourceActionRoute(request.method, pathname);
  } catch (error) {
    writeRouteError(response, error, log, { label: "resource action", fallbackCode: "RESOURCE_ACTION_FAILED", fallbackMessage: "Unable to perform resource action" });
    return true;
  }

  if (!target) return false;

  void executeResourceAction(request, response, target, configStore, auditStore, runner, log, invalidateResourceCache).catch((error) =>
    writeRouteError(response, error, log, { label: "resource action", fallbackCode: "RESOURCE_ACTION_FAILED", fallbackMessage: "Unable to perform resource action" }),
  );

  return true;
}
