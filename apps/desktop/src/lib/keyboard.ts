/** keyCode 229 covers WebView IME events that do not set isComposing. */
export function isComposingKey(
  event: Pick<KeyboardEvent, "isComposing" | "keyCode">,
): boolean {
  return event.isComposing || event.keyCode === 229;
}

export function isAppShortcut(event: KeyboardEvent): boolean {
  if (isComposingKey(event)) return false;
  if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Tab") return true;
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "b") {
    return true;
  }
  if (event.altKey) return false;
  return (
    (event.ctrlKey || event.metaKey) &&
    !event.shiftKey &&
    /^(w|t|[1-9])$/i.test(event.key)
  );
}

export function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    Boolean(
      target.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
      ),
    )
  );
}
