import type { Shortcuts } from "./lib/shortcuts";
/** 服务器条目（与后端 ServerRecord 对应，不含明文密钥） */
export interface ServerEntry {
  kind?: "local";
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  group?: string;
  authMethod: "password" | "publicKey";
  keyPath?: string;
  /** 密码/passphrase 是否已存于系统 keyring */
  hasPassword?: boolean;
  hasPassphrase?: boolean;
  /** 该服务器保存的端口转发规则 */
  forwards?: ForwardRuleDefinition[];
}

/** 服务器条目中的持久化端口转发规则 */
export interface ForwardRuleDefinition {
  id: string;
  ruleType: "local" | "remote" | "dynamic";
  localHost: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  enabled: boolean;
  autoStart: boolean;
}

export interface SessionInfo {
  /** 前端本地 id，与后端 session_id 不同（后者由 ssh_connect 返回） */
  id: string;
  server: ServerEntry;
  /** Stable remote identity prevents reconnecting to a reused tmux session ID. */
  tmux?: { id: string; created: number; name: string };
  /** Expected member worktree, checked again on each SSH attachment. */
  tmuxWorkdir?: string;
  /** Last observed directory, used only when opening a fresh non-tmux shell. */
  restoreCwd?: string;
}

/** 一个标签页：1-2 个窗格（分屏） */
export interface TabInfo {
  id: string;
  /** 当前窗口内已打开连接的分组 */
  groupId?: string;
  /** 用户自定义标签名；未设置时显示服务器名 */
  customTitle?: string;
  panes: SessionInfo[];
  /** 分屏方向；undefined = 单窗格 */
  splitDir?: "row" | "column";
  /** 当前聚焦的窗格下标 */
  activePane: number;
}

export type PluginId = "team" | "quota" | "imagePreview";

export type TeamAvatarTheme = "people" | "critters";

export interface AppSettings {
  plugins?: Partial<Record<PluginId, boolean>>;
  /** Keep office status avatars static when disabled (default enabled). */
  teamAvatarAnimation?: boolean;
  /** Adventure avatar artwork theme (default people). */
  teamAvatarTheme?: TeamAvatarTheme;
  reuseTmuxTabs?: boolean;
  /** 应用快捷键；缺省全部未设置，见 lib/shortcuts.ts */
  shortcuts?: Shortcuts;
  themeId: string;
  fontSize: number;
  fontFamily: string;
  /** 终端滚轮/触摸板滚动灵敏度倍率（0.5–2，默认 1） */
  scrollSensitivity?: number;
  /** 丢弃触摸板松手后惯性滚动的低速尾巴（默认开） */
  touchpadInertiaFilter?: boolean;
  /** 左右图标栏：每个面板的侧别、顺序与显示；缺省用注册表默认值。 */
  panelLayout?: Record<string, {side: "left" | "right"; hidden: boolean; order: number}>;
  /** 额度面板要查询的服务器 id；未设置（undefined）表示查询全部已保存的远程服务器。 */
  quotaServerIds?: string[];
  /** 「图解」面板显示的网页地址（http/https）；未设置则没有该面板。 */
  pagePanelUrl?: string;
}

/** GitHub 仓库连通性检查结果（PAT 不会返回到前端或界面回显）。 */
export interface SyncTestResult {
  repository: string;
  exists: boolean;
  private: boolean;
  fullName: string;
}
