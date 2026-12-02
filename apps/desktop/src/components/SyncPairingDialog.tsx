import { useEffect, useState } from "react";
import { AppDialog } from "./ui/app-dialog";
import { Button } from "./ui/button";

export type PairingCode = { text: string; pin: string; image: string; expiresAt: number };

export default function SyncPairingDialog({
  code,
  onClose,
}: {
  code: PairingCode;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [showText, setShowText] = useState(false);

  useEffect(() => {
    const timeLeft = () => {
      if (Date.now() >= code.expiresAt) onClose();
    };
    const timer = window.setTimeout(onClose, Math.max(0, code.expiresAt - Date.now()));
    document.addEventListener("visibilitychange", timeLeft);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", timeLeft);
    };
  }, [code.expiresAt, onClose]);

  return (
    <AppDialog title="手机导入码" onClose={onClose}>
      <div className="sync-pairing-dialog">
        <h3>手机导入码</h3>
        <p>在手机连接列表点「扫码导入」，扫描后输入下方校验码。本窗口两分钟后关闭。</p>
        <img src={code.image} width={288} height={288} alt="同步配置二维码" />
        <p>6 位校验码 <strong>{code.pin}</strong></p>
        <Button variant="outline" type="button" onClick={() => {
          void navigator.clipboard?.writeText(code.text).then(
            () => setCopied(true),
            () => setShowText(true),
          );
          if (!navigator.clipboard) setShowText(true);
        }}>{copied ? "已复制导入码文本" : "复制导入码文本"}</Button>
        {showText && <textarea aria-label="导入码文本" value={code.text} readOnly rows={3} />}
      </div>
    </AppDialog>
  );
}
