/**
 * Panel geometry persistence — the single localStorage contract for the P1
 * layout shell (panel widths, detail-dock width, visibility flags).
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

/**
 * JSON variant for structured values (the sidebar's per-repo expansion map).
 * Same defensive contract: missing key, corrupt JSON, or a parsed scalar/null
 * all fall back to the caller's default; arrays and plain objects pass.
 */
export function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== 'object') return fallback;
    return value as T;
  } catch {
    return fallback;
  }
}

export function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable — persistence is best-effort, never fatal.
  }
}

/**
 * Plain-string variant for small enum-like settings (the center pane mode:
 * 'graph' | 'working-copy'). Same defensive contract as the rest: missing
 * keys and storage failures fall back to the caller's default. Callers that
 * need value validation clamp the result themselves.
 */
export function loadString(key: string, fallback: string): string {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw;
  } catch {
    return fallback;
  }
}

export function saveString(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable — persistence is best-effort, never fatal.
  }
}