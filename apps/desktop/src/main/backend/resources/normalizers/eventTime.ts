import { type JsonObject, record, text } from "./primitives";

// Both the cluster feed and resource diagnostics use the last occurrence.
export function eventLastObservedTime(event: JsonObject): string {
  return (
    text(record(event.series).lastObservedTime) ||
    text(event.lastTimestamp) ||
    text(event.deprecatedLastTimestamp) ||
    text(event.eventTime) ||
    text(event.firstTimestamp) ||
    text(event.deprecatedFirstTimestamp) ||
    text(record(event.metadata).creationTimestamp)
  );
}
