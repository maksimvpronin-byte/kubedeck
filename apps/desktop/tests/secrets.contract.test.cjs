const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { decodeBase64Strict, handleSecretRequest, isBinaryPayload, matchSecretRoute, SECRET_VALUE_MAX_BYTES, secretDataMap, secretKeysPayload } = require("../dist/main/backend/routes/secrets.js");
const { KubectlError } = require("../dist/main/backend/kubectl/errors.js");

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

test("Secret parsing and metadata contract", () => {
  assert.deepEqual(matchSecretRoute("GET", "/clusters/demo/secrets/default/app/keys"), {
    clusterId: "demo",
    namespace: "default",
    name: "app",
    operation: "keys",
  });
  assert.deepEqual(matchSecretRoute("POST", "/clusters/demo/secrets/default/app/reveal"), {
    clusterId: "demo",
    namespace: "default",
    name: "app",
    operation: "reveal",
  });
  assert.equal(matchSecretRoute("GET", "/clusters/demo/secrets/default/app/reveal"), null);

  assert.equal(decodeBase64Strict("aGVsbG8=").toString("utf8"), "hello");
  assert.equal(decodeBase64Strict("").length, 0);
  assert.throws(() => decodeBase64Strict("aGVsbG8"), /invalid base64/);
  assert.throws(() => decodeBase64Strict("%%%="), /invalid base64/);

  assert.equal(isBinaryPayload(Buffer.from("plain text\n", "utf8")), false);
  assert.equal(isBinaryPayload(Buffer.from([0, 1, 2])), true);
  assert.equal(isBinaryPayload(Buffer.alloc(0)), false);

  // "__proto__" and "constructor" are valid Secret keys: copied into a plain
  // object the first vanished (and a save then deleted it), the second read
  // back as an inherited function.
  const data = secretDataMap(JSON.parse('{"data":{"__proto__":"cHJvdG8=","password":"cGFzcw=="}}'));
  assert.deepEqual(Object.keys(data).sort(), ["__proto__", "password"]);
  assert.equal(data.__proto__, "cHJvdG8=");
  assert.equal(data.constructor, undefined);
  assert.deepEqual(Object.keys({ ...data, password: "eA==" }).sort(), ["__proto__", "password"]);

  const target = {
    clusterId: "demo",
    namespace: "default",
    name: "app",
    operation: "keys",
  };
  const payload = secretKeysPayload(
    {
      type: "kubernetes.io/tls",
      immutable: true,
      metadata: { namespace: "actual-ns", name: "actual-name" },
      data: {
        text: "aGVsbG8=",
        binary: "AAEC",
        invalid: "%%%",
        empty: "",
        latin1: Buffer.from("café au lait", "latin1").toString("base64"),
        huge: Buffer.alloc(SECRET_VALUE_MAX_BYTES + 1, 65).toString("base64"),
      },
    },
    target,
  );

  assert.equal(payload.type, "kubernetes.io/tls");
  assert.equal(payload.immutable, true);
  assert.equal(payload.namespace, "actual-ns");
  assert.equal(payload.name, "actual-name");
  assert.equal("revealTimeoutSeconds" in payload, false, "nothing hides itself on a timer any more");
  assert.deepEqual(
    payload.keys.map((item) => item.key),
    ["binary", "empty", "huge", "invalid", "latin1", "text"],
  );
  assert.deepEqual(
    payload.keys.find((item) => item.key === "text"),
    {
      key: "text",
      encodedBytes: 8,
      decodedBytes: 5,
      validBase64: true,
      binary: false,
      utf8: true,
      encoded: "aGVsbG8=",
    },
  );
  const byKey = (key) => payload.keys.find((item) => item.key === key);
  assert.equal(byKey("binary").binary, true);
  assert.equal(byKey("binary").encoded, "AAEC", "binary data is shown as base64 too");
  assert.equal(byKey("invalid").validBase64, false);
  assert.equal(byKey("invalid").encoded, "%%%", "a value that is not base64 is shown as it is stored");
  // Text-like bytes that are not UTF-8 would change if edited as text.
  assert.equal(byKey("latin1").binary, false);
  assert.equal(byKey("latin1").utf8, false);
  assert.equal(byKey("empty").encoded, "");
  // One value too large to reveal is not sent at all.
  assert.equal(byKey("huge").encoded, null);
  assert.equal(byKey("huge").decodedBytes, SECRET_VALUE_MAX_BYTES + 1);
});

test("Secret HTTP handler does not log or audit decoded values", async (t) => {
  const commands = [];
  const auditEvents = [];
  const logs = [];
  const secretValue = "never-log-this-secret-value";
  const largeEncoded = Buffer.alloc(SECRET_VALUE_MAX_BYTES + 1, 65).toString("base64");

  const configStore = {
    load() {
      return {
        settings: {
          kubectlPath: "kubectl",
        },
      };
    },
    getCluster(clusterId) {
      assert.equal(clusterId, "demo");
      return { kubeconfigPath: "C:\\KubeDeck\\demo.yaml" };
    },
  };

  const auditStore = {
    append(event) {
      auditEvents.push(event);
    },
  };

  const runner = {
    async runJson(command) {
      commands.push(command);
      const name = command.args[2];

      if (name === "missing-secret") {
        throw new KubectlError({
          code: "NOT_FOUND",
          message: "secret not found",
          rawStderr: "[redacted sensitive line]",
          commandPreview: "[redacted sensitive line]",
        });
      }

      if (name === "large-secret") {
        return {
          type: "Opaque",
          metadata: { namespace: "default", name, uid: "live", resourceVersion: "10" },
          data: { huge: largeEncoded },
        };
      }

      return {
        type: "Opaque",
        immutable: false,
        metadata: { namespace: "default", name, uid: "live", resourceVersion: "10" },
        data: {
          text: Buffer.from(secretValue, "utf8").toString("base64"),
          binary: Buffer.from([0, 1, 2]).toString("base64"),
          empty: "",
          invalid: "%%%",
        },
      };
    },
  };

  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const handled = handleSecretRequest(request, response, pathname, configStore, auditStore, runner, (message) => logs.push(message));

    if (!handled) {
      response.statusCode = 404;
      response.end();
    }
  });

  const baseUrl = await listen(server);
  t.after(async () => close(server));

  const keysResponse = await fetch(`${baseUrl}/clusters/demo/secrets/default/app-secret/keys`);
  assert.equal(keysResponse.status, 200);
  const keys = await keysResponse.json();
  assert.equal(keys.name, "app-secret");
  assert.equal(keys.keys.find((item) => item.key === "text").encoded, Buffer.from(secretValue, "utf8").toString("base64"));
  assert.deepEqual(
    keys.keys.map((item) => item.key),
    ["binary", "empty", "invalid", "text"],
  );
  assert.deepEqual(commands.at(-1).args, ["get", "secret", "app-secret", "-n", "default", "-o", "json"]);
  assert.equal(commands.at(-1).timeoutSeconds, 30);
  assert.equal(commands.at(-1).maxOutputBytes, 8 * 1024 * 1024);

  const before = auditEvents.length;
  for (const changed of [{ uid: "old" }, { resourceVersion: "9" }]) {
    const stale = await fetch(baseUrl + "/clusters/demo/secrets/default/app-secret/reveal", { method: "POST", body: JSON.stringify({ key: "text", uid: "live", resourceVersion: "10", ...changed }) });
    assert.equal(stale.status, 409);
    assert.equal((await stale.text()).includes(secretValue), false);
  }
  assert.equal(auditEvents.length, before);
  const revealResponse = await fetch(`${baseUrl}/clusters/demo/secrets/default/app-secret/reveal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "text" }),
  });
  assert.equal(revealResponse.status, 200);
  assert.deepEqual(await revealResponse.json(), {
    key: "text",
    value: secretValue,
    decodedBytes: Buffer.byteLength(secretValue),
    binary: false,
  });
  assert.equal(auditEvents.at(-1).action, "secret.reveal");
  assert.equal(auditEvents.at(-1).status, "success");
  assert.equal(auditEvents.at(-1).extra.decodedBytes, Buffer.byteLength(secretValue));

  const commandCountBeforeCopy = commands.length;
  const copyResponse = await fetch(`${baseUrl}/clusters/demo/secrets/default/app-secret/copy`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "text" }),
  });
  assert.equal(copyResponse.status, 200);
  assert.deepEqual(await copyResponse.json(), { ok: true });
  assert.equal(commands.length, commandCountBeforeCopy);
  assert.equal(auditEvents.at(-1).action, "secret.copy");

  const invalidBase64Response = await fetch(`${baseUrl}/clusters/demo/secrets/default/app-secret/reveal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "invalid" }),
  });
  assert.equal(invalidBase64Response.status, 400);
  assert.equal((await invalidBase64Response.json()).detail.code, "SECRET_VALUE_INVALID_BASE64");
  assert.equal(auditEvents.at(-1).status, "failed");

  const missingKeyResponse = await fetch(`${baseUrl}/clusters/demo/secrets/default/app-secret/reveal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "missing" }),
  });
  assert.equal(missingKeyResponse.status, 404);
  assert.equal((await missingKeyResponse.json()).detail.code, "SECRET_KEY_NOT_FOUND");

  const largeKeys = await (await fetch(`${baseUrl}/clusters/demo/secrets/default/large-secret/keys`)).json();
  assert.equal(largeKeys.keys[0].encoded, null, "a value too large to reveal is not sent with the keys either");

  const tooLargeResponse = await fetch(`${baseUrl}/clusters/demo/secrets/default/large-secret/reveal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "huge" }),
  });
  assert.equal(tooLargeResponse.status, 413);
  assert.equal((await tooLargeResponse.json()).detail.code, "SECRET_VALUE_TOO_LARGE");
  assert.equal(auditEvents.at(-1).status, "failed");

  const invalidKeyResponse = await fetch(`${baseUrl}/clusters/demo/secrets/default/app-secret/reveal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "bad/key" }),
  });
  assert.equal(invalidKeyResponse.status, 400);
  assert.equal((await invalidKeyResponse.json()).detail.code, "INVALID_IDENTIFIER");

  const missingBodyResponse = await fetch(`${baseUrl}/clusters/demo/secrets/default/app-secret/reveal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(missingBodyResponse.status, 422);
  assert.equal((await missingBodyResponse.json()).detail.code, "INVALID_REQUEST");

  const invalidNamespaceResponse = await fetch(`${baseUrl}/clusters/demo/secrets/default%2Fevil/app-secret/keys`);
  assert.equal(invalidNamespaceResponse.status, 400);
  assert.equal((await invalidNamespaceResponse.json()).detail.code, "INVALID_IDENTIFIER");

  const missingSecretResponse = await fetch(`${baseUrl}/clusters/demo/secrets/default/missing-secret/keys`);
  assert.equal(missingSecretResponse.status, 502);
  assert.equal((await missingSecretResponse.json()).detail.code, "NOT_FOUND");

  const serializedAudit = JSON.stringify(auditEvents);
  assert.equal(serializedAudit.includes(secretValue), false);
  assert.equal(serializedAudit.includes(largeEncoded), false);
  assert.equal(logs.join("\n").includes(secretValue), false);
  assert.equal(logs.join("\n").includes(largeEncoded), false);
});

test("Secret update contract", async (t) => {
  const commands = [];
  const auditEvents = [];
  const logs = [];
  const newValue = "n6r8#G2^9xBAgX3";

  const configStore = {
    load() {
      return { settings: { kubectlPath: "kubectl" } };
    },
    getCluster() {
      return { kubeconfigPath: "C:\\KubeDeck\\demo.yaml" };
    },
  };

  const auditStore = {
    append(event) {
      auditEvents.push(event);
    },
  };

  const runner = {
    async runJson(command) {
      commands.push(command);
      const name = command.args[2];
      return {
        apiVersion: "v1",
        kind: "Secret",
        type: "Opaque",
        immutable: name === "locked-secret",
        metadata: {
          namespace: "default",
          name,
          uid: "original",
          ...(name === "unversioned-secret" ? {} : { resourceVersion: "4711" }),
        },
        data: {
          AWX_PASS: Buffer.from("old-password", "utf8").toString("base64"),
          AWX_LOGIN: Buffer.from("awx", "utf8").toString("base64"),
        },
      };
    },
    async run(command) {
      commands.push(command);
      // The name travels inside the manifest on standard input, not in argv.
      if (JSON.parse(command.stdinText).metadata.name === "stale-secret") {
        throw new KubectlError({
          code: "CONFLICT",
          message: "kubectl command failed",
          rawStderr: "[redacted sensitive line]",
          commandPreview: "[redacted sensitive line]",
        });
      }
      return { ok: true, stdout: "secret/app-secret\n", stderr: "", commandPreview: "kubectl replace", returnCode: 0 };
    },
  };

  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const handled = handleSecretRequest(request, response, pathname, configStore, auditStore, runner, (message) => logs.push(message));
    if (!handled) {
      response.statusCode = 404;
      response.end();
    }
  });

  const baseUrl = await listen(server);
  t.after(async () => close(server));

  const update = (name, payload) =>
    fetch(`${baseUrl}/clusters/demo/secrets/default/${name}/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid: "original", resourceVersion: "4711", ...payload }),
    });

  for (const changed of [{ uid: "recreated" }, { resourceVersion: "4710" }, { uid: undefined }, { resourceVersion: undefined }]) {
    const rejected = await update("app-secret", { key: "AWX_PASS", value: newValue, ...changed });
    assert.equal(rejected.status, 409);
    assert.equal((await rejected.json()).detail.code, "SECRET_CONFLICT");
  }
  assert.equal(
    commands.some((c) => c.args[0] === "replace"),
    false,
  );
  const okResponse = await update("app-secret", { key: "AWX_PASS", value: newValue });
  assert.equal(okResponse.status, 200);
  assert.deepEqual(await okResponse.json(), { ok: true });

  // kubectl reads a manifest from standard input, but never a --patch-file:
  // "-" there is a file name, and the update failed on every platform.
  const written = commands.at(-1);
  assert.deepEqual(written.args, ["replace", "-f", "-", "-n", "default", "-o", "name"]);
  assert.equal(
    written.args.some((arg) => arg.includes("--patch-file")),
    false,
  );

  const sent = JSON.parse(written.stdinText);
  assert.equal(sent.kind, "Secret");
  assert.equal(sent.metadata.resourceVersion, "4711");
  assert.equal(Buffer.from(sent.data.AWX_PASS, "base64").toString("utf8"), newValue);
  assert.equal(Buffer.from(sent.data.AWX_LOGIN, "base64").toString("utf8"), "awx");
  assert.equal(auditEvents.at(-1).action, "secret.update");
  assert.equal(auditEvents.at(-1).status, "success");

  const conflictResponse = await update("stale-secret", { key: "AWX_PASS", value: newValue });
  assert.equal(conflictResponse.status, 409);
  assert.equal((await conflictResponse.json()).detail.code, "SECRET_CONFLICT");
  assert.equal(auditEvents.at(-1).action, "secret.update");
  assert.equal(auditEvents.at(-1).status, "failed");

  const unversionedResponse = await update("unversioned-secret", { key: "AWX_PASS", value: newValue });
  assert.equal(unversionedResponse.status, 409);
  assert.equal((await unversionedResponse.json()).detail.code, "SECRET_CONFLICT");

  const immutableResponse = await update("locked-secret", { key: "AWX_PASS", value: newValue });
  assert.equal(immutableResponse.status, 409);
  assert.equal((await immutableResponse.json()).detail.code, "SECRET_IMMUTABLE");

  const missingKeyResponse = await update("app-secret", { key: "NOPE", value: newValue });
  assert.equal(missingKeyResponse.status, 404);
  assert.equal((await missingKeyResponse.json()).detail.code, "SECRET_KEY_NOT_FOUND");

  // A value edited as base64 - binary data can only be - is written as it is.
  const binaryEncoded = Buffer.from([0, 255, 1, 2]).toString("base64");
  const encodedResponse = await update("app-secret", { key: "AWX_PASS", encoded: binaryEncoded });
  assert.equal(encodedResponse.status, 200);
  const sentEncoded = JSON.parse(commands.at(-1).stdinText);
  assert.equal(sentEncoded.data.AWX_PASS, binaryEncoded);
  assert.equal(sentEncoded.data.AWX_LOGIN, Buffer.from("awx", "utf8").toString("base64"));
  assert.equal(auditEvents.at(-1).extra.decodedBytes, 4);

  const commandsBeforeInvalid = commands.length;
  const invalidEncodedResponse = await update("app-secret", { key: "AWX_PASS", encoded: "not base64!" });
  assert.equal(invalidEncodedResponse.status, 422);
  assert.equal((await invalidEncodedResponse.json()).detail.code, "SECRET_VALUE_INVALID_BASE64");
  assert.equal(commands.length, commandsBeforeInvalid, "nothing is read or written for a value that is not base64");

  const tooLargeEncodedResponse = await update("app-secret", { key: "AWX_PASS", encoded: Buffer.alloc(SECRET_VALUE_MAX_BYTES + 1, 65).toString("base64") });
  assert.equal(tooLargeEncodedResponse.status, 413);

  const missingValueResponse = await update("app-secret", { key: "AWX_PASS" });
  assert.equal(missingValueResponse.status, 422);
  assert.equal((await missingValueResponse.json()).detail.code, "INVALID_REQUEST");

  assert.equal(JSON.stringify(auditEvents).includes(newValue), false);
  assert.equal(logs.join("\n").includes(newValue), false);
});
