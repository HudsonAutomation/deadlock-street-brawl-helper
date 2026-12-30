/** When a memory warning may show again. Pure, so the cooldown can be tested without Windows. */

export interface MemoryWatchConfig {
  enabled: boolean;
  /** Deadlock private bytes, in GB, before the first warning. */
  gameGb: number;
  /** This app's private bytes, in GB, before the first warning. */
  appGb: number;
  /** Warn again only after memory grows by this many GB past the last warning. */
  stepGb: number;
  /** Or warn again after this many milliseconds if it is still over the threshold. */
  cooldownMs: number;
}

export const DEFAULT_MEMORY_WATCH: MemoryWatchConfig = {
  enabled: true,
  gameGb: 12,
  appGb: 1.5,
  stepGb: 4,
  cooldownMs: 10 * 60 * 1000,
};

export interface MemoryMark {
  at: number;
  gb: number;
}

export function isMemoryWatchConfig(value: unknown): value is MemoryWatchConfig {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<MemoryWatchConfig>;
  return (
    typeof row.enabled === 'boolean' &&
    typeof row.gameGb === 'number' &&
    row.gameGb > 0 &&
    typeof row.appGb === 'number' &&
    row.appGb > 0 &&
    typeof row.stepGb === 'number' &&
    row.stepGb > 0 &&
    typeof row.cooldownMs === 'number' &&
    row.cooldownMs >= 30_000
  );
}

/** True when `gb` is over the threshold and this is a new step, or the cooldown has passed. */
export function shouldWarn(
  mark: MemoryMark | null,
  gb: number,
  thresholdGb: number,
  stepGb: number,
  cooldownMs: number,
  now: number,
): boolean {
  if (!(gb >= thresholdGb)) return false;
  if (!mark) return true;
  if (gb >= mark.gb + stepGb) return true;
  return now - mark.at >= cooldownMs;
}

export function gbOf(bytes: number): number {
  return bytes / (1024 * 1024 * 1024);
}

export function formatGb(bytes: number | null): string {
  if (bytes == null || !Number.isFinite(bytes)) return 'not running';
  return `${gbOf(bytes).toFixed(1)} GB`;
}
