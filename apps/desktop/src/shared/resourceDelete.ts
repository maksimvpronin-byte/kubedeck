/** Flags shared by the actual delete and the confirmation. */
export function isForcedPodDelete(resource: string): boolean {
  return resource === "pod" || resource === "pods";
}

export function deleteFlags(resource: string): string[] {
  return [...(isForcedPodDelete(resource) ? ["--force", "--grace-period=0"] : []), "--wait=false"];
}

export function deleteArgs(resource: string, names: string[], namespace: string): string[] {
  return ["delete", resource, ...names, ...deleteFlags(resource), ...(namespace && namespace !== "_cluster" ? ["-n", namespace] : [])];
}
