export interface ForegroundProcess {
  cmdline: string[];
  cwd: string;
  pid: number;
}

export interface ProgramStatus {
  app: string;
  id: string;
  kind: unknown;
  msg: string;
  progress: unknown;
  state: string;
  title: string;
}

export interface KittyWindow {
  id: number;
  title: string;
  cwd: string;
  columns: number;
  lines: number;
  pid: number;
  cmdline: string[];
  foreground_processes: ForegroundProcess[];
  program_status?: ProgramStatus[];
  is_active: boolean;
  is_focused: boolean;
  is_self: boolean;
  at_prompt: boolean;
  in_alternate_screen: boolean;
  needs_attention: boolean;
  has_activity_since_last_focus: boolean;
  last_reported_cmdline: string;
  session_name: string;
  preview_line?: string;
  status?: 'running' | 'idle';
}

export interface KittyTab {
  id: number;
  title: string;
  is_active: boolean;
  is_focused: boolean;
  layout: string;
  windows: KittyWindow[];
}

export interface KittyOSWindow {
  id: number;
  is_active: boolean;
  is_focused: boolean;
  tabs: KittyTab[];
}

export interface BackendCapabilities {
  ansi_capture: boolean;
  scrollback: boolean;
  colors: boolean;
  graphics: boolean;
  scroll: boolean;
  tabs: boolean;
  splits: boolean;
  window_title: boolean;
}

export interface KittyInstance {
  socket: string;
  name: string;
  os_windows: KittyOSWindow[];
  error?: string;
  backend?: 'kitty' | 'tmux' | 'ghostty' | string;
  capabilities?: BackendCapabilities;
}

export interface SessionsResponse {
  instances: KittyInstance[];
  timestamp: number;
}

export type RouteType = 'lan' | 'remote';

export type HomeLayoutMode = 'tabs' | 'classic';
export type SessionDisplayMode = 'list' | 'grid';
export type AppThemePreset = 'rack-cyan' | 'rack-amber' | 'rack-phosphor' | 'rack-silver';
export type SupportedLanguage = 'zh' | 'en' | 'ja' | 'ko' | 'de' | 'es';
export type AppLanguage = 'auto' | SupportedLanguage;

export interface ServerConfig {
  url: string;
  token: string;
  /** Ed25519 public key pinned by a v2 scan. Independent of profile id and token. */
  deviceId?: string;
  remoteUrls?: string[];
  /** Display-only metadata. Never used to add or authorize a route. */
  cloudflareNamed?: string[];
  localUrls?: string[];
  /** First LAN address, retained for single-address profiles. */
  localUrl?: string;
  remoteUrl?: string;
  /** Pinned connection URL in Select mode; omitted means Auto mode. */
  preferredUrl?: string;
}

export interface ServerProfile extends ServerConfig {
  id: string;
  name: string;
}

export interface ServerMetrics {
  version: string;
  uptime_sec: number;
  active_ws_clients: number;
  discovered_sockets: number;
  backends?: string[];
  timestamp: number;
}

export interface SelectedWindow {
  socket: string;
  instanceName: string;
  tabTitle: string;
  window: KittyWindow;
  backend?: 'kitty' | 'tmux' | 'ghostty' | string;
  capabilities?: BackendCapabilities;
}

export interface TerminalThemeColors {
  background?: string;
  foreground?: string;
  cursor?: string;
  selectionBackground?: string;
  selectionForeground?: string;
  activeTabBackground?: string;
  activeTabForeground?: string;
  activeBorderColor?: string;
  black?: string;
  red?: string;
  green?: string;
  yellow?: string;
  blue?: string;
  magenta?: string;
  cyan?: string;
  white?: string;
  brightBlack?: string;
  brightRed?: string;
  brightGreen?: string;
  brightYellow?: string;
  brightBlue?: string;
  brightMagenta?: string;
  brightCyan?: string;
  brightWhite?: string;
}

// Position and size in fractional Kitty cells, with a base64 PNG payload.
export interface TerminalGraphics {
  x: number;
  y: number;
  width: number;
  height: number;
  png: string;
}

export interface ScreenFrameMessage {
  type: 'screen' | 'scrollback' | 'graphics' | 'error' | 'pong';
  socket?: string;
  window_id?: number;
  can_switch?: boolean;
  image?: TerminalGraphics | null;
  ansi?: string;
  cols?: number;
  rows?: number;
  title?: string;
  cwd?: string;
  status?: 'running' | 'idle';
  at_prompt?: boolean;
  in_alternate_screen?: boolean;
  foreground_processes?: ForegroundProcess[];
  cmdline?: string[];
  program_status?: ProgramStatus[];
  colors?: TerminalThemeColors;
  error?: string;
  ts?: number;
}
