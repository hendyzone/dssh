import type { ILink, ILinkProvider, Terminal } from "ghostty-web";
import { lineText } from "./taskLinks";
import { selectedPage } from "./webPages";

const marker = /\[Image #(\d+)\]/g;

export function createImageRefs(term: Pick<Terminal, "rows" | "buffer">) {
  const bindings = new Map<number, string>();
  let pending: { path: string; time: number }[] = [];
  let previous = new Set<number>();

  function visibleIds() {
    const buffer = term.buffer.active;
    // ghostty-web 的 baseY 固定为 0，getLine 却从滚动历史首行计数。
    const cursor = Math.max(0, buffer.length - term.rows) + buffer.cursorY;
    const ids = new Set<number>();
    for (let y = cursor; y >= Math.max(0, cursor - 5); y--) {
      const line = buffer.getLine(y);
      if (line) for (const match of lineText(line).matchAll(marker)) ids.add(Number(match[1]));
    }
    return ids;
  }

  return {
    enqueue(paths: string[], time = Date.now()) {
      const images = paths.filter(path => selectedPage(path)?.kind === "image");
      if (!images.length) return;
      // 排除粘贴前已显示的旧编号，允许 /clear 后重新出现的编号覆盖旧绑定。
      previous = visibleIds();
      for (const path of images) pending.push({ path, time });
    },
    afterWrite() {
      if (!pending.length) return;
      const now = Date.now();
      pending = pending.filter(item => now - item.time <= 10_000);
      if (!pending.length) return;
      const current = visibleIds();
      for (const id of [...current].sort((a, b) => a - b)) {
        if (previous.has(id)) continue;
        const item = pending.shift();
        if (!item) break;
        bindings.delete(id);
        bindings.set(id, item.path);
        if (bindings.size > 200) bindings.delete(bindings.keys().next().value!);
      }
      for (const id of current) previous.add(id);
    },
    pathFor: (id: number) => bindings.get(id),
  };
}

export type ImageRefs = ReturnType<typeof createImageRefs>;

interface LinkOptions {
  refs: () => ImageRefs | undefined;
  generation: () => number;
  onHover: (path: string | null) => void;
  onActivate: (path: string, event: MouseEvent) => void;
}

function createImageRefProvider(term: Pick<Terminal, "buffer">, options: LinkOptions): ILinkProvider {
  return {
    provideLinks(y, callback) {
      const refs = options.refs();
      const line = refs && term.buffer.active.getLine(y);
      if (!line || !refs) return callback(undefined);
      const generation = options.generation();
      const links: ILink[] = [];
      for (const match of lineText(line).matchAll(marker)) {
        const id = Number(match[1]);
        if (!refs.pathFor(id)) continue;
        const resolve = () => generation === options.generation() && options.refs()?.pathFor(id);
        links.push({
          text: match[0],
          range: { start: { x: match.index, y }, end: { x: match.index + match[0].length - 1, y } },
          hover(hovered) {
            const path = resolve();
            if (path) options.onHover(hovered ? path : null);
          },
          activate(event) {
            const path = resolve();
            if (path) options.onActivate(path, event);
          },
        });
      }
      callback(links.length ? links : undefined);
    },
  };
}

// ghostty-web 只有 register，没有 unregister。把图片编号放在路径之后的同一
// 注册位，关闭时恢复原 provider，避免重建终端或留下空扫描器。
export function configureImageRefs(
  enabled: boolean, term: Pick<Terminal, "rows" | "buffer">,
  provider: ILinkProvider, paths: ILinkProvider, options: LinkOptions,
): ImageRefs | undefined {
  if (!enabled) {
    provider.provideLinks = paths.provideLinks;
    return;
  }
  const images = createImageRefProvider(term, options);
  provider.provideLinks = (y, callback) => {
    paths.provideLinks(y, first => images.provideLinks(y, second =>
      callback(first && second ? [...first, ...second] : first ?? second)));
  };
  return createImageRefs(term);
}
