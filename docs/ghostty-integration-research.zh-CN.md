# Ghostty 集成可行性调研

> 调研日期：2026-12-15

在 Kitty Mobile 项目中，“集成 Ghostty”对应两个独立的技术方向：

1. **桌面端后端集成**：让 `kitty-bridge` 接管桌面运行的 Ghostty 会话（与 Kitty 并行或替代）。
2. **移动端渲染器集成**：在 `mobile/` 中使用 `libghostty` / `libghostty-vt` 替换或补充当前的 `WebView + xterm.js`。

---

## 方向一：桌面端后端集成（`kitty-bridge` 控制 Ghostty）

### 结论

**目前无法做到与 Kitty 对等的跨平台直接集成。** 核心卡点在于 **带 ANSI 样式的高速抓屏能力缺失** 以及 **Linux 端缺少窗口/会话级远程控制 API**。如果目标是让 Ghostty 用户在手机上使用 Kitty Mobile，最务实的方案是先为 `kitty-bridge` 增加 **tmux 后端**。

### 能力对比

参考 [`server/internal/kitty/client.go`](../server/internal/kitty/client.go) 与 [`server/internal/kitty/graphics.go`](../server/internal/kitty/graphics.go)，`kitty-bridge` 依赖 Kitty 的 Unix Domain Socket 远程控制协议；对比 Ghostty（截至 1.3+）的现状如下：

| 核心能力 | Kitty（`kitty-bridge` 现状） | Ghostty macOS（1.3+） | Ghostty Linux |
| :--- | :--- | :--- | :--- |
| 枚举窗口 / Tab / 会话 | `ls`（含 CWD、前景进程、光标与 alternate screen 状态） | AppleScript（`Ghostty.sdef`）支持查询 `windows → tabs → terminals` 及 `working directory`、`pid`、`tty` | **不支持**（D-Bus 仅通过 `org.gtk.Actions` 暴露 `new-window`、`reload-config`、`quit`、`toggle-quick-terminal`） |
| 抓取实时屏幕与 ANSI 颜色 | `get-text --ansi --cursor`（低延迟轮询） | **无高速 ANSI 抓屏接口**（AppleScript 偏基础脚本且受 TCC 权限约束，无完整 SGR/光标快照流） | **不支持** |
| 发送文本 / 按键 | `send-text` / `send-key`（支持 base64 与 bracketed paste） | AppleScript 支持 `input text` | **不支持** |
| 新建 / 关闭 / 聚焦 / 滚动 | `launch` / `close-*` / `focus-*` / `scroll-window` | AppleScript 大部分支持 | 仅支持 `new-window` |
| 主题同步 / 内联图片 | `get-colors` + `kitten` / `screenshot` | **无对等接口** | **无对等接口** |

### 可行替代路线

1. **新增 `tmux` 后端（推荐，跨 Linux / macOS）**
   - 将 `server/internal/kitty` 抽象为通用的终端后端接口（列出会话、抓屏、发送输入、窗口管理）。
   - 基于 `tmux list-panes`、`capture-pane -e -p`（保留 ANSI 转义序列）、`send-keys`、`new-window` 实现 `tmux` 驱动。
   - Ghostty、WezTerm、Alacritty、iTerm2 等终端用户只要在 `tmux` 内运行会话即可完整接入，不依赖各终端的私有远程控制协议。
2. **仅 macOS 的实验性 Ghostty AppleScript 驱动（暂不推荐作为主后端）**
   - 可实现会话列表、发送指令、新建/切换 Tab，但实时带色终端回显体验明显弱于 Kitty，且无法覆盖 Linux 用户。
   - 后续若 Ghostty 上游补齐跨平台远程控制 Socket/IPC 协议，再基于统一后端接口原生接入。

---

## 方向二：移动端渲染器集成（`libghostty` 替代 `WebView + xterm.js`）

### 结论

**技术上可行，但改造成本与现有功能迁移代价较高，需要权衡收益。**

### 现状与生态

- 当前 [`mobile/src/components/TerminalView.tsx`](../mobile/src/components/TerminalView.tsx) 使用 `react-native-webview` 内嵌 `@xterm/xterm`（打包脚本见 [`mobile/scripts/build-xterm-bundle.mjs`](../mobile/scripts/build-xterm-bundle.mjs)）。
- 移动端项目已使用 Expo SDK 58（[`mobile/package.json`](../mobile/package.json)），并已具备本地原生模块开发体系（`mobile/modules/kitty-dictation`、`mobile/modules/kitty-dev`）。
- 社区已有基于 Ghostty 核心的 React Native / Expo 原生模块方案（如 `expo-libghostty`）：
  - **iOS**：通过 `libghostty` / `GhosttyKit.xcframework` 使用 Metal GPU 渲染。
  - **Android**：通过 `libghostty-vt` + JNI + dirty-row `Canvas` 渲染。
  - 架构均为 BYOP（Bring-Your-Own-PTY），仅负责字节流解析、渲染与输入事件回调。

### 收益

- 原生 GPU / Canvas 渲染帧率更高、内存占用低于 WebView。
- VT / ANSI 解析与桌面端 Ghostty 同源，兼容性强。
- 原生 CJK IME 输入、手势选字、双指缩放与惯性滚动手感更好。

### 代价与限制

1. **现有 WebView 定制能力需要重写**
   - 终端内文件路径与 URL 识别及点按交互（[`mobile/scripts/terminal-links.mjs`](../mobile/scripts/terminal-links.mjs)）。
   - Kitty 内联图片的透明 PNG 叠层渲染（`graphics` overlay）。
2. **构建与分发约束**
   - 不支持 Web 与 Expo Go，仅限原生构建。
   - 预编译原生二进制会明显增大安装包体积（iOS `GhosttyKit.xcframework` 约数十 MB）。
3. **数据流模型适配**
   - `libghostty` 面向持续的 PTY 字节流，而 `kitty-bridge` 当前定期下发的是快照式 ANSI 文本；接入时需处理好清屏防闪烁与滚动位置保持。

---

## 建议下一步

- **若目标是支持桌面端 Ghostty 用户**：先抽象 `kitty-bridge` 终端后端接口并实现 **tmux 后端**，同时跟踪 Ghostty 上游跨平台远程控制协议进展。
- **若目标是提升手机端终端渲染性能**：可在 `mobile/modules/` 下构建一个最小化的 `libghostty` 原生视图 POC，评估流畅度提升与链接识别、内联图片叠层的迁移成本后再决定是否替换 `xterm.js`。
