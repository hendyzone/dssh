import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openExternalHttpUrl } from "../lib/openExternalHttpUrl";
import "./MarkdownText.css";

/** 任务卡等紧凑位置用的 Markdown 渲染：默认转义原始 HTML，链接交给系统外链打开。 */
export default function MarkdownText({ text, className }: { text: string; className?: string }) {
  return <div className={`md-text${className ? ` ${className}` : ""}`}>
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
      a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer" onClick={event => {
        event.preventDefault();
        if (href) void openExternalHttpUrl(href);
      }}>{children}</a>,
    }}>{text}</ReactMarkdown>
  </div>;
}
