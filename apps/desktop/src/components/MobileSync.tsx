import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ScanLine } from "lucide-react";
import { AppDialog } from "./ui/app-dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

type Operation = "mobile_sync_import" | "mobile_sync_download" | "mobile_sync_upload";

export default function MobileSync({
  disabled,
  hasConnections,
  onDownloaded,
}: {
  disabled: boolean;
  hasConnections: boolean;
  onDownloaded: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [mode, setMode] = useState<"paste" | "scan">();
  const [text, setText] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) void invoke<boolean>("mobile_sync_configured").then(setConfigured).catch(() => {});
  }, [open]);

  const resetInput = () => {
    setMode(undefined);
    setText("");
    setPin("");
  };

  const close = () => {
    resetInput();
    setError("");
    setMessage("");
    setPermissionDenied(false);
    setOpen(false);
  };

  const scan = async () => {
    setError("");
    setMessage("");
    setPermissionDenied(false);
    setBusy(true);
    try {
      const scanner = await import("@tauri-apps/plugin-barcode-scanner");
      if (await scanner.requestPermissions() !== "granted") {
        setPermissionDenied(true);
        setError("请在应用设置里允许相机权限，或粘贴导入码文本。");
        return;
      }
      const result = await scanner.scan({ windowed: false, formats: [scanner.Format.QRCode] });
      setText(result.content);
      setPin("");
      setMode("scan");
    } catch {
      setError("扫码未完成，请重试或粘贴导入码文本。");
    } finally {
      setBusy(false);
    }
  };

  const runSync = async (operation: Operation) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = operation === "mobile_sync_import"
        ? await invoke<string>(operation, { text, pin })
        : await invoke<string>(operation);
      if (operation !== "mobile_sync_upload") {
        setConfigured(true);
        resetInput();
        await onDownloaded();
      }
      setMessage(result);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button type="button" variant="outline" className="mobile-add-server" disabled={disabled} onClick={() => setOpen(true)}>
        <ScanLine size={18} aria-hidden="true" /> 扫码导入
      </Button>
      {open && (
        <AppDialog title="扫码导入与同步" onClose={close} busy={busy}>
          <div className="mobile-sync-dialog">
            <h2>扫码导入与同步</h2>
            <div className="mobile-sync-actions">
              <Button type="button" variant="outline" disabled={busy} onClick={() => void scan()}>打开相机</Button>
              <Button type="button" variant="outline" disabled={busy} onClick={() => {
                resetInput();
                setMode("paste");
                setError("");
                setMessage("");
                setPermissionDenied(false);
              }}>粘贴导入码文本</Button>
            </div>
            {permissionDenied && (
              <Button type="button" variant="outline" disabled={busy} onClick={() => {
                void import("@tauri-apps/plugin-barcode-scanner").then((scanner) => scanner.openAppSettings())
                  .catch(() => setError("请手动打开系统设置，授予 dssh 相机权限。"));
              }}>打开应用设置</Button>
            )}
            {mode && (
              <form onSubmit={(event) => {
                event.preventDefault();
                void runSync("mobile_sync_import");
              }}>
                {mode === "paste" && (
                  <label>
                    导入码文本
                    <textarea value={text} rows={3} maxLength={2400} autoComplete="off"
                      onChange={(event) => setText(event.target.value)} disabled={busy} />
                  </label>
                )}
                <label>
                  6 位校验码
                  <Input type="password" value={pin} inputMode="numeric" maxLength={6} autoComplete="off"
                    onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))} disabled={busy} />
                </label>
                {hasConnections && <p>导入会用远端备份替换本机连接，并保留一份本机连接列表备份。</p>}
                <Button type="submit" disabled={busy || !text.trim() || pin.length !== 6}>导入全部连接</Button>
              </form>
            )}
            {configured && (
              <>
                <p>拉取会替换本机连接，上传会更新远端连接。</p>
                <div className="mobile-sync-actions">
                  <Button type="button" variant="outline" disabled={busy} onClick={() => void runSync("mobile_sync_download")}>拉取</Button>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => void runSync("mobile_sync_upload")}>上传</Button>
                </div>
              </>
            )}
            {busy && <p role="status">正在处理，请稍候…</p>}
            {message && <p role="status">{message}</p>}
            {error && <p className="mobile-error" role="alert">{error}</p>}
          </div>
        </AppDialog>
      )}
    </>
  );
}
