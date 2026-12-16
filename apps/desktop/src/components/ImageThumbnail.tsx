import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export interface ImageHover {
  path: string;
  sessionId: string;
  x: number;
  y: number;
  cache: Map<string, string>;
}

export default function ImageThumbnail({ path, sessionId, x, y, cache }: ImageHover) {
  const [src, setSrc] = useState(() => cache.get(path));
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    const show = (url: string) => {
      if (cancelled) return;
      cache.delete(path);
      cache.set(path, url);
      if (cache.size > 20) cache.delete(cache.keys().next().value!);
      setSrc(url);
    };
    const cached = cache.get(path);
    if (cached) show(cached);
    else void invoke<string>("sftp_read_image", { sessionId, path }).then(show, reason => {
      if (!cancelled) setError(String(reason));
    });
    return () => { cancelled = true; };
  }, [cache, sessionId, path]);

  return <div role="tooltip" style={{
    position: "fixed", zIndex: 1000, pointerEvents: "none",
    left: x + 348 < window.innerWidth ? x + 12 : Math.max(4, x - 348),
    top: y + 272 < window.innerHeight ? y + 12 : Math.max(4, y - 272),
    maxWidth: 320, padding: 6, background: "var(--ui-panelAlt, #222)", color: "var(--ui-fg, white)",
    borderRadius: 8, boxShadow: "0 4px 18px #0005", overflowWrap: "anywhere",
  }}>
    {error || (src ? <img src={src} alt={path} style={{ display: "block", maxWidth: 320, maxHeight: 240 }}
      onError={() => { cache.delete(path); setError("图片无法解码"); }}/> : "正在加载图片…")}
  </div>;
}
