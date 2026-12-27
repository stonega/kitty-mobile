import type { SlashAgentId } from './agentDetect.ts';
import type { TranslationKey } from './i18n.ts';

export type SlashCommandCategory = 'session' | 'mode' | 'code' | 'tools' | 'custom';

export interface SlashCommandItem {
  command: string;
  category: SlashCommandCategory;
  descriptionKey?: TranslationKey;
  description?: string;
  aliases?: readonly string[];
  takesArgs?: boolean;
  custom?: boolean;
}

const AGY_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  // Session
  { command: '/new', category: 'session', descriptionKey: 'slash.desc.new' },
  { command: '/clear', category: 'session', descriptionKey: 'slash.desc.clear' },
  { command: '/compact', category: 'session', descriptionKey: 'slash.desc.compact' },
  { command: '/resume', category: 'session', descriptionKey: 'slash.desc.resume', aliases: ['/switch', '/conversation'] },
  { command: '/fork', category: 'session', description: 'Fork conversation into a new branch', aliases: ['/branch'] },
  { command: '/rewind', category: 'session', descriptionKey: 'slash.desc.rewind', aliases: ['/undo'] },
  { command: '/rename', category: 'session', description: 'Rename current conversation', takesArgs: true },
  { command: '/context', category: 'session', descriptionKey: 'slash.desc.context' },
  { command: '/copy', category: 'session', description: 'Copy recent output to clipboard' },
  { command: '/projects', category: 'session', description: 'List or switch projects' },
  { command: '/detach', category: 'session', description: 'Detach from active session' },
  { command: '/exit', category: 'session', descriptionKey: 'slash.desc.exit', aliases: ['/quit'] },

  // Mode & multi-agent
  { command: '/swarm', category: 'mode', description: 'Launch a multi-agent swarm task', takesArgs: true },
  { command: '/swarm board', category: 'mode', description: 'Inspect the active swarm board' },
  { command: '/teamwork', category: 'mode', description: 'Run a collaborative multi-agent workflow', takesArgs: true },
  { command: '/plan', category: 'mode', descriptionKey: 'slash.desc.plan' },
  { command: '/grill-me', category: 'mode', description: 'Stress-test requirements and design' },
  { command: '/goal', category: 'mode', description: 'Set or track session objective', takesArgs: true },
  { command: '/boost', category: 'mode', description: 'Boost reasoning & capacity for a task', takesArgs: true },
  { command: '/btw', category: 'mode', description: 'Ask a quick side question', takesArgs: true },
  { command: '/model', category: 'mode', descriptionKey: 'slash.desc.model' },
  { command: '/effort', category: 'mode', descriptionKey: 'slash.desc.think' },
  { command: '/thinking', category: 'mode', description: 'Toggle extended thinking mode' },
  { command: '/permissions', category: 'mode', descriptionKey: 'slash.desc.permissions' },

  // Code & workspace
  { command: '/diff', category: 'code', descriptionKey: 'slash.desc.diff' },
  { command: '/add-dir', category: 'code', descriptionKey: 'slash.desc.addDir', takesArgs: true },
  { command: '/open', category: 'code', description: 'Open a file or path', takesArgs: true },
  { command: '/artifact', category: 'code', description: 'Inspect or manage session artifacts' },

  // Tools & config
  { command: '/agents', category: 'tools', descriptionKey: 'slash.desc.agents' },
  { command: '/tasks', category: 'tools', description: 'Inspect background tasks' },
  { command: '/skills', category: 'tools', descriptionKey: 'slash.desc.skills' },
  { command: '/hooks', category: 'tools', descriptionKey: 'slash.desc.hooks' },
  { command: '/mcp', category: 'tools', descriptionKey: 'slash.desc.mcp' },
  { command: '/plugin', category: 'tools', description: 'Manage CLI plugins', aliases: ['/plugins'] },
  { command: '/schedule', category: 'tools', description: 'Schedule a delayed or recurring task', takesArgs: true },
  { command: '/learn', category: 'tools', description: 'Save an instruction or lesson' },
  { command: '/browser', category: 'tools', description: 'Run a browser automation task', takesArgs: true },
  { command: '/config', category: 'tools', descriptionKey: 'slash.desc.config', aliases: ['/settings'] },
  { command: '/usage', category: 'tools', description: 'Check usage and quota limits', aliases: ['/quota'] },
  { command: '/credits', category: 'tools', description: 'View AI credits balance' },
  { command: '/theme', category: 'tools', description: 'Switch CLI color theme' },
  { command: '/statusline', category: 'tools', description: 'Configure status line display' },
  { command: '/title', category: 'tools', description: 'Set terminal window title' },
  { command: '/keybindings', category: 'tools', description: 'View or edit keybindings' },
  { command: '/voice', category: 'tools', description: 'Toggle voice input mode' },
  { command: '/remote-control', category: 'tools', description: 'Manage remote control session' },
  { command: '/changelog', category: 'tools', description: 'Show recent release notes' },
  { command: '/feedback', category: 'tools', description: 'Send product feedback' },
  { command: '/help', category: 'tools', descriptionKey: 'slash.desc.help' },
  { command: '/logout', category: 'tools', descriptionKey: 'slash.desc.logout' },
] as const;

const CODEX_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  // Session
  { command: '/new', category: 'session', descriptionKey: 'slash.desc.new' },
  { command: '/clear', category: 'session', descriptionKey: 'slash.desc.clear' },
  { command: '/resume', category: 'session', descriptionKey: 'slash.desc.resume' },
  { command: '/fork', category: 'session', description: 'Fork thread from current state' },
  { command: '/compact', category: 'session', descriptionKey: 'slash.desc.compact' },
  { command: '/recap', category: 'session', description: 'Summarize current session progress' },
  { command: '/rename', category: 'session', description: 'Rename current thread', takesArgs: true },
  { command: '/archive', category: 'session', description: 'Archive current thread' },
  { command: '/delete', category: 'session', description: 'Delete current thread' },
  { command: '/copy', category: 'session', description: 'Copy last response to clipboard' },
  { command: '/export', category: 'session', descriptionKey: 'slash.desc.export' },
  { command: '/side', category: 'session', description: 'Start a side conversation', takesArgs: true },
  { command: '/btw', category: 'session', description: 'Ask a quick side question', takesArgs: true },
  { command: '/exit', category: 'session', descriptionKey: 'slash.desc.exit', aliases: ['/quit'] },

  // Mode & model
  { command: '/model', category: 'mode', descriptionKey: 'slash.desc.model' },
  { command: '/fast', category: 'mode', descriptionKey: 'slash.desc.fast' },
  { command: '/plan', category: 'mode', descriptionKey: 'slash.desc.plan' },
  { command: '/goal', category: 'mode', description: 'Set an active session goal', takesArgs: true },
  { command: '/persistent', category: 'mode', description: 'Toggle persistent execution mode' },
  { command: '/permissions', category: 'mode', descriptionKey: 'slash.desc.permissions', aliases: ['/approvals'] },
  { command: '/approve', category: 'mode', descriptionKey: 'slash.desc.approvals' },
  { command: '/setup-default-sandbox', category: 'mode', descriptionKey: 'slash.desc.sandbox' },
  { command: '/vim', category: 'mode', descriptionKey: 'slash.desc.vim' },
  { command: '/raw', category: 'mode', description: 'Toggle raw terminal output' },

  // Code & workspace
  { command: '/diff', category: 'code', descriptionKey: 'slash.desc.diff' },
  { command: '/review', category: 'code', descriptionKey: 'slash.desc.review' },
  { command: '/init', category: 'code', descriptionKey: 'slash.desc.init' },
  { command: '/mention', category: 'code', description: 'Attach a file path to context', takesArgs: true },
  { command: '/worktree', category: 'code', description: 'Manage Git worktrees' },
  { command: '/memories', category: 'code', descriptionKey: 'slash.desc.memory' },
  { command: '/cd', category: 'code', description: 'Change working directory', takesArgs: true },
  { command: '/pwd', category: 'code', description: 'Print current working directory' },
  { command: '/ide', category: 'code', description: 'Connect to IDE integration' },

  // Tools & config
  { command: '/status', category: 'tools', descriptionKey: 'slash.desc.status' },
  { command: '/usage', category: 'tools', description: 'Check token and rate-limit usage' },
  { command: '/mcp', category: 'tools', descriptionKey: 'slash.desc.mcp' },
  { command: '/skills', category: 'tools', descriptionKey: 'slash.desc.skills' },
  { command: '/hooks', category: 'tools', descriptionKey: 'slash.desc.hooks' },
  { command: '/agents', category: 'tools', descriptionKey: 'slash.desc.agents' },
  { command: '/subagents', category: 'tools', description: 'Inspect active subagents' },
  { command: '/plugins', category: 'tools', description: 'Manage Codex plugins' },
  { command: '/apps', category: 'tools', description: 'Manage connected apps' },
  { command: '/presets', category: 'tools', description: 'Select configuration preset' },
  { command: '/config', category: 'tools', descriptionKey: 'slash.desc.config' },
  { command: '/statusline', category: 'tools', description: 'Configure status line display' },
  { command: '/title', category: 'tools', description: 'Set terminal window title' },
  { command: '/theme', category: 'tools', description: 'Switch TUI color theme' },
  { command: '/keymap', category: 'tools', description: 'View or change keybindings' },
  { command: '/ps', category: 'tools', description: 'List running background processes' },
  { command: '/stop', category: 'tools', description: 'Stop running background jobs', aliases: ['/clean'] },
  { command: '/daemon', category: 'tools', description: 'Manage background daemon' },
  { command: '/rc', category: 'tools', description: 'Manage remote control connection' },
  { command: '/debug-config', category: 'tools', description: 'Inspect resolved configuration' },
  { command: '/experimental', category: 'tools', description: 'Toggle experimental features' },
  { command: '/voice', category: 'tools', description: 'Toggle voice input mode' },
  { command: '/feedback', category: 'tools', description: 'Send product feedback' },
  { command: '/logout', category: 'tools', descriptionKey: 'slash.desc.logout' },
] as const;

const CLAUDE_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  // Session
  { command: '/clear', category: 'session', descriptionKey: 'slash.desc.clear', aliases: ['/reset', '/new'] },
  { command: '/compact', category: 'session', descriptionKey: 'slash.desc.compact' },
  { command: '/context', category: 'session', descriptionKey: 'slash.desc.context' },
  { command: '/rewind', category: 'session', descriptionKey: 'slash.desc.rewind' },
  { command: '/resume', category: 'session', descriptionKey: 'slash.desc.resume' },
  { command: '/branch', category: 'session', description: 'Branch conversation from current point' },
  { command: '/fork', category: 'session', description: 'Fork session into a new thread' },
  { command: '/recap', category: 'session', description: 'Recap current conversation' },
  { command: '/rename', category: 'session', description: 'Rename current session', takesArgs: true },
  { command: '/export', category: 'session', descriptionKey: 'slash.desc.export' },
  { command: '/copy', category: 'session', description: 'Copy latest response to clipboard' },
  { command: '/btw', category: 'session', description: 'Ask a quick side question', takesArgs: true },
  { command: '/background', category: 'session', description: 'Move current task to background' },
  { command: '/stop', category: 'session', description: 'Stop current execution' },
  { command: '/exit', category: 'session', descriptionKey: 'slash.desc.exit' },

  // Mode & model
  { command: '/model', category: 'mode', descriptionKey: 'slash.desc.model' },
  { command: '/effort', category: 'mode', descriptionKey: 'slash.desc.think' },
  { command: '/fast', category: 'mode', descriptionKey: 'slash.desc.fast' },
  { command: '/plan', category: 'mode', descriptionKey: 'slash.desc.plan' },
  { command: '/goal', category: 'mode', description: 'Set active session goal', takesArgs: true },
  { command: '/permissions', category: 'mode', descriptionKey: 'slash.desc.permissions' },
  { command: '/sandbox', category: 'mode', descriptionKey: 'slash.desc.sandbox' },
  { command: '/autocompact', category: 'mode', description: 'Toggle automatic context compaction' },
  { command: '/output-style', category: 'mode', description: 'Configure response output style' },
  { command: '/focus', category: 'mode', description: 'Toggle focused display mode' },

  // Code & workflow
  { command: '/diff', category: 'code', descriptionKey: 'slash.desc.diff' },
  { command: '/code-review', category: 'code', descriptionKey: 'slash.desc.review', aliases: ['/review'] },
  { command: '/security-review', category: 'code', description: 'Run a security review on changes' },
  { command: '/ultrareview', category: 'code', description: 'Run deep multi-pass code review' },
  { command: '/init', category: 'code', descriptionKey: 'slash.desc.init' },
  { command: '/memory', category: 'code', descriptionKey: 'slash.desc.memory' },
  { command: '/add-dir', category: 'code', descriptionKey: 'slash.desc.addDir', takesArgs: true },
  { command: '/cd', category: 'code', description: 'Change working directory', takesArgs: true },
  { command: '/batch', category: 'code', description: 'Run parallel batch changes', takesArgs: true },
  { command: '/simplify', category: 'code', description: 'Review and simplify recent code changes' },
  { command: '/verify', category: 'code', description: 'Verify changes with tests and checks' },
  { command: '/ship', category: 'code', description: 'Commit, verify, and ship changes' },
  { command: '/run', category: 'code', description: 'Run a shell command or script', takesArgs: true },
  { command: '/subtask', category: 'code', description: 'Delegate an isolated subtask', takesArgs: true },
  { command: '/loop', category: 'code', description: 'Run a prompt on an interval', takesArgs: true },
  { command: '/schedule', category: 'code', description: 'Schedule a recurring task', takesArgs: true },

  // Tools & config
  { command: '/status', category: 'tools', descriptionKey: 'slash.desc.status' },
  { command: '/usage', category: 'tools', descriptionKey: 'slash.desc.cost', aliases: ['/cost', '/stats'] },
  { command: '/help', category: 'tools', descriptionKey: 'slash.desc.help' },
  { command: '/config', category: 'tools', descriptionKey: 'slash.desc.config' },
  { command: '/mcp', category: 'tools', descriptionKey: 'slash.desc.mcp' },
  { command: '/agents', category: 'tools', descriptionKey: 'slash.desc.agents' },
  { command: '/tasks', category: 'tools', description: 'List and manage background tasks' },
  { command: '/workflows', category: 'tools', description: 'Run or inspect workflows' },
  { command: '/hooks', category: 'tools', descriptionKey: 'slash.desc.hooks' },
  { command: '/skills', category: 'tools', descriptionKey: 'slash.desc.skills' },
  { command: '/plugin', category: 'tools', description: 'Manage Claude Code plugins' },
  { command: '/ide', category: 'tools', description: 'Manage IDE integrations' },
  { command: '/chrome', category: 'tools', description: 'Connect Chrome browser integration' },
  { command: '/remote-control', category: 'tools', description: 'Control session remotely' },
  { command: '/teleport', category: 'tools', description: 'Transfer session across environments' },
  { command: '/statusline', category: 'tools', description: 'Configure custom status line' },
  { command: '/theme', category: 'tools', description: 'Switch terminal color theme' },
  { command: '/keybindings', category: 'tools', description: 'Configure keyboard shortcuts' },
  { command: '/voice', category: 'tools', description: 'Toggle voice input' },
  { command: '/doctor', category: 'tools', descriptionKey: 'slash.desc.doctor' },
  { command: '/debug', category: 'tools', description: 'Inspect debug diagnostics and logs' },
  { command: '/insights', category: 'tools', description: 'View usage insights report' },
  { command: '/changelog', category: 'tools', description: 'View Claude Code changelog' },
  { command: '/login', category: 'tools', descriptionKey: 'slash.desc.login' },
  { command: '/logout', category: 'tools', descriptionKey: 'slash.desc.logout' },
  { command: '/feedback', category: 'tools', description: 'Send product feedback' },
  { command: '/bug', category: 'tools', descriptionKey: 'slash.desc.bug' },
  { command: '/upgrade', category: 'tools', description: 'Check for or install updates' },
] as const;

const GEMINI_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  // Session
  { command: '/clear', category: 'session', descriptionKey: 'slash.desc.clear' },
  { command: '/compress', category: 'session', descriptionKey: 'slash.desc.compact' },
  { command: '/chat', category: 'session', description: 'Save, resume, or list chat checkpoints' },
  { command: '/resume', category: 'session', descriptionKey: 'slash.desc.resume' },
  { command: '/rewind', category: 'session', descriptionKey: 'slash.desc.rewind' },
  { command: '/restore', category: 'session', description: 'Restore files from a checkpoint' },
  { command: '/export', category: 'session', descriptionKey: 'slash.desc.export' },
  { command: '/copy', category: 'session', description: 'Copy last output to clipboard' },
  { command: '/quit', category: 'session', descriptionKey: 'slash.desc.exit', aliases: ['/exit'] },

  // Mode & model
  { command: '/model', category: 'mode', descriptionKey: 'slash.desc.model' },
  { command: '/plan', category: 'mode', descriptionKey: 'slash.desc.plan' },
  { command: '/permissions', category: 'mode', descriptionKey: 'slash.desc.permissions' },
  { command: '/policies', category: 'mode', description: 'Inspect tool approval policies' },
  { command: '/vim', category: 'mode', descriptionKey: 'slash.desc.vim' },

  // Code & workspace
  { command: '/init', category: 'code', descriptionKey: 'slash.desc.init' },
  { command: '/memory', category: 'code', descriptionKey: 'slash.desc.memory' },
  { command: '/directory', category: 'code', descriptionKey: 'slash.desc.addDir', aliases: ['/dir'], takesArgs: true },
  { command: '/ide', category: 'code', description: 'Connect IDE companion' },
  { command: '/setup-github', category: 'code', description: 'Configure GitHub Actions integration' },

  // Tools & config
  { command: '/help', category: 'tools', descriptionKey: 'slash.desc.help' },
  { command: '/about', category: 'tools', description: 'Show Gemini CLI version info' },
  { command: '/stats', category: 'tools', description: 'Show session token & usage stats' },
  { command: '/settings', category: 'tools', descriptionKey: 'slash.desc.config' },
  { command: '/theme', category: 'tools', description: 'Switch CLI color theme' },
  { command: '/editor', category: 'tools', description: 'Choose preferred external editor' },
  { command: '/mcp', category: 'tools', descriptionKey: 'slash.desc.mcp' },
  { command: '/agents', category: 'tools', descriptionKey: 'slash.desc.agents' },
  { command: '/hooks', category: 'tools', descriptionKey: 'slash.desc.hooks' },
  { command: '/skills', category: 'tools', descriptionKey: 'slash.desc.skills' },
  { command: '/commands', category: 'tools', description: 'List custom slash commands' },
  { command: '/extensions', category: 'tools', description: 'Manage installed extensions' },
  { command: '/tools', category: 'tools', description: 'List available built-in tools' },
  { command: '/tasks', category: 'tools', description: 'Inspect background tasks' },
  { command: '/shells', category: 'tools', description: 'Manage background shells' },
  { command: '/shortcuts', category: 'tools', description: 'View keyboard shortcuts' },
  { command: '/footer', category: 'tools', description: 'Configure footer status bar' },
  { command: '/voice', category: 'tools', description: 'Toggle voice input' },
  { command: '/auth', category: 'tools', descriptionKey: 'slash.desc.login' },
  { command: '/docs', category: 'tools', description: 'Open Gemini CLI documentation' },
  { command: '/upgrade', category: 'tools', description: 'Upgrade Gemini CLI' },
  { command: '/bug', category: 'tools', descriptionKey: 'slash.desc.bug' },
] as const;

const OPENCODE_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  // Session
  { command: '/new', category: 'session', descriptionKey: 'slash.desc.new', aliases: ['/clear'] },
  { command: '/sessions', category: 'session', description: 'Browse and switch sessions' },
  { command: '/compact', category: 'session', descriptionKey: 'slash.desc.compact', aliases: ['/summarize'] },
  { command: '/undo', category: 'session', description: 'Undo last message and file edits' },
  { command: '/redo', category: 'session', description: 'Redo previously undone changes' },
  { command: '/export', category: 'session', descriptionKey: 'slash.desc.export' },
  { command: '/share', category: 'session', description: 'Share session link' },
  { command: '/unshare', category: 'session', description: 'Revoke shared session link' },
  { command: '/btw', category: 'session', description: 'Ask a quick side question', takesArgs: true },
  { command: '/exit', category: 'session', descriptionKey: 'slash.desc.exit' },

  // Mode & model
  { command: '/models', category: 'mode', descriptionKey: 'slash.desc.model' },
  { command: '/agents', category: 'mode', descriptionKey: 'slash.desc.agents' },
  { command: '/thinking', category: 'mode', description: 'Toggle reasoning display' },
  { command: '/details', category: 'mode', description: 'Toggle tool execution details' },

  // Code & workspace
  { command: '/init', category: 'code', descriptionKey: 'slash.desc.init' },
  { command: '/editor', category: 'code', description: 'Compose prompt in external editor' },

  // Tools & config
  { command: '/connect', category: 'tools', description: 'Connect an AI provider' },
  { command: '/themes', category: 'tools', description: 'Switch TUI color theme' },
  { command: '/settings', category: 'tools', descriptionKey: 'slash.desc.config' },
  { command: '/highlights', category: 'tools', description: 'Toggle syntax highlights' },
  { command: '/help', category: 'tools', descriptionKey: 'slash.desc.help' },
] as const;

const AIDER_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  // Session
  { command: '/clear', category: 'session', descriptionKey: 'slash.desc.clear' },
  { command: '/reset', category: 'session', description: 'Drop all files and clear chat history' },
  { command: '/tokens', category: 'session', description: 'Report chat context token usage' },
  { command: '/copy', category: 'session', description: 'Copy last assistant message' },
  { command: '/copy-context', category: 'session', description: 'Copy chat context to clipboard' },
  { command: '/exit', category: 'session', descriptionKey: 'slash.desc.exit' },
  { command: '/quit', category: 'session', descriptionKey: 'slash.desc.exit' },

  // Mode & model
  { command: '/code', category: 'mode', description: 'Switch to code editing mode' },
  { command: '/ask', category: 'mode', description: 'Ask questions without editing files' },
  { command: '/architect', category: 'mode', description: 'Use architect + editor model pair' },
  { command: '/context', category: 'mode', descriptionKey: 'slash.desc.context' },
  { command: '/chat-mode', category: 'mode', description: 'Switch active chat mode', takesArgs: true },
  { command: '/model', category: 'mode', descriptionKey: 'slash.desc.model', takesArgs: true },
  { command: '/models', category: 'mode', description: 'Search available models' },
  { command: '/editor-model', category: 'mode', description: 'Switch architect editor model', takesArgs: true },
  { command: '/weak-model', category: 'mode', description: 'Switch weak/summary model', takesArgs: true },
  { command: '/reasoning-effort', category: 'mode', descriptionKey: 'slash.desc.think', takesArgs: true },
  { command: '/think-tokens', category: 'mode', description: 'Set thinking token budget', takesArgs: true },

  // Code & git
  { command: '/add', category: 'code', description: 'Add files to the chat for editing', takesArgs: true },
  { command: '/drop', category: 'code', description: 'Remove files from the chat', takesArgs: true },
  { command: '/read-only', category: 'code', description: 'Add read-only reference files', takesArgs: true },
  { command: '/ls', category: 'code', description: 'List files in repo and chat' },
  { command: '/diff', category: 'code', descriptionKey: 'slash.desc.diff' },
  { command: '/commit', category: 'code', descriptionKey: 'slash.desc.commit' },
  { command: '/undo', category: 'code', description: 'Undo the last git commit by aider' },
  { command: '/lint', category: 'code', description: 'Lint and fix in-chat files' },
  { command: '/test', category: 'code', descriptionKey: 'slash.desc.test' },
  { command: '/run', category: 'code', description: 'Run a shell command', takesArgs: true },
  { command: '/git', category: 'code', description: 'Run a git command', takesArgs: true },
  { command: '/map', category: 'code', description: 'Print current repository map' },
  { command: '/map-refresh', category: 'code', description: 'Force refresh of repository map' },

  // Tools & config
  { command: '/help', category: 'tools', descriptionKey: 'slash.desc.help' },
  { command: '/settings', category: 'tools', descriptionKey: 'slash.desc.config' },
  { command: '/editor', category: 'tools', description: 'Open prompt in external editor' },
  { command: '/paste', category: 'tools', description: 'Paste clipboard text or image' },
  { command: '/voice', category: 'tools', description: 'Record and transcribe voice input' },
  { command: '/web', category: 'tools', description: 'Scrape a webpage into chat context', takesArgs: true },
  { command: '/load', category: 'tools', description: 'Load and execute commands from file', takesArgs: true },
  { command: '/save', category: 'tools', description: 'Save commands to reconstruct session', takesArgs: true },
  { command: '/report', category: 'tools', descriptionKey: 'slash.desc.bug' },
] as const;

const GENERIC_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  // Session
  { command: '/compact', category: 'session', descriptionKey: 'slash.desc.compact' },
  { command: '/clear', category: 'session', descriptionKey: 'slash.desc.clear' },
  { command: '/new', category: 'session', descriptionKey: 'slash.desc.new' },
  { command: '/resume', category: 'session', descriptionKey: 'slash.desc.resume' },
  { command: '/exit', category: 'session', descriptionKey: 'slash.desc.exit' },

  // Mode & model
  { command: '/plan', category: 'mode', descriptionKey: 'slash.desc.plan' },
  { command: '/model', category: 'mode', descriptionKey: 'slash.desc.model' },
  { command: '/permissions', category: 'mode', descriptionKey: 'slash.desc.permissions' },

  // Code & workspace
  { command: '/diff', category: 'code', descriptionKey: 'slash.desc.diff' },
  { command: '/review', category: 'code', descriptionKey: 'slash.desc.review' },
  { command: '/init', category: 'code', descriptionKey: 'slash.desc.init' },

  // Tools & config
  { command: '/status', category: 'tools', descriptionKey: 'slash.desc.status' },
  { command: '/help', category: 'tools', descriptionKey: 'slash.desc.help' },
  { command: '/config', category: 'tools', descriptionKey: 'slash.desc.config' },
  { command: '/mcp', category: 'tools', descriptionKey: 'slash.desc.mcp' },
  { command: '/skills', category: 'tools', descriptionKey: 'slash.desc.skills' },
] as const;

export const AGENT_SLASH_COMMANDS: Record<SlashAgentId, readonly SlashCommandItem[]> = {
  agy: AGY_SLASH_COMMANDS,
  codex: CODEX_SLASH_COMMANDS,
  claude: CLAUDE_SLASH_COMMANDS,
  gemini: GEMINI_SLASH_COMMANDS,
  opencode: OPENCODE_SLASH_COMMANDS,
  aider: AIDER_SLASH_COMMANDS,
  generic: GENERIC_SLASH_COMMANDS,
};

export const BUILTIN_SLASH_COMMANDS: readonly SlashCommandItem[] = AGENT_SLASH_COMMANDS.generic;

export function getSlashCommandsForAgent(agentId: SlashAgentId = 'generic'): readonly SlashCommandItem[] {
  return AGENT_SLASH_COMMANDS[agentId] ?? AGENT_SLASH_COMMANDS.generic;
}

export function normalizeSlashCommandInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withoutSpaces = trimmed.replace(/\s+/g, '-');
  return withoutSpaces.startsWith('/') ? withoutSpaces : `/${withoutSpaces}`;
}

export function normalizeCustomSlashCommands(raw: unknown): SlashCommandItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: SlashCommandItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Partial<SlashCommandItem>;
    if (typeof item.command !== 'string') continue;
    const cmd = normalizeSlashCommandInput(item.command);
    if (!cmd || cmd === '/' || seen.has(cmd.toLowerCase())) continue;
    seen.add(cmd.toLowerCase());
    result.push({
      command: cmd,
      category: 'custom',
      description: typeof item.description === 'string' ? item.description.trim() : '',
      custom: true,
    });
  }
  return result;
}

export function mergeSlashCommands(
  custom: readonly SlashCommandItem[],
  agentId: SlashAgentId = 'generic',
  discovered?: readonly SlashCommandItem[],
): SlashCommandItem[] {
  const seen = new Set<string>();
  const merged: SlashCommandItem[] = [];
  const append = (items?: readonly SlashCommandItem[]) => {
    if (!items) return;
    for (const item of items) {
      const key = item.command.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
  };

  append(custom);
  append(discovered);
  append(getSlashCommandsForAgent(agentId));
  return merged;
}

export function filterSlashCommands(
  items: readonly SlashCommandItem[],
  opts: {
    category?: SlashCommandCategory | 'all';
    query?: string;
    describe?: (item: SlashCommandItem) => string;
  } = {},
): SlashCommandItem[] {
  const category = opts.category ?? 'all';
  const rawQuery = (opts.query ?? '').trim().toLowerCase();
  const normalizedQuery = rawQuery.startsWith('/') ? rawQuery.slice(1) : rawQuery;

  return items.filter((item) => {
    if (category !== 'all' && item.category !== category) return false;
    if (!normalizedQuery) return true;
    if (item.command.toLowerCase().includes(normalizedQuery)) return true;
    if (item.aliases?.some((alias) => alias.toLowerCase().includes(normalizedQuery))) {
      return true;
    }
    if (item.description && item.description.toLowerCase().includes(normalizedQuery)) {
      return true;
    }
    if (opts.describe) {
      const desc = opts.describe(item).toLowerCase();
      if (desc.includes(normalizedQuery)) return true;
    }
    return false;
  });
}
