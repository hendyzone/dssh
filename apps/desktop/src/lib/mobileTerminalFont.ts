export const MIN_MOBILE_FONT_SIZE = 8;
export const MAX_MOBILE_FONT_SIZE = 24;
const STORAGE_KEY = "dssh.mobile.terminalFontSize";

export function clampMobileFontSize(size: number): number {
  return Math.min(MAX_MOBILE_FONT_SIZE, Math.max(MIN_MOBILE_FONT_SIZE, Math.round(size)));
}

export function loadMobileFontSize(previous: number, fallback: number): number {
  let saved = previous;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored !== null && stored.trim()) saved = Number(stored);
  } catch {
    // Mobile WebView storage may be unavailable.
  }
  return clampMobileFontSize(Number.isFinite(saved) ? saved : fallback);
}

export function saveMobileFontSize(size: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(size));
  } catch {
    // Keep the new size for this run even if storage is unavailable.
  }
}
