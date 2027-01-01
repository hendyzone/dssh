import { useEffect, useState } from "react";
import { parsePagePanelUrl } from "../lib/pagePanel";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

/** Saved only on request, so a half-typed host is never loaded. */
export default function PagePanelSettings({ value = "", onChange }: {
  value?: string;
  onChange: (value: string | undefined) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState(false);
  useEffect(() => { setDraft(value); setError(false); }, [value]);
  return <form onSubmit={event => {
    event.preventDefault();
    const next = draft.trim();
    if (next && !parsePagePanelUrl(next)) return setError(true);
    setDraft(next);
    setError(false);
    onChange(next || undefined);
  }}>
    <fieldset>
      <legend>图解页面</legend>
      <label className="collaboration-field">图解页面地址<Input value={draft} aria-invalid={error}
        placeholder="https://team.example.invalid/ask/" onChange={event => { setDraft(event.target.value); setError(false); }}/></label>
      <Button type="submit">保存图解页面地址</Button>
      {error && <p role="alert" className="collaboration-error">请输入不含账号密码的 http:// 或 https:// 地址</p>}
    </fieldset>
  </form>;
}
