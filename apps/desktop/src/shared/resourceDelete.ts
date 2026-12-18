/** One argument plan for the actual delete and the read-only preview. */
export function isForcedPodDelete(resource: string): boolean {
  return resource === "pod" || resource === "pods";
}

export function deleteArgs(resource: string, names: string[], namespace: string): string[] {
  const force = isForcedPodDelete(resource) ? ["--force", "--grace-period=0"] : [];
  return ["delete", resource, ...names, ...force, "--wait=false", ...(namespace && namespace !== "_cluster" ? ["-n", namespace] : [])];
}

export function formatKubectlDeletePreview(args: readonly string[]): string {
  const quote = (arg: string) => (/^[a-zA-Z0-9_./=:-]+$/.test(arg) ? arg : "'" + arg.replace(/'/g, "'\"'\"'") + "'");
  return ["kubectl", ...args.map(quote)].join(" ");
}
