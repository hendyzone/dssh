export const mobileTerminalKeys = [
  "Esc", "Tab", "Ctrl", "Alt", "↑", "↓", "←", "→",
  "PgUp", "PgDn", "Home", "End", "|", "~", "/", "-",
] as const;

export type MobileTerminalKey = typeof mobileTerminalKeys[number];
export type ControlMode = "off" | "once" | "locked";

const cursorKeys = { "↑": "A", "↓": "B", "←": "D", "→": "C", Home: "H", End: "F" };
const pageKeys = { PgUp: "5", PgDn: "6" };

export function encodeTerminalText(text: string, ctrl: boolean, alt: boolean): string | null {
  // Ignore terminal protocol replies and multi-character IME commits.
  if (!/^[ -~]$/.test(text)) return null;
  let data = text;
  if (ctrl) {
    const key = text.toUpperCase();
    if (key === "?") data = "\x7f";
    else if (key === " ") data = "\x00";
    else if (/^[@-_]$/.test(key)) data = String.fromCharCode(key.charCodeAt(0) & 31);
    else return null;
  }
  return alt ? "\x1b" + data : data;
}

export function encodeTerminalButton(
  key: Exclude<MobileTerminalKey, "Ctrl" | "Alt">,
  ctrl: boolean,
  alt: boolean,
  applicationCursor: boolean,
): string {
  const modifier = 1 + (ctrl ? 4 : 0) + (alt ? 2 : 0);
  if (key in cursorKeys) {
    const code = cursorKeys[key as keyof typeof cursorKeys];
    return modifier > 1 ? `\x1b[1;${modifier}${code}` :
      (applicationCursor ? "\x1bO" : "\x1b[") + code;
  }
  if (key in pageKeys) {
    const code = pageKeys[key as keyof typeof pageKeys];
    return `\x1b[${code}${modifier > 1 ? `;${modifier}` : ""}~`;
  }
  if (key === "Esc" || key === "Tab") {
    return (alt ? "\x1b" : "") + (key === "Esc" ? "\x1b" : "\t");
  }
  return encodeTerminalText(key, ctrl, alt) ?? encodeTerminalText(key, false, alt) ?? key;
}
