const DEFAULT_MAX_AGE_MS = 5 * 60 * 1000;
const ALLOWED_FUTURE_SKEW_MS = 60 * 1000;

/**
 * A scheduler is healthy only when its last fully successful run is recent.
 * A small future tolerance avoids false alarms from minor clock differences.
 */
export function isSchedulerHeartbeatFresh(
  value: string | null | undefined,
  now = Date.now(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
): boolean {
  if (!value || !Number.isFinite(now) || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) return false;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return false;
  const age = now - timestamp;
  return age >= -ALLOWED_FUTURE_SKEW_MS && age <= maxAgeMs;
}
