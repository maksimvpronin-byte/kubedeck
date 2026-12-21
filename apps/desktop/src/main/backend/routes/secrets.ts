import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuditStore } from "../audit/auditStore";
import { type ConfigStore } from "../config/configStore";
import { readJsonBody, writeJson } from "../http";
import { clusterCommand } from "../kubectl/clusterCommand";
import { KubectlError } from "../kubectl/errors";
import type { KubectlRunner } from "../kubectl/runner";
import { decodePathPart, isRecord, RequestValidationError, validateIdentifier } from "../validation";
import { writeRouteError } from "./routeErrors";

const SECRET_JSON_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
export const SECRET_VALUE_MAX_BYTES = 2 * 1024 * 1024;
const SECRET_REQUEST_MAX_BYTES = 64 * 1024;

export type SecretOperation = "keys" | "reveal" | "copy" | "update";

export interface SecretRouteTarget {
  clusterId: string;
  namespace: string;
  name: string;
  operation: SecretOperation;
}

type JsonObject = Record<string, unknown>;

export function matchSecretRoute(method: string | undefined, pathname: string): SecretRouteTarget | null {
  const match = pathname.match(/^\/clusters\/([^/]+)\/secrets\/([^/]+)\/([^/]+)\/(keys|reveal|copy|update)$/);
  if (!match) return null;

  const operation = match[4] as SecretOperation;
  if ((operation === "keys" && method !== "GET") || (operation !== "keys" && method !== "POST")) {
    return null;
  }

  return {
    clusterId: validateIdentifier(decodePathPart(match[1], "cluster_id"), "cluster_id", 128),
    namespace: validateIdentifier(decodePathPart(match[2], "namespace"), "namespace"),
    name: validateIdentifier(decodePathPart(match[3], "name"), "name"),
    operation,
  };
}

export function secretDataMap(secret: JsonObject): Record<string, string> {
  const data = secret.data;
  if (!isRecord(data)) return {};

  // No prototype: "__proto__" and "constructor" are valid Secret keys, and on a
  // plain object the first is swallowed by the setter (and so dropped from the
  // replacement on save) while the second reads back an inherited function.
  const result: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(data)) {
    result[String(key)] = String(value ?? "");
  }
  return result;
}

export function decodeBase64Strict(encoded: string): Buffer {
  if (encoded === "") return Buffer.alloc(0);

  const valid = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded);
  if (!valid) {
    throw new Error("invalid base64");
  }

  const decoded = Buffer.from(encoded, "base64");
  if (decoded.toString("base64") !== encoded) {
    throw new Error("invalid base64");
  }
  return decoded;
}

export function isBinaryPayload(value: Buffer): boolean {
  if (value.length === 0) return false;
  if (value.includes(0)) return true;

  let textBytes = 0;
  for (const byte of value) {
    if (byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte <= 126)) {
      textBytes += 1;
    }
  }

  return textBytes / value.length < 0.85;
}

export async function loadSecretRaw(target: SecretRouteTarget, configStore: ConfigStore, runner: KubectlRunner, key?: string): Promise<JsonObject> {
  if (runner.helper) {
    configStore.getCluster(target.clusterId);
    return runner.helper.secret(target, key);
  }
  return runner.runJson(clusterCommand(configStore, target.clusterId, ["get", "secret", target.name, "-n", target.namespace, "-o", "json"], 30, SECRET_JSON_MAX_OUTPUT_BYTES));
}

// The Data tab shows each value as the manifest holds it, base64, the way the
// YAML tab already does; decoding it to text is what gets audited. A value too
// big to reveal is not sent either, so one large key cannot make the tab heavy.
export function secretKeysPayload(secret: JsonObject, target: SecretRouteTarget): JsonObject {
  const data = secretDataMap(secret);
  const keys = Object.keys(data)
    .sort((left, right) => left.localeCompare(right))
    .map((key) => {
      const encoded = data[key] ?? "";
      let decodedBytes = 0;
      let validBase64 = true;
      let binary = false;
      // Text only if the bytes survive a trip through UTF-8 unchanged; anything
      // else would be altered by editing it as text, so it stays base64.
      let utf8 = false;

      try {
        const decoded = decodeBase64Strict(encoded);
        decodedBytes = decoded.length;
        binary = isBinaryPayload(decoded);
        utf8 = Buffer.from(decoded.toString("utf8"), "utf8").equals(decoded);
      } catch {
        validBase64 = false;
      }

      const encodedBytes = Buffer.byteLength(encoded, "utf8");
      const tooLarge = (validBase64 ? decodedBytes : encodedBytes) > SECRET_VALUE_MAX_BYTES;
      return {
        key,
        encodedBytes,
        decodedBytes,
        validBase64,
        binary,
        utf8,
        encoded: tooLarge ? null : encoded,
      };
    });

  const metadata = isRecord(secret.metadata) ? secret.metadata : {};
  return {
    uid: typeof metadata.uid === "string" ? metadata.uid : "",
    resourceVersion: typeof metadata.resourceVersion === "string" ? metadata.resourceVersion : "",
    type: typeof secret.type === "string" && secret.type ? secret.type : "Opaque",
    immutable: Boolean(secret.immutable ?? false),
    namespace: typeof metadata.namespace === "string" ? metadata.namespace : target.namespace,
    name: typeof metadata.name === "string" ? metadata.name : target.name,
    keys,
  };
}

async function readSecretKey(request: IncomingMessage) {
  const body = await readJsonBody(request, SECRET_REQUEST_MAX_BYTES);
  if (!isRecord(body) || typeof body.key !== "string") {
    throw new RequestValidationError(422, "INVALID_REQUEST", "Request body must contain a secret key");
  }
  return { key: validateIdentifier(body.key, "secret key", 512), uid: body.uid, resourceVersion: body.resourceVersion };
}

async function writeSecretKeys(response: ServerResponse, target: SecretRouteTarget, configStore: ConfigStore, runner: KubectlRunner): Promise<void> {
  const secret = await loadSecretRaw(target, configStore, runner);
  writeJson(response, secretKeysPayload(secret, target));
}

async function writeSecretReveal(
  request: IncomingMessage,
  response: ServerResponse,
  target: SecretRouteTarget,
  configStore: ConfigStore,
  auditStore: AuditStore,
  runner: KubectlRunner,
): Promise<void> {
  const { key, uid, resourceVersion } = await readSecretKey(request);
  const secret = await loadSecretRaw(target, configStore, runner, key);
  const metadata = isRecord(secret.metadata) ? secret.metadata : {};
  if (uid !== undefined || resourceVersion !== undefined) {
    if (typeof uid !== "string" || !uid || metadata.uid !== uid) throw new RequestValidationError(409, "SECRET_REPLACED", "This object has been replaced. Open it again.");
    if (typeof resourceVersion !== "string" || !resourceVersion || metadata.resourceVersion !== resourceVersion)
      throw new RequestValidationError(409, "SECRET_CONFLICT", "Data changed. Refresh before decoding.");
  }
  const data = secretDataMap(secret);

  if (!Object.prototype.hasOwnProperty.call(data, key)) {
    throw new RequestValidationError(404, "SECRET_KEY_NOT_FOUND", `Secret key was not found: ${key}`);
  }

  let decoded: Buffer;
  try {
    decoded = decodeBase64Strict(data[key] ?? "");
  } catch {
    auditStore.append({
      action: "secret.reveal",
      status: "failed",
      clusterId: target.clusterId,
      namespace: target.namespace,
      resource: "secrets",
      name: target.name,
      message: "invalid base64 data",
      extra: { key },
    });
    throw new RequestValidationError(400, "SECRET_VALUE_INVALID_BASE64", `Secret key is not valid base64 data: ${key}`);
  }

  if (decoded.length > SECRET_VALUE_MAX_BYTES) {
    auditStore.append({
      action: "secret.reveal",
      status: "failed",
      clusterId: target.clusterId,
      namespace: target.namespace,
      resource: "secrets",
      name: target.name,
      message: "secret value too large to reveal",
      extra: { key, decodedBytes: decoded.length },
    });
    throw new RequestValidationError(413, "SECRET_VALUE_TOO_LARGE", `Secret value is too large to reveal safely (${decoded.length} bytes)`);
  }

  const binary = isBinaryPayload(decoded);
  auditStore.append({
    action: "secret.reveal",
    status: "success",
    clusterId: target.clusterId,
    namespace: target.namespace,
    resource: "secrets",
    name: target.name,
    extra: { key, decodedBytes: decoded.length, binary },
  });

  writeJson(response, {
    key,
    value: decoded.toString("utf8"),
    decodedBytes: decoded.length,
    binary,
  });
}

async function writeSecretCopy(request: IncomingMessage, response: ServerResponse, target: SecretRouteTarget, auditStore: AuditStore): Promise<void> {
  const { key } = await readSecretKey(request);
  auditStore.append({
    action: "secret.copy",
    status: "success",
    clusterId: target.clusterId,
    namespace: target.namespace,
    resource: "secrets",
    name: target.name,
    extra: { key },
  });
  writeJson(response, { ok: true });
}

async function writeSecretUpdate(
  request: IncomingMessage,
  response: ServerResponse,
  target: SecretRouteTarget,
  configStore: ConfigStore,
  auditStore: AuditStore,
  runner: KubectlRunner,
  invalidate: (clusterId: string) => Promise<void>,
) {
  // Room for the largest value as base64, a third longer than its bytes.
  const body = await readJsonBody(request, Math.ceil((SECRET_VALUE_MAX_BYTES * 4) / 3) + SECRET_REQUEST_MAX_BYTES);
  if (!isRecord(body) || typeof body.key !== "string" || (typeof body.value !== "string" && typeof body.encoded !== "string")) {
    throw new RequestValidationError(422, "INVALID_REQUEST", "Request body must contain key and value or encoded");
  }
  const key = validateIdentifier(body.key, "secret key", 512);
  // `encoded` is the value as base64, written as it is: the Data tab edits a
  // value in base64 as well as in text, and binary data only that way.
  let encoded: string;
  let bytes: number;
  if (typeof body.encoded === "string") {
    let decoded: Buffer;
    try {
      decoded = decodeBase64Strict(body.encoded);
    } catch {
      throw new RequestValidationError(422, "SECRET_VALUE_INVALID_BASE64", "Secret value is not valid base64");
    }
    encoded = body.encoded;
    bytes = decoded.length;
  } else {
    const value = String(body.value);
    encoded = Buffer.from(value, "utf8").toString("base64");
    bytes = Buffer.byteLength(value, "utf8");
  }
  if (bytes > SECRET_VALUE_MAX_BYTES) throw new RequestValidationError(413, "SECRET_VALUE_TOO_LARGE", "Secret value is too large");
  try {
    const { uid, resourceVersion } = body;
    if (typeof uid !== "string" || !uid.trim() || typeof resourceVersion !== "string" || !resourceVersion.trim())
      throw new RequestValidationError(409, "SECRET_CONFLICT", "Reload the Secret before saving.");
    if (runner.helper) {
      configStore.getCluster(target.clusterId);
      await runner.helper.secret(target, key, encoded, { uid, resourceVersion });
    } else {
      const secret = await loadSecretRaw(target, configStore, runner);
      const metadata = isRecord(secret.metadata) ? secret.metadata : {};
      if (metadata.uid !== uid || metadata.resourceVersion !== resourceVersion) throw new RequestValidationError(409, "SECRET_CONFLICT", "Secret changed since it was opened. Reload before saving.");
      if (secret.immutable === true) throw new RequestValidationError(409, "SECRET_IMMUTABLE", "Immutable Secret cannot be updated");
      const data = secretDataMap(secret);
      if (!Object.hasOwn(data, key)) throw new RequestValidationError(404, "SECRET_KEY_NOT_FOUND", "Secret key was not found");
      // `kubectl patch --patch-file` opens the path it is given, and has no reading
      // of "-" as standard input, so the patch used to be looked for in a file
      // named "-" and the update always failed. `replace -f -` does read standard
      // input, which is what keeps the value out of the command line, the command
      // preview and the log.
      const next = { ...secret, data: { ...data, [key]: encoded } };
      const command = clusterCommand(configStore, target.clusterId, ["replace", "-f", "-", "-n", target.namespace, "-o", "name"], 30, SECRET_JSON_MAX_OUTPUT_BYTES);
      command.stdinText = JSON.stringify(next);

      await runner.run(command);
    }
  } catch (error) {
    const unknown = error instanceof KubectlError && error.info.code === "WRITE_OUTCOME_UNKNOWN";
    if (unknown) await invalidate(target.clusterId).catch(() => {});
    auditStore.append({
      action: "secret.update",
      status: unknown ? "unknown" : "failed",
      clusterId: target.clusterId,
      namespace: target.namespace,
      resource: "secrets",
      name: target.name,
      message: unknown ? "secret update outcome unknown" : "secret update failed",
      extra: { key, decodedBytes: bytes },
    });
    // The resourceVersion travels inside the object, so a concurrent write is
    // rejected by the API server rather than silently won.
    if (error instanceof KubectlError && error.info.code === "CONFLICT") {
      throw new RequestValidationError(409, "SECRET_CONFLICT", "Secret changed in the cluster since it was loaded; reload it and try again");
    }
    throw error;
  }
  await invalidate(target.clusterId).catch(() => {});
  auditStore.append({
    action: "secret.update",
    status: "success",
    clusterId: target.clusterId,
    namespace: target.namespace,
    resource: "secrets",
    name: target.name,
    extra: { key, decodedBytes: bytes },
  });
  writeJson(response, { ok: true });
}

export function handleSecretRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  configStore: ConfigStore,
  auditStore: AuditStore,
  runner: KubectlRunner,
  log: (message: string) => void,
  invalidate: (clusterId: string) => Promise<void> = async () => {},
): boolean {
  let target: SecretRouteTarget | null;
  try {
    target = matchSecretRoute(request.method, pathname);
  } catch (error) {
    writeRouteError(response, error, log, { label: "secret operation", fallbackCode: "SECRET_OPERATION_FAILED", fallbackMessage: "Unable to process Secret operation", logDetail: false });
    return true;
  }

  if (!target) return false;

  const operation =
    target.operation === "keys"
      ? writeSecretKeys(response, target, configStore, runner)
      : target.operation === "reveal"
        ? writeSecretReveal(request, response, target, configStore, auditStore, runner)
        : target.operation === "copy"
          ? writeSecretCopy(request, response, target, auditStore)
          : writeSecretUpdate(request, response, target, configStore, auditStore, runner, invalidate);

  void operation.catch((error) =>
    writeRouteError(response, error, log, { label: "secret operation", fallbackCode: "SECRET_OPERATION_FAILED", fallbackMessage: "Unable to process Secret operation", logDetail: false }),
  );
  return true;
}
