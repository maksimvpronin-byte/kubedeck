import { setTimeout as delay } from "node:timers/promises";
import type { ConfigStore } from "../config/configStore";
import { clusterCommand } from "../kubectl/clusterCommand";
import { KubectlError } from "../kubectl/errors";
import type { KubectlRunner } from "../kubectl/runner";
import { isRecord } from "../validation";
import { confirmedUid } from "./guardedDelete";
import type { ResourceActionRouteTarget } from "./resourceActions";

function drainInventory(stdout: string, name: string) {
  function fail(message: string): never {
    throw new KubectlError({ code: "CONFLICT", message, commandPreview: "Inspect Pods on node/" + name, rawStderr: "" });
  }
  const data: unknown = JSON.parse(stdout);
  if (!isRecord(data) || !Array.isArray(data.items)) fail("Invalid Pod inventory.");
  const pods = new Map<string, { path: string; resourceVersion: string; terminating: boolean }>();
  for (const item of data.items) {
    if (!isRecord(item) || !isRecord(item.metadata) || !isRecord(item.spec) || item.spec.nodeName !== name) fail("Invalid Pod identity.");
    const meta = item.metadata;
    if (isRecord(meta.annotations) && Object.hasOwn(meta.annotations, "kubernetes.io/config.mirror")) continue;
    const owner = Array.isArray(meta.ownerReferences) ? meta.ownerReferences.find((ref) => ref.controller === true) : undefined;
    if (owner?.kind === "DaemonSet") continue;
    const completed = isRecord(item.status) && ["Failed", "Succeeded"].includes(String(item.status.phase));
    if (!owner && !completed && !meta.deletionTimestamp) fail("Unmanaged Pod found. Drain refused.");
    if (typeof meta.name !== "string" || typeof meta.namespace !== "string" || ![meta.name, meta.namespace].every((x) => /^[a-z0-9][a-z0-9.-]*$/.test(x))) fail("Invalid Pod path.");
    if (typeof meta.resourceVersion !== "string" || !meta.resourceVersion.trim()) fail("Missing Pod resource version.");
    pods.set(confirmedUid(meta.uid), {
      resourceVersion: meta.resourceVersion,
      path: "/api/v1/namespaces/" + meta.namespace + "/pods/" + meta.name + "/eviction",
      terminating: Boolean(meta.deletionTimestamp),
    });
  }
  return pods;
}

function inventoryArgs(name: string) {
  return ["get", "pods", "-A", "--field-selector=spec.nodeName=" + name, "-o", "json"];
}

// Verify actual list access and refuse unmanaged Pods before changing scheduling.
// The inventory is read again after cordon, since scheduling can race this check.
export async function preflightDrain(store: ConfigStore, runner: KubectlRunner, target: ResourceActionRouteTarget, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const result = await runner.run(clusterCommand(store, target.clusterId, inventoryArgs(target.name), 30, 64 * 1024 * 1024), signal);
  const inventory = drainInventory(result.stdout, target.name);
  if (target.drainPods && [...inventory.keys()].some((id) => !target.drainPods?.has(id))) {
    throw new KubectlError({ code: "CONFLICT", message: "Pod inventory changed. Review the drain preview again.", commandPreview: "", rawStderr: "" });
  }
  target.drainPods = new Set(inventory.keys());
  signal?.throwIfAborted();
}

// Freeze a finite set of Pod UIDs. A replacement is never added to the
// drain, even if it reuses the name of a Pod that just terminated.
export async function guardedDrain(store: ConfigStore, runner: KubectlRunner, target: ResourceActionRouteTarget, signal?: AbortSignal) {
  const { clusterId, name } = target;
  const uid = confirmedUid(target.uid);
  const commandPreview = "Drain node/" + name + " (policy/v1, UID preconditions)";
  function fail(message: string, code = "CONFLICT"): never {
    throw new KubectlError({ code, message, commandPreview, rawStderr: "" });
  }
  const deadline = Date.now() + 300000;
  function command(args: string[], limit = 4096) {
    signal?.throwIfAborted();
    const remaining = Math.ceil((deadline - Date.now()) / 1000);
    if (remaining <= 0) fail("Drain timed out. Inspect remaining Pods before retrying.", "TIMEOUT");
    return clusterCommand(store, clusterId, args, Math.min(30, remaining), limit);
  }
  async function verifyNode() {
    const read = await runner.run(command(["get", "nodes", name, "-o", "jsonpath={.metadata.uid}|{.spec.unschedulable}"]), signal);
    if (read.stdout.trim() !== uid + "|true") fail("Node changed or was uncordoned. Refresh before draining.");
  }
  async function list() {
    const result = await runner.run(command(inventoryArgs(name), 64 * 1024 * 1024), signal);
    return drainInventory(result.stdout, name);
  }
  await verifyNode();
  let pods = await list();
  const original = target.drainPods ?? new Set(pods.keys());
  const accepted = new Set<string>();
  for (;;) {
    await verifyNode();
    for (const id of pods.keys()) if (!original.has(id)) fail("Pod inventory changed. Review the replacement before draining.");
    if (!pods.size) return { stdout: "node/" + name + " drained", commandPreview };
    for (const [id, pod] of pods) {
      if (pod.terminating || accepted.has(id)) continue;
      await verifyNode();
      const request = command(["create", "--raw", pod.path, "-f", "-"], 1024 * 1024);
      request.stdinText = JSON.stringify({
        kind: "Eviction",
        apiVersion: "policy/v1",
        metadata: { namespace: pod.path.split("/")[4], name: pod.path.split("/")[6] },
        // Owner references can change without replacing the Pod.
        deleteOptions: { preconditions: { uid: id, resourceVersion: pod.resourceVersion } },
      });
      try {
        await runner.run(request);
        accepted.add(id);
      } catch (err) {
        if (!(err instanceof KubectlError)) throw err;
        if (err.info.code === "NOT_FOUND") accepted.add(id);
        else if (err.info.code !== "TOO_MANY_REQUESTS" && !/TooManyRequests|disruption budget/i.test(err.info.rawStderr)) throw err;
      }
    }
    await delay(1500, undefined, { signal });
    pods = await list();
  }
}
