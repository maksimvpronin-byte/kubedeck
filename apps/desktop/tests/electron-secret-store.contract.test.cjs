const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("a failed secret verification preserves the previous key and allows a retry", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-key-write-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const safeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (value) => Buffer.from(value),
    decryptString: (bytes) => bytes.toString(),
  };
  const source = fs.readFileSync(require.resolve("../dist/main/security/electronSafeStorageSecretStore.js"), "utf8");
  const moduleExports = {};
  new Function("exports", "require", source)(moduleExports, (id) => (id === "electron" ? { safeStorage } : require(id)));
  const store = new moduleExports.ElectronSafeStorageSecretStore(root);
  const name = "llm-api-key";
  store.write(name, "original");
  const decrypt = safeStorage.decryptString;
  for (const failure of [
    () => "mismatch",
    () => {
      throw new Error("verification unavailable");
    },
  ]) {
    safeStorage.decryptString = failure;
    assert.throws(() => store.write(name, "replacement"), /verification/);
    safeStorage.decryptString = decrypt;
    assert.equal(store.read(name), "original");
    assert.deepEqual(fs.readdirSync(path.join(root, "secrets")), [name + ".bin"]);
  }
  store.write(name, "replacement", "https://provider.invalid");
  const restarted = new moduleExports.ElectronSafeStorageSecretStore(root);
  assert.deepEqual(restarted.entry(name), { value: "replacement", endpoint: "https://provider.invalid" });
  fs.writeFileSync(path.join(root, "secrets", name + ".bin"), "legacy");
  assert.deepEqual(restarted.entry(name), { value: "legacy", endpoint: "" });
});

test("Linux plaintext fallback is never accepted as protected storage", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-backend-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const safeStorage = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "basic_text" };
  const source = fs.readFileSync(require.resolve("../dist/main/security/electronSafeStorageSecretStore.js"), "utf8");
  const exports = {};
  new Function("exports", "require", "process", source)(exports, (id) => (id === "electron" ? { safeStorage } : require(id)), { platform: "linux" });
  const store = new exports.ElectronSafeStorageSecretStore(root);
  assert.equal(store.isAvailable(), false);
  assert.throws(() => store.write("llm-api-key", "fixture"), /unavailable/);
  safeStorage.getSelectedStorageBackend = () => "gnome_libsecret";
  assert.equal(store.isAvailable(), true);
});
