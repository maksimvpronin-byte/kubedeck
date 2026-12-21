import fs from "node:fs";
import path from "node:path";
import { safeStorage } from "electron";
import type { SecretName, SecretStore } from "../backend/security/secretStore";

function secureWrite(filePath: string, value: string): void {
  const data = safeStorage.encryptString(value);
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") fs.chmodSync(directory, 0o700);
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, data);
    } finally {
      fs.closeSync(fd);
    }
    // Keep the previous key intact until the staged file passes verification.
    if (process.platform !== "win32") fs.chmodSync(temporary, 0o600);
    if (safeStorage.decryptString(fs.readFileSync(temporary)) !== value) {
      throw new Error("Encrypted secret verification failed");
    }
    fs.renameSync(temporary, filePath);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

export class ElectronSafeStorageSecretStore implements SecretStore {
  private readonly directory: string;

  constructor(appDataRoot: string) {
    this.directory = path.join(appDataRoot, "secrets");
  }

  isAvailable(): boolean {
    if (!safeStorage.isEncryptionAvailable()) return false;
    if (process.platform !== "linux") return true;
    const backend = safeStorage.getSelectedStorageBackend();
    return backend !== "basic_text" && backend !== "unknown";
  }

  private file(name: SecretName): string {
    return path.join(this.directory, `${name}.bin`);
  }

  has(name: SecretName): boolean {
    return fs.existsSync(this.file(name));
  }

  read(name: SecretName): string {
    return this.entry(name).value;
  }

  entry(name: SecretName): { value: string; endpoint: string } {
    if (!this.isAvailable() || !this.has(name)) return { value: "", endpoint: "" };
    const raw = safeStorage.decryptString(fs.readFileSync(this.file(name)));
    const prefix = "kubedeck-key-v2\n";
    // Older encrypted keys have no trusted provider. Require explicit replacement.
    if (!raw.startsWith(prefix)) return { value: raw, endpoint: "" };
    const { value, endpoint } = JSON.parse(raw.slice(prefix.length));
    return { value, endpoint: endpoint ?? "" };
  }

  write(name: SecretName, value: string, endpoint?: string): void {
    if (!this.isAvailable()) {
      throw new Error("System secret storage is unavailable");
    }
    secureWrite(this.file(name), "kubedeck-key-v2\n" + JSON.stringify({ value, endpoint }));
  }

  delete(name: SecretName): void {
    fs.rmSync(this.file(name), { force: true });
  }
}
