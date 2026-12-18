const PREFIX = "52;";
const MAX_BASE64_BYTES = 1024 * 1024;
const MAX_SELECTION_BYTES = 4096;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type ScannerState = "ground" | "escape" | "osc" | "osc-escape";

function decodeBase64Utf8(value: string): string | null {
  if (!value || value.length > MAX_BASE64_BYTES) return null;
  try {
    const binary = atob(value);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * 有状态扫描远端输出中的 OSC 52 写剪贴板序列（BEL 或 ESC \ 结尾）。
 * 只读不改：调用方仍把原始数据整块写进终端。读剪贴板请求（"?"）一律忽略，
 * 超长或残缺未终止的序列有上限，不会让缓存无限增长。
 */
export function createOsc52Scanner(onClipboard: (text: string) => void) {
  let state: ScannerState = "ground";
  let prefixIndex = 0;
  let collecting = false;
  let ignored = false;
  let body = "";
  let separator = -1;

  const reset = () => {
    state = "ground";
    prefixIndex = 0;
    collecting = false;
    ignored = false;
    body = "";
    separator = -1;
  };

  const resetOsc = () => {
    state = "osc";
    prefixIndex = 0;
    collecting = false;
    ignored = false;
    body = "";
    separator = -1;
  };

  const finish = () => {
    if (!ignored && collecting) {
      const sep = body.indexOf(";");
      if (sep >= 0) {
        const selection = body.slice(0, sep);
        const data = body.slice(sep + 1);
        if (selection !== "?" && data !== "?") {
          const text = decodeBase64Utf8(data);
          if (text !== null) onClipboard(text);
        }
      }
    }
    reset();
  };

  const append = (character: string): boolean => {
    if (ignored) return false;
    if (!collecting) {
      if (character !== PREFIX[prefixIndex]) {
        ignored = true;
        body = "";
        return false;
      }
      prefixIndex++;
      if (prefixIndex === PREFIX.length) collecting = true;
      return false;
    }
    if (separator < 0) {
      if (character === ";") {
        separator = body.length;
        body += character;
        return false;
      }
      if (body.length + 1 > MAX_SELECTION_BYTES) {
        body = "";
        return true;
      }
      body += character;
      return false;
    }
    if (body.length - separator > MAX_BASE64_BYTES) {
      body = "";
      return true;
    }
    body += character;
    return false;
  };

  return {
    push(chunk: string) {
      for (const character of chunk) {
        if (state === "ground") {
          if (character === "\x1b") state = "escape";
          continue;
        }
        if (state === "escape") {
          if (character === "]") {
            state = "osc";
            prefixIndex = 0;
            collecting = false;
            ignored = false;
            body = "";
            separator = -1;
          } else if (character !== "\x1b") {
            state = "ground";
          }
          continue;
        }
        if (state === "osc-escape") {
          if (character === "\\") {
            finish();
            continue;
          }
          if (append("\x1b")) {
            reset();
            continue;
          }
          state = "osc";
        }
        if (character === "\x07") {
          finish();
          continue;
        }
        if (character === "\x1b") {
          state = "osc-escape";
          continue;
        }
        if (append(character)) reset();
      }
    },
  };
}
