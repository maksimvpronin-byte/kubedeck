import type { SecretName, SecretStore } from "./secretStore";

export class MemorySecretStore implements SecretStore {
  private readonly values = new Map<SecretName, string>();

  private boundEndpoint?: string;

  entry(name: SecretName) {
    return { value: this.read(name), endpoint: this.boundEndpoint };
  }

  constructor(private readonly available = true) {}

  isAvailable(): boolean {
    return this.available;
  }

  has(name: SecretName): boolean {
    return this.values.has(name);
  }

  read(name: SecretName): string {
    return this.values.get(name) ?? "";
  }

  write(name: SecretName, value: string, endpoint?: string): void {
    if (!this.available) {
      throw new Error("System secret storage is unavailable");
    }
    this.boundEndpoint = endpoint;
    this.values.set(name, value);
  }

  delete(name: SecretName): void {
    this.boundEndpoint = undefined;
    this.values.delete(name);
  }
}
