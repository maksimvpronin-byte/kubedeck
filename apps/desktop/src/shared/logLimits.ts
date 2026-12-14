import type { Settings } from "@kubedeck/shared-types";
export type LogLimits = Settings["logHistory"];
export const logLimitOptions = {
  lines: [10000, 25000, 50000, 100000, 200000, 500000],
  sessionMiB: [4, 8, 16, 32, 64, 128],
  totalMiB: [32, 64, 128, 256, 512],
};
export const defaultLogLimits: LogLimits = { lines: 100000, sessionMiB: 32, totalMiB: 128 };
export function normalizeLogLimits(value: unknown): LogLimits {
  const result = { ...defaultLogLimits };
  if (value && typeof value === "object") {
    for (const key of Object.keys(result) as (keyof LogLimits)[]) {
      const n = (value as Partial<LogLimits>)[key];
      if (typeof n === "number" && logLimitOptions[key].includes(n)) result[key] = n;
    }
  }
  result.sessionMiB = Math.min(result.sessionMiB, result.totalMiB);
  return result;
}
