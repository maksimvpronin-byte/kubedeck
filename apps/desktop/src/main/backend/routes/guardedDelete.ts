import { parseDocument } from "yaml";
import type { ConfigStore } from "../config/configStore";
import { clusterCommand } from "../kubectl/clusterCommand";
import { KubectlError } from "../kubectl/errors";
import type { KubectlRunner } from "../kubectl/runner";
import { getApiResourcesOutput } from "../resources/apiResourcesCache";
import { builtInEndpoint } from "../resources/rawListPaths";
import { RequestValidationError } from "../validation";
import type { ResourceActionRouteTarget } from "./resourceActions";
import { parseApiResources } from "./resourceDiscoveryEvents";

export function confirmedUid(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new RequestValidationError(409, "UID_REQUIRED", "Reload the object to confirm its UID.");
  return value;
}

// Only construct canonical object URLs. Never pass a user-provided raw URL to kubectl.
export async function guardedDelete(store: ConfigStore, runner: KubectlRunner, target: ResourceActionRouteTarget, expected: unknown, force: boolean, signal?: AbortSignal) {
  function checkCancellation() {
    if (signal?.aborted) throw new KubectlError({ code: "KUBECTL_CANCELLED", message: "Delete cancelled before dispatch", rawStderr: "", commandPreview: "" });
  }
  checkCancellation();
  const uid = confirmedUid(expected);
  const { clusterId, name, namespace } = target;
  const scoped = namespace !== "_cluster";
  const [base, ...parts] = target.resource.split(".");
  const group = parts.join(".");
  let endpoint = builtInEndpoint(base);
  if (group && endpoint?.prefix.split("/")[2] !== group) endpoint = null;
  if (!endpoint) {
    const { stdout } = await getApiResourcesOutput(store, runner, clusterId);
    const matches = parseApiResources(stdout).filter((item) => item.name === base && (!group || item.apiGroup.split("/")[0] === group));
    if (matches.length === 1) {
      const { name: plural, apiGroup: version, namespaced } = matches[0];
      if (version === "v1" || /^[a-z0-9][a-z0-9.-]*\/[a-z0-9]+$/.test(version)) {
        endpoint = { plural, namespaced, prefix: version === "v1" ? "/api/v1" : "/apis/" + version };
      }
    }
  }
  if (!endpoint || endpoint.namespaced !== scoped) throw new RequestValidationError(409, "INVALID_API_VERSION", "Could not verify resource API and namespace. Refresh discovery.");
  const { prefix, plural: resource } = endpoint;
  if (![resource, name, ...(scoped ? [namespace] : [])].every((part) => /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$/.test(part)))
    throw new RequestValidationError(400, "INVALID_IDENTIFIER", "Invalid object path");
  const path = prefix + (scoped ? "/namespaces/" + namespace : "") + "/" + resource + "/" + name;
  const command = clusterCommand(store, clusterId, ["delete", "--raw", path, "-f", "-"], 45, 16 * 1024 * 1024);
  command.stdinText = JSON.stringify({ apiVersion: "v1", kind: "DeleteOptions", preconditions: { uid }, propagationPolicy: "Background", ...(force ? { gracePeriodSeconds: 0 } : {}) });
  // The raw server response can contain the entire object, including Secret data.
  try {
    checkCancellation();
    const { commandPreview } = await runner.run(command);
    return { commandPreview, stdout: target.resource + "/" + name + " deleted" };
  } catch (err) {
    if (err instanceof KubectlError) {
      let message = err.info.code === "CONFLICT" ? "Resource identity changed. Reload before retrying." : err.info.message;
      if (err.info.code === "WRITE_OUTCOME_UNKNOWN" && runner.helper) {
        // A dropped response is not a reason to issue a second delete.
        const args = ["get", target.resource, name, ...(scoped ? ["-n", namespace] : []), "--ignore-not-found", "-o", "name"];
        const observed = await runner.helper.checkNames(clusterCommand(store, clusterId, args, 10, 65536)).catch(() => null);
        if (observed) message += observed.has(name) ? " Name present on refresh. Verify the UID." : " Object absent on refresh.";
      }
      throw new KubectlError({ ...err.info, rawStderr: "", message });
    }
    throw err;
  }
}

export async function verifyLiveUid(store: ConfigStore, runner: KubectlRunner, target: ResourceActionRouteTarget, signal: AbortSignal) {
  const { clusterId, name, namespace, resource } = target;
  const expected = confirmedUid(target.uid);
  signal.throwIfAborted();
  let actual: unknown;
  if (runner.helper && store.load().settings.directApi) {
    const yaml = await runner.helper.objectYaml({ ...target, resource: resource.endsWith("s") ? resource : resource + "s" }, signal);
    actual = parseDocument(yaml, { logLevel: "silent" }).getIn(["metadata", "uid"]);
  } else {
    const result = await runner.run(clusterCommand(store, clusterId, ["get", resource, name, "-n", namespace, "-o", "jsonpath={.metadata.uid}"], 15, 4096), signal);
    actual = result.stdout.trim();
  }
  signal.throwIfAborted();
  if (actual !== expected) throw new RequestValidationError(409, "UID_MISMATCH", "Resource identity changed. Reopen the object.");
}
