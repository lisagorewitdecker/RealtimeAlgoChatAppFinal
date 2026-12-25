import { logger } from "./logger";

/**
 * Reads a positive-integer tuning value from an environment variable,
 * falling back to `fallback` when the variable is unset, not a number, or
 * not positive. Invalid values are logged rather than thrown, since a
 * malformed tunable should never be able to crash server startup.
 *
 * Shared by the monitoring modules so every alert threshold, window, and
 * cooldown is retunable the same way — config change, not code change.
 */
export function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    logger.warn(
      { name, raw, fallback },
      `Ignoring invalid ${name} value; using the default`,
    );
    return fallback;
  }
  return parsed;
}
