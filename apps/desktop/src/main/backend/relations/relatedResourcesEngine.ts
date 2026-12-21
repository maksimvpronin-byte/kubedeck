import { KubectlError } from "../kubectl/errors";
import { deduplicateRelatedLinks, relatedLink, type RelatedLink } from "./relatedResourceLinks";
import { endpointAddressLinks, endpointSliceAddressDetail, endpointSliceAddressLinks, endpointSliceServiceName } from "./relatedEndpointLinks";
import { bindingHasServiceAccountSubject, roleRefDetail, roleReferenceLinks, serviceAccountSecretLinks, subjectLinks, subjectsDetail } from "./relatedRbacLinks";
import { podUsesConfigResource, podUsesPvc } from "./relatedPodUsage";
import { ownerReferenceLinksForPod, podReferenceLinks } from "./relatedPodLinks";
import {
  apiGroupOf,
  gatewayReferenceLinks,
  httpRouteParentRefs,
  httpRouteReferenceLinks,
  httpRouteServiceMatches,
  ingressTlsSecretNames,
  routeCatalog,
  traefikMiddlewareRefs,
  traefikRouteReferenceLinks,
  traefikRouteServiceMatches,
} from "./relatedRouteLinks";
import { metadata, metadataName, metadataNamespace, record, records, type SafeLoad, text, type UnknownRecord } from "./relatedResourceValues";

export { deduplicateRelatedLinks, relatedLink } from "./relatedResourceLinks";
export type { RelatedLink } from "./relatedResourceLinks";
export { kindForResource } from "./relatedResourceKinds";
export { metadataName } from "./relatedResourceValues";

export interface RelatedResourcesResult {
  items: RelatedLink[];
  sources: Record<string, number>;
  errors: Array<Record<string, unknown>>;
}

export interface RelatedResourcesContext {
  resource: string;
  namespace: string;
  targetRaw: Record<string, unknown>;
  loadItems: (resource: string, namespace: string) => Promise<Array<Record<string, unknown>>>;
  // Fully qualified names ("ingressroutes.traefik.io") the cluster serves. Route
  // CRDs are only scanned when discovery listed them, so clusters without
  // Traefik or Gateway API never pay for a failing kubectl call.
  availableResources?: readonly string[];
}

function selectorFromWorkload(spec: UnknownRecord): UnknownRecord {
  const selector = record(spec.selector);
  return record(selector.matchLabels);
}

// A workload's whole LabelSelector: matchExpressions narrow (or, alone, make)
// the selection, and a pod that fails one of them is not the workload's.
function workloadSelectorMatches(labelsValue: unknown, spec: UnknownRecord): boolean {
  const labels = record(labelsValue);
  const selector = record(spec.selector);
  const matchLabels = Object.entries(record(selector.matchLabels));
  const expressions = records(selector.matchExpressions);
  if (matchLabels.length === 0 && expressions.length === 0) return false;
  if (!matchLabels.every(([key, value]) => Object.hasOwn(labels, key) && text(labels[key]) === text(value))) return false;
  return expressions.every((expression) => {
    const key = text(expression.key);
    const present = Object.hasOwn(labels, key);
    const values = Array.isArray(expression.values) ? expression.values.map((value) => text(value)) : [];
    switch (text(expression.operator)) {
      case "In":
        return present && values.includes(text(labels[key]));
      case "NotIn":
        return !present || !values.includes(text(labels[key]));
      case "Exists":
        return present;
      case "DoesNotExist":
        return !present;
      default:
        return false;
    }
  });
}

function workloadSelectorDetail(spec: UnknownRecord): string {
  const selector = record(spec.selector);
  const expressions = records(selector.matchExpressions).map((expression) => {
    const values = Array.isArray(expression.values) ? expression.values.map((value) => text(value)).join(",") : "";
    return `${text(expression.key)} ${text(expression.operator)}${values ? ` (${values})` : ""}`;
  });
  return [selectorDetail(selector.matchLabels), ...expressions].filter(Boolean).join(", ");
}

// The labels the workload's pods are created with - what a Service selects.
// The workload selector may name only some of them.
function podTemplateLabels(spec: UnknownRecord): UnknownRecord {
  const template = record(spec.template);
  const jobTemplate = record(record(record(spec.jobTemplate).spec).template);
  return record(record(Object.keys(template).length ? template.metadata : jobTemplate.metadata).labels);
}

export function selectorMatches(labelsValue: unknown, selectorValue: unknown): boolean {
  const labels = record(labelsValue);
  const selector = record(selectorValue);
  const entries = Object.entries(selector);
  return entries.length > 0 && entries.every(([key, value]) => text(labels[key]) === text(value));
}

function selectorDetail(selectorValue: unknown): string {
  return Object.entries(record(selectorValue))
    .map(([key, value]) => `${key}=${text(value)}`)
    .join(", ");
}

function hasOwner(item: UnknownRecord, kind: string, name: string, uid: string): boolean {
  return records(metadata(item).ownerReferences).some((owner) => text(owner.kind) === kind && text(owner.name) === name && (!uid || !owner.uid || text(owner.uid) === uid));
}

function ingressBackendServices(specValue: unknown): string[] {
  const spec = record(specValue);
  const names = new Set<string>();
  const collectBackend = (backendValue: unknown) => {
    const backend = record(backendValue);
    const service = record(backend.service);
    const name = text(service.name) || text(backend.serviceName);
    if (name) names.add(name);
  };
  collectBackend(spec.defaultBackend ?? spec.backend);
  for (const rule of records(spec.rules)) {
    const http = record(rule.http);
    for (const path of records(http.paths)) collectBackend(path.backend);
  }
  return [...names];
}

function errorInfo(error: unknown, resource: string, namespace: string): Record<string, unknown> {
  if (error instanceof KubectlError) {
    return { ...error.info, resource, namespace };
  }
  return {
    code: "RELATED_SOURCE_FAILED",
    message: error instanceof Error ? error.message : String(error),
    rawStderr: "",
    commandPreview: "",
    resource,
    namespace,
  };
}

export async function buildRelatedResources(context: RelatedResourcesContext): Promise<RelatedResourcesResult> {
  const resource = context.resource.toLocaleLowerCase();
  const baseResource = resource.split(".")[0] ?? resource;
  const namespace = context.namespace;
  const targetRaw = context.targetRaw;
  const targetMetadata = metadata(targetRaw);
  const spec = record(targetRaw.spec);
  const name = text(targetMetadata.name);
  const targetNamespace = text(targetMetadata.namespace) || (namespace === "_cluster" ? "" : namespace);
  const labels = record(targetMetadata.labels);
  const links: RelatedLink[] = [];
  const sources: Record<string, number> = {};
  const errors: Array<Record<string, unknown>> = [];
  const cache = new Map<string, Promise<Array<UnknownRecord>>>();

  const safeLoad: SafeLoad = async (sourceResource, sourceNamespace) => {
    const key = `${sourceResource}\u0000${sourceNamespace}`;
    let pending = cache.get(key);
    if (!pending) {
      pending = context
        .loadItems(sourceResource, sourceNamespace === "*" ? "all" : sourceNamespace === "all" ? "=all" : sourceNamespace)
        .then((items) => {
          if (sourceNamespace !== "*" && sourceNamespace !== "_cluster") items = items.filter((item) => metadataNamespace(item, sourceNamespace) === sourceNamespace);
          sources[sourceResource] = items.length;
          return items;
        })
        .catch((error) => {
          sources[sourceResource] = 0;
          errors.push(errorInfo(error, sourceResource, sourceNamespace));
          return [];
        });
      cache.set(key, pending);
    }
    return pending;
  };

  const targetGroup = apiGroupOf(targetRaw);
  const catalog = routeCatalog(new Set(context.availableResources ?? []));

  // Ingress, Traefik IngressRoute and Gateway API HTTPRoute all point at a
  // Service, so pods and services reach every router through the same scan.
  // Ingress backends must live in the Ingress's own namespace (the API
  // enforces this), but Traefik and Gateway API both allow a route to
  // reference a Service in another namespace, so those sources are scanned
  // cluster-wide rather than scoped to the target's namespace.
  const routeLinksForServices = async (serviceNames: Set<string>, relation: string, describe: (matched: string[]) => string): Promise<RelatedLink[]> => {
    if (!targetNamespace || serviceNames.size === 0) return [];
    const sources: Array<{ resource: string; kind: string; crossNamespace: boolean; match: (item: UnknownRecord, routeNamespace: string) => string[] }> = [
      { resource: "ingresses", kind: "Ingress", crossNamespace: false, match: (item) => ingressBackendServices(item.spec).filter((service) => serviceNames.has(service)) },
      { resource: catalog.ingressRoutes, kind: "IngressRoute", crossNamespace: true, match: (item, routeNamespace) => traefikRouteServiceMatches(item, routeNamespace, serviceNames, targetNamespace) },
      {
        resource: catalog.ingressRouteTcps,
        kind: "IngressRouteTCP",
        crossNamespace: true,
        match: (item, routeNamespace) => traefikRouteServiceMatches(item, routeNamespace, serviceNames, targetNamespace),
      },
      {
        resource: catalog.ingressRouteUdps,
        kind: "IngressRouteUDP",
        crossNamespace: true,
        match: (item, routeNamespace) => traefikRouteServiceMatches(item, routeNamespace, serviceNames, targetNamespace),
      },
      { resource: catalog.httpRoutes, kind: "HTTPRoute", crossNamespace: true, match: (item, routeNamespace) => httpRouteServiceMatches(item, routeNamespace, serviceNames, targetNamespace) },
    ];
    const routeLinks: RelatedLink[] = [];
    for (const source of sources) {
      if (!source.resource) continue;
      for (const item of await safeLoad(source.resource, source.crossNamespace ? "*" : targetNamespace)) {
        const routeNamespace = metadataNamespace(item, targetNamespace);
        const matched = source.match(item, routeNamespace);
        if (matched.length > 0) routeLinks.push(relatedLink(source.resource, routeNamespace, metadataName(item), source.kind, relation, describe(matched)));
      }
    }
    return routeLinks;
  };

  if (["pods", "pod"].includes(resource)) {
    const nodeName = text(spec.nodeName);
    if (nodeName) links.push(relatedLink("nodes", "_cluster", nodeName, "Node", "scheduled on"));
    const serviceAccount = text(spec.serviceAccountName) || "default";
    if (serviceAccount && targetNamespace) {
      links.push(relatedLink("serviceaccounts", targetNamespace, serviceAccount, "ServiceAccount", "used by pod"));
    }
    links.push(...podReferenceLinks(targetRaw, targetNamespace));
    links.push(...(await ownerReferenceLinksForPod(targetRaw, targetNamespace, safeLoad)));
    const selectingServices = new Set<string>();
    for (const service of await safeLoad("services", targetNamespace)) {
      const serviceSelector = record(record(service.spec).selector);
      if (selectorMatches(labels, serviceSelector)) {
        selectingServices.add(metadataName(service));
        links.push(relatedLink("services", targetNamespace, metadataName(service), "Service", "selects this pod", selectorDetail(serviceSelector)));
      }
    }
    links.push(...(await routeLinksForServices(selectingServices, "routes to pod", (matched) => `via service ${matched.join(", ")}`)));
  }

  const workloads = new Set([
    "deployment",
    "deployments",
    "deployments.apps",
    "statefulset",
    "statefulsets",
    "daemonset",
    "daemonsets",
    "replicaset",
    "replicasets",
    "job",
    "jobs",
    "cronjob",
    "cronjobs",
  ]);
  if (workloads.has(resource)) {
    const selector = selectorFromWorkload(spec);
    const hasSelector = Object.keys(selector).length > 0 || records(record(spec.selector).matchExpressions).length > 0;
    if (targetNamespace && hasSelector) {
      const detail = workloadSelectorDetail(spec);
      for (const pod of await safeLoad("pods", targetNamespace)) {
        if (workloadSelectorMatches(record(metadata(pod).labels), spec)) {
          links.push(relatedLink("pods", targetNamespace, metadataName(pod), "Pod", "matches workload selector", detail));
        }
      }
      const templateLabels = podTemplateLabels(spec);
      const serviceTarget = Object.keys(templateLabels).length ? templateLabels : selector;
      for (const service of await safeLoad("services", targetNamespace)) {
        const serviceSelector = record(record(service.spec).selector);
        if (selectorMatches(serviceTarget, serviceSelector)) {
          links.push(relatedLink("services", targetNamespace, metadataName(service), "Service", "targets this workload", selectorDetail(serviceSelector)));
        }
      }
    }
    if (["deployment", "deployments", "deployments.apps"].includes(resource) && targetNamespace) {
      for (const replicaSet of await safeLoad("replicasets", targetNamespace)) {
        if (hasOwner(replicaSet, "Deployment", name, text(targetMetadata.uid))) {
          links.push(relatedLink("replicasets", targetNamespace, metadataName(replicaSet), "ReplicaSet", "owned by deployment"));
        }
      }
    }
  }

  if (["services", "service"].includes(resource)) {
    const selector = record(spec.selector);
    if (targetNamespace && Object.keys(selector).length > 0) {
      for (const pod of await safeLoad("pods", targetNamespace)) {
        if (selectorMatches(record(metadata(pod).labels), selector)) {
          links.push(relatedLink("pods", targetNamespace, metadataName(pod), "Pod", "selected by service", selectorDetail(selector)));
        }
      }
    }
    if (targetNamespace) {
      links.push(...(await routeLinksForServices(new Set([name]), "routes to service", () => "")));
      for (const endpoints of await safeLoad("endpoints", targetNamespace)) {
        if (metadataName(endpoints) === name) {
          links.push(relatedLink("endpoints", targetNamespace, name, "Endpoints", "backing endpoints"));
        }
      }
      for (const endpointSlice of await safeLoad("endpointslices", targetNamespace)) {
        if (endpointSliceServiceName(endpointSlice) === name) {
          links.push(relatedLink("endpointslices", targetNamespace, metadataName(endpointSlice), "EndpointSlice", "backing endpoint slice", endpointSliceAddressDetail(endpointSlice)));
        }
      }
    }
  }

  if (["endpoints", "endpoint"].includes(resource)) {
    if (targetNamespace) {
      links.push(relatedLink("services", targetNamespace, name, "Service", "backs service"));
    }
    links.push(...endpointAddressLinks(targetRaw, targetNamespace));
  }

  if (["endpointslices", "endpointslice", "endpointslices.discovery.k8s.io"].includes(resource)) {
    const serviceName = endpointSliceServiceName(targetRaw);
    if (serviceName && targetNamespace) {
      links.push(relatedLink("services", targetNamespace, serviceName, "Service", "backs service"));
    }
    links.push(...endpointSliceAddressLinks(targetRaw, targetNamespace));
  }

  if (["ingresses", "ingress", "ingresses.networking.k8s.io"].includes(resource)) {
    for (const serviceName of ingressBackendServices(spec)) {
      links.push(relatedLink("services", targetNamespace, serviceName, "Service", "used by ingress"));
    }
    for (const secretName of ingressTlsSecretNames(targetRaw)) {
      links.push(relatedLink("secrets", targetNamespace, secretName, "Secret", "tls certificate"));
    }
  }

  const traefikTarget = targetGroup === "" || targetGroup.startsWith("traefik.");
  const gatewayApiTarget = targetGroup === "" || targetGroup === "gateway.networking.k8s.io";

  if (traefikTarget && ["ingressroutes", "ingressroute", "ingressroutetcps", "ingressroutetcp", "ingressrouteudps", "ingressrouteudp"].includes(baseResource)) {
    links.push(...traefikRouteReferenceLinks(targetRaw, targetNamespace, baseResource.startsWith("ingressroutetcp") ? "middlewaretcps" : "middlewares"));
  }

  if (traefikTarget && ["middlewares", "middleware", "middlewaretcps", "middlewaretcp"].includes(baseResource) && targetNamespace) {
    const tcp = baseResource.startsWith("middlewaretcp");
    const routeResource = tcp ? catalog.ingressRouteTcps : catalog.ingressRoutes;
    if (routeResource) {
      // A route can reference a Middleware in another namespace, so routes are
      // scanned cluster-wide rather than scoped to the Middleware's namespace.
      for (const route of await safeLoad(routeResource, "*")) {
        const routeNamespace = metadataNamespace(route, targetNamespace);
        if (traefikMiddlewareRefs(route, routeNamespace).some((ref) => ref.name === name && ref.namespace === targetNamespace)) {
          links.push(relatedLink(routeResource, routeNamespace, metadataName(route), tcp ? "IngressRouteTCP" : "IngressRoute", "uses this middleware"));
        }
      }
    }
  }

  if (gatewayApiTarget && ["httproutes", "httproute"].includes(baseResource)) {
    links.push(...httpRouteReferenceLinks(targetRaw, targetNamespace));
  }

  if (gatewayApiTarget && ["gateways", "gateway"].includes(baseResource)) {
    links.push(...gatewayReferenceLinks(targetRaw, targetNamespace));
    if (catalog.httpRoutes) {
      for (const route of await safeLoad(catalog.httpRoutes, "*")) {
        const routeNamespace = metadataNamespace(route, "");
        if (httpRouteParentRefs(route, routeNamespace).some((ref) => ref.name === name && ref.namespace === targetNamespace)) {
          links.push(relatedLink(catalog.httpRoutes, routeNamespace, metadataName(route), "HTTPRoute", "attached to this gateway"));
        }
      }
    }
  }

  if (gatewayApiTarget && ["gatewayclasses", "gatewayclass"].includes(baseResource) && catalog.gateways) {
    for (const gateway of await safeLoad(catalog.gateways, "*")) {
      if (text(record(gateway.spec).gatewayClassName) === name) {
        links.push(relatedLink(catalog.gateways, metadataNamespace(gateway, ""), metadataName(gateway), "Gateway", "uses this gateway class"));
      }
    }
  }

  if (["persistentvolumeclaims", "persistentvolumeclaim", "pvc"].includes(resource)) {
    const volumeName = text(spec.volumeName);
    if (volumeName) {
      links.push(relatedLink("persistentvolumes", "_cluster", volumeName, "PersistentVolume", "bound volume"));
    }
    const storageClass = text(spec.storageClassName);
    if (storageClass) {
      links.push(relatedLink("storageclasses", "_cluster", storageClass, "StorageClass", "storage class"));
    }
    if (targetNamespace) {
      for (const pod of await safeLoad("pods", targetNamespace)) {
        if (podUsesPvc(pod, name)) {
          links.push({ ...relatedLink("pods", targetNamespace, metadataName(pod), "Pod", "mounts this PVC"), uid: text(metadata(pod).uid) });
        }
      }
    }
  }

  if (["persistentvolumes", "persistentvolume", "pv"].includes(resource)) {
    const claimRef = record(spec.claimRef);
    const claimName = text(claimRef.name);
    if (claimName) {
      links.push(relatedLink("persistentvolumeclaims", text(claimRef.namespace) || "_cluster", claimName, "PersistentVolumeClaim", "bound claim"));
    }
    const storageClass = text(spec.storageClassName);
    if (storageClass) {
      links.push(relatedLink("storageclasses", "_cluster", storageClass, "StorageClass", "storage class"));
    }
  }

  if (["configmaps", "configmap", "secrets", "secret"].includes(resource) && targetNamespace) {
    const refKind = resource.startsWith("config") ? "configMap" : "secret";
    for (const pod of await safeLoad("pods", targetNamespace)) {
      const relation = podUsesConfigResource(pod, refKind, name);
      if (relation) {
        links.push(relatedLink("pods", targetNamespace, metadataName(pod), "Pod", relation));
      }
    }
  }

  if (["serviceaccounts", "serviceaccount"].includes(resource) && targetNamespace) {
    links.push(...serviceAccountSecretLinks(targetRaw, targetNamespace));
    for (const pod of await safeLoad("pods", targetNamespace)) {
      if ((text(record(pod.spec).serviceAccountName) || "default") === name) {
        links.push(relatedLink("pods", targetNamespace, metadataName(pod), "Pod", "uses this service account"));
      }
    }
    for (const binding of await safeLoad("rolebindings", targetNamespace)) {
      if (bindingHasServiceAccountSubject(binding, targetNamespace, name)) {
        links.push(relatedLink("rolebindings", targetNamespace, metadataName(binding), "RoleBinding", "grants permissions", roleRefDetail(binding)));
      }
    }
    for (const binding of await safeLoad("clusterrolebindings", "_cluster")) {
      if (bindingHasServiceAccountSubject(binding, targetNamespace, name)) {
        links.push(relatedLink("clusterrolebindings", "_cluster", metadataName(binding), "ClusterRoleBinding", "grants cluster permissions", roleRefDetail(binding)));
      }
    }
  }

  if (["roles", "role"].includes(resource) && targetNamespace) {
    for (const binding of await safeLoad("rolebindings", targetNamespace)) {
      const roleRef = record(binding.roleRef);
      if (text(roleRef.kind) === "Role" && text(roleRef.name) === name) {
        links.push(relatedLink("rolebindings", targetNamespace, metadataName(binding), "RoleBinding", "uses this role", subjectsDetail(binding)));
      }
    }
  }

  if (["clusterroles", "clusterrole"].includes(resource)) {
    for (const binding of await safeLoad("clusterrolebindings", "_cluster")) {
      const roleRef = record(binding.roleRef);
      if (text(roleRef.kind) === "ClusterRole" && text(roleRef.name) === name) {
        links.push(relatedLink("clusterrolebindings", "_cluster", metadataName(binding), "ClusterRoleBinding", "uses this cluster role", subjectsDetail(binding)));
      }
    }
    for (const binding of await safeLoad("rolebindings", "*")) {
      const roleRef = record(binding.roleRef);
      if (text(roleRef.kind) === "ClusterRole" && text(roleRef.name) === name) {
        links.push(relatedLink("rolebindings", metadataNamespace(binding), metadataName(binding), "RoleBinding", "uses this cluster role", subjectsDetail(binding)));
      }
    }
  }

  if (["rolebindings", "rolebinding", "clusterrolebindings", "clusterrolebinding"].includes(resource)) {
    const bindingNamespace = resource.startsWith("role") ? targetNamespace : "_cluster";
    links.push(...roleReferenceLinks(targetRaw, bindingNamespace));
    links.push(...subjectLinks(targetRaw, bindingNamespace));
  }

  if (["nodes", "node"].includes(resource)) {
    for (const pod of await safeLoad("pods", "*")) {
      if (text(record(pod.spec).nodeName) === name) {
        links.push(relatedLink("pods", metadataNamespace(pod, "default"), metadataName(pod), "Pod", "scheduled on node"));
      }
    }
  }

  return {
    items: deduplicateRelatedLinks(links),
    sources,
    errors,
  };
}
