export type SecretName = "llm-api-key";

export interface SecretStore {
  isAvailable(): boolean;
  has(name: SecretName): boolean;
  read(name: SecretName): string;
  entry(name: SecretName): { value: string; endpoint?: string };
  write(name: SecretName, value: string, endpoint?: string): void;
  delete(name: SecretName): void;
}
