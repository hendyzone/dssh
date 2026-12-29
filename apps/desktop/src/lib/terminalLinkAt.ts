import { sanitizeHttpUrl } from "./openExternalHttpUrl";

/** The public ghostty-web members the hit test reads. */
export interface LinkHitTerminal {
  rows: number;
  element?: HTMLElement;
  renderer?: { charWidth: number; charHeight: number };
  wasmTerm?: {
    getHyperlinkUri(row: number, col: number): string | null;
    getScrollbackHyperlinkUri(offset: number, col: number): string | null;
    getScrollbackLength(): number;
  };
  getViewportY(): number;
}

/**
 * The http(s) address of the OSC 8 hyperlink under the pointer: a link whose
 * address is hidden behind a title. ghostty-web does not report its hover, so
 * the cell is looked up at the moment of the click.
 */
export function hiddenLinkAt(term: LinkHitTerminal, event: MouseEvent): string | null {
  const { element, renderer, wasmTerm } = term;
  // ghostty-web appends the grid canvas first, then its overlay.
  const canvas = element?.querySelector("canvas");
  if (!canvas || !renderer || !wasmTerm) return null;
  const rect = canvas.getBoundingClientRect();
  const col = Math.floor((event.clientX - rect.left) / renderer.charWidth);
  const row = Math.floor((event.clientY - rect.top) / renderer.charHeight);
  if (col < 0 || row < 0 || row >= term.rows) return null;
  // Same row mapping as Terminal.processMouseMove in vendor/ghostty-web.
  const viewportY = Math.max(0, Math.floor(term.getViewportY()));
  const uri = row < viewportY
    ? wasmTerm.getScrollbackHyperlinkUri(wasmTerm.getScrollbackLength() - viewportY + row, col)
    : wasmTerm.getHyperlinkUri(row - viewportY, col);
  return uri ? sanitizeHttpUrl(uri) : null;
}
