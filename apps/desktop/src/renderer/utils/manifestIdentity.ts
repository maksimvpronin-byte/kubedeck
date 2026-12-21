import { parseDocument } from "yaml";
import { hasResourceUid } from "./kubeResources";

export class ManifestIdentityError extends Error {
  constructor() {
    super("Resource identity changed or could not be verified. Reopen the resource.");
  }
}

export function verifyManifestUid(expected: unknown, source: string) {
  if (!hasResourceUid(expected)) return;
  const document = parseDocument(source, { logLevel: "silent" });
  if (document.errors.length || document.getIn(["metadata", "uid"]) !== expected) throw new ManifestIdentityError();
  return document;
}
