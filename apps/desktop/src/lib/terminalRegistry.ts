/** Mounted terminals by pane id, for features outside a TerminalView that fill its input line. */
type Insert = (text: string) => boolean;

const terminals = new Map<string, Insert>();

export function registerTerminal(paneId: string, insert: Insert): () => void {
  terminals.set(paneId, insert);
  return () => {
    if (terminals.get(paneId) === insert) terminals.delete(paneId);
  };
}

export const insertIntoTerminal = (paneId: string, text: string): boolean =>
  terminals.get(paneId)?.(text) ?? false;
