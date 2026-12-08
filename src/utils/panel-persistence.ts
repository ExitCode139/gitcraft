/**
 * Panel geometry persistence — the single localStorage contract for the P1
 * layout shell (panel widths, dock height, visibility flags).
 *
 * Every value is defensively loaded: corrupt, non-finite, or out-of-range
 * stored values fall back to the caller's default instead of bricking the
 * layout on next launch. Storage access itself is guarded too (private mode,
 * quota, disabled storage) so the shell renders even when localStorage
 * misbehaves.
 */

export function loadNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < min || value > max) return fallback;
    return value;
  } catch {
    return fallback;
  }
}

export function saveNumber(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Storage unavailable — persistence is best-effort, never fatal.
  }
}

export function loadBoolean(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === '1') return true;
    if (raw === '0') return false;
    return fallback;
  } catch {
    return fallback;
  }
}

export function saveBoolean(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // Storage unavailable — persistence is best-effort, never fatal.
  }
}