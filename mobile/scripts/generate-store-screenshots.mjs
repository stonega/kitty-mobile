#!/usr/bin/env node
/**
 * Generate studio-grade, localized Apple App Store marketing screenshots
 * for Kitty Mobile across iPhone 6.9" (1320x2868) and iPad 13" (2064x2752).
 *
 * Uses headless Google Chrome + macOS sips (sRGB ICC profile embedding).
 * Zero npm dependencies required.
 *
 * Usage:
 *   node scripts/generate-store-screenshots.mjs
 *   bun scripts/generate-store-screenshots.mjs --locales=en-US,zh-Hant --devices=iphone,ipad
 */

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOBILE_DIR = path.resolve(__dirname, '..');
const OUTPUT_ROOT = path.join(MOBILE_DIR, 'store-assets', 'screenshots');

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
].filter(Boolean);

const CHROME_BIN = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
if (!CHROME_BIN) {
  console.error('Could not find Google Chrome / Chromium. Set CHROME_PATH and retry.');
  process.exit(1);
}

const SRGB_PROFILE = '/System/Library/ColorSync/Profiles/sRGB Profile.icc';

export const DEVICES = {
  iphone: {
    id: 'iphone',
    dir: 'iphone-6.9',
    displayType: 'APP_IPHONE_67',
    width: 1320,
    height: 2868,
    viewportW: 660,
    viewportH: 1434,
    scale: 2,
  },
  ipad: {
    id: 'ipad',
    dir: 'ipad-13',
    displayType: 'APP_IPAD_PRO_3GEN_129',
    width: 2064,
    height: 2752,
    viewportW: 1032,
    viewportH: 1376,
    scale: 2,
  },
};

export const ALL_LOCALES = ['en-US', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'de-DE', 'es-ES'];

const LOCALE_COPY = {
  'en-US': {
    fontStack: '"SF Pro Display", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif',
    slides: [
      {
        slug: '01-hero-agent',
        kicker: 'REMOTE KITTY TERMINAL',
        title: 'Your Desktop Kitty.\nAnywhere.',
        subtitle: 'Steer live builds & AI coding agents with 1-tap approvals.',
        badge1: 'LIVE STREAM',
        badge2: '1-TAP APPROVE',
      },
      {
        slug: '02-slash-commands',
        kicker: 'AI CODING WORKFLOW',
        title: 'Built for AI\nCoding Agents',
        subtitle: 'Auto-detects your active CLI with tailored slash commands.',
        badge1: '6 AGENTS',
        badge2: 'AUTO-DETECT',
      },
      {
        slug: '03-sessions-grid',
        kicker: 'MULTI-SESSION CONTROL',
        title: 'Every Session\nat a Glance',
        subtitle: 'Track builds, logs & agents in one grid. Swipe to switch.',
        badge1: 'LAN 3ms',
        badge2: 'SWIPE SWITCH',
      },
      {
        slug: '04-voice-dictation',
        kicker: '100% ON-DEVICE SPEECH',
        title: 'Speak Prompts.\nStay Offline.',
        subtitle: 'Offline speech models with live LED dot-matrix display.',
        badge1: 'ON-DEVICE',
        badge2: 'ZERO CLOUD',
      },
      {
        slug: '05-files-preview',
        kicker: 'FILES & LOCAL SITES',
        title: 'Edit Files &\nPreview Localhost',
        subtitle: 'Tap any terminal path for code, Markdown, images or web apps.',
        badge1: '50 MB UPLOAD',
        badge2: 'LIVE PREVIEW',
      },
      {
        slug: '06-power-controls',
        kicker: 'TACTILE TERMINAL RACK',
        title: 'Full-Power\nMobile Controls',
        subtitle: 'RAW mode for vim & lazygit, Auto-Enter Numpad & custom keys.',
        badge1: 'RAW KEYS',
        badge2: 'AUTO-ENTER',
      },
      {
        slug: '07-private-themes',
        kicker: 'ONE-TIME PURCHASE · NO ACCOUNT',
        title: 'Scan Once.\nYours Forever.',
        subtitle: 'LAN, Tailscale & Cloudflare failover with live Kitty theme sync.',
        badge1: 'NO SUBSCRIPTION',
        badge2: 'ZERO TRACKING',
      },
    ],
    ui: {
      approvalAsk: 'Allow running test suite & tagging release?',
      approveYes: 'Yes, allow',
      approveNo: 'Deny',
      dictationLine1: 'Refactor the WebSocket reconnect',
      dictationLine2: 'logic and add unit tests for',
      dictationLine3: 'route failover',
      sendToTerminal: 'Send to Terminal',
      onDeviceBadge: 'ON-DEVICE · EN',
      fileEdit: 'Edit',
      previewPort: 'Preview :3000',
      themeSync: 'Sync Desktop Kitty Theme',
      oneTimeNote: 'One-Time Purchase · No Subscription · Zero Tracking',
    },
  },
  'zh-Hans': {
    fontStack: '"PingFang SC", "SF Pro Display", -apple-system, BlinkMacSystemFont, sans-serif',
    slides: [
      {
        slug: '01-hero-agent',
        kicker: '远程 KITTY 桌面终端',
        title: '电脑里的 Kitty\n随身带着走',
        subtitle: '在手机上实时掌控构建与 AI 代理，一键放行审批。',
        badge1: '实时终端流',
        badge2: '一键审批',
      },
      {
        slug: '02-slash-commands',
        kicker: '专为 AI 编程打造',
        title: '智能识别代理\n专属斜杠指令',
        subtitle: '自动识别当前运行的 CLI 工具，随时调出专属指令与模板。',
        badge1: '6 大代理',
        badge2: '实时检测',
      },
      {
        slug: '03-sessions-grid',
        kicker: '多会话全景掌控',
        title: '所有终端窗口\n一眼尽收眼底',
        subtitle: '双列网格直观查看构建、日志与代理状态，滑一下秒切会话。',
        badge1: '局域网 3ms',
        badge2: '滑动切换',
      },
      {
        slug: '04-voice-dictation',
        kicker: '端侧离线语音听写',
        title: '开口下指令\n全程纯离线',
        subtitle: '按需下载离线语音模型，搭配实时点阵字幕，音频绝不上云。',
        badge1: '端侧模型',
        badge2: '零云端上传',
      },
      {
        slug: '05-files-preview',
        kicker: '文件编辑与本地预览',
        title: '浏览编辑代码\n预览本地网页',
        subtitle: '轻点终端路径即可看代码、改文本、传文件或预览本地服务。',
        badge1: '50 MB 上传',
        badge2: '开发预览',
      },
      {
        slug: '06-power-controls',
        kicker: '专业级移动操控台',
        title: 'RAW 直通按键\n自定义快捷栏',
        subtitle: '流畅操作 vim / lazygit，内置自动回车数字键盘与触觉按键。',
        badge1: 'RAW 模式',
        badge2: '自动回车',
      },
      {
        slug: '07-private-themes',
        kicker: '一次买断 · 免账号无订阅',
        title: '扫码即连\n配色自动同步',
        subtitle: '支持局域网、Tailscale 与 Cloudflare 自动切换，实时同步 Kitty 主题。',
        badge1: '无订阅制',
        badge2: '零数据追踪',
      },
    ],
    ui: {
      approvalAsk: '是否允许运行测试套件并创建发布标签？',
      approveYes: '允许执行',
      approveNo: '拒绝',
      dictationLine1: '重构 WebSocket 重连逻辑，',
      dictationLine2: '并补充多线路故障切换的',
      dictationLine3: '单元测试',
      sendToTerminal: '发送到终端',
      onDeviceBadge: '端侧离线 · 中文',
      fileEdit: '编辑',
      previewPort: '预览 :3000',
      themeSync: '跟随桌面 Kitty 主题色',
      oneTimeNote: '一次买断 · 无订阅 · 免账号 · 零追踪',
    },
  },
  'zh-Hant': {
    fontStack: '"PingFang TC", "SF Pro Display", -apple-system, BlinkMacSystemFont, sans-serif',
    slides: [
      {
        slug: '01-hero-agent',
        kicker: '遠端 KITTY 桌面終端機',
        title: '把桌面 Kitty\n裝進口袋裡',
        subtitle: '隨時掌握建置進度與 AI 編程代理，一鍵核准執行請求。',
        badge1: '即時終端串流',
        badge2: '一鍵核准',
      },
      {
        slug: '02-slash-commands',
        kicker: '專為 AI 編程打造',
        title: '自動偵測代理\n專屬斜線指令',
        subtitle: '即時辨識執行中的 CLI 工具，一鍵呼叫專屬指令與提示詞範本。',
        badge1: '6 大代理',
        badge2: '即時偵測',
      },
      {
        slug: '03-sessions-grid',
        kicker: '多工作階段全景監控',
        title: '所有終端視窗\n一眼完整掌握',
        subtitle: '雙欄網格即時檢視建置、日誌與代理狀態，滑動即可秒切視窗。',
        badge1: '區網 3ms',
        badge2: '滑動切換',
      },
      {
        slug: '04-voice-dictation',
        kicker: '100% 本機離線語音',
        title: '開口說指令\n全程純離線',
        subtitle: '可下載端側離線語音模型搭配即時 LED 點陣字幕，音訊絕不上雲。',
        badge1: '本機運算',
        badge2: '零雲端上傳',
      },
      {
        slug: '05-files-preview',
        kicker: '檔案編輯與本機預覽',
        title: '檢視編輯程式碼\n預覽本機網站',
        subtitle: '輕點終端路徑即可檢視程式碼、編輯文字、上傳檔案或預覽 localhost。',
        badge1: '50 MB 上傳',
        badge2: '即時預覽',
      },
      {
        slug: '06-power-controls',
        kicker: '硬體級行動控制台',
        title: 'RAW 直通按鍵\n自訂快捷面板',
        subtitle: '流暢操作 vim 與 lazygit，內建自動 Enter 數字鍵盤與觸感快捷列。',
        badge1: 'RAW 模式',
        badge2: '自動 Enter',
      },
      {
        slug: '07-private-themes',
        kicker: '一次買斷 · 免帳號無訂閱',
        title: '掃碼即連線\n主題同步帶著走',
        subtitle: '區網、Tailscale 與 Cloudflare 自動備援切換，即時同步 Kitty 配色。',
        badge1: '一次買斷',
        badge2: '零追蹤',
      },
    ],
    ui: {
      approvalAsk: '是否允許執行測試套件並建立發佈標籤？',
      approveYes: '允許執行',
      approveNo: '拒絕',
      dictationLine1: '重構 WebSocket 重新連線邏輯，',
      dictationLine2: '並補上多路徑自動備援的',
      dictationLine3: '單元測試',
      sendToTerminal: '傳送至終端機',
      onDeviceBadge: '本機離線 · 中文',
      fileEdit: '編輯',
      previewPort: '預覽 :3000',
      themeSync: '同步桌面 Kitty 主題色',
      oneTimeNote: '一次買斷 · 無訂閱 · 免帳號 · 零追蹤',
    },
  },
  ja: {
    fontStack: '"Hiragino Sans", "SF Pro Display", -apple-system, BlinkMacSystemFont, sans-serif',
    slides: [
      {
        slug: '01-hero-agent',
        kicker: 'リモート KITTY ターミナル',
        title: 'デスクトップのKittyを\nそのまま手元へ',
        subtitle: 'ビルド確認からAIエージェントの承認まで、ワンタップで完結。',
        badge1: 'ライブ出力',
        badge2: 'ワンタップ承認',
      },
      {
        slug: '02-slash-commands',
        kicker: 'AI コーディング最適化',
        title: 'AIエージェントを\n自動検出＆操作',
        subtitle: '稼働中のCLIを判定し、専用スラッシュコマンドを即座に表示。',
        badge1: '6種のエージェント',
        badge2: '自動検出',
      },
      {
        slug: '03-sessions-grid',
        kicker: 'マルチセッション管理',
        title: 'すべてのセッションを\n一目で把握',
        subtitle: '2列グリッドで全ペインを一覧表示。入力バーのスワイプで即切替。',
        badge1: 'LAN 3ms',
        badge2: 'スワイプ切替',
      },
      {
        slug: '04-voice-dictation',
        kicker: '完全オンデバイス音声入力',
        title: '声でプロンプト入力\nオフライン完結',
        subtitle: '端末内モデルとLEDドットマトリクス表示。音声は外部送信ゼロ。',
        badge1: '端末内処理',
        badge2: 'クラウド不要',
      },
      {
        slug: '05-files-preview',
        kicker: 'ファイル編集＆開発プレビュー',
        title: 'コード編集も\nローカル確認も',
        subtitle: '出力パスをタップしてコード閲覧・編集・画像やローカルサイト確認。',
        badge1: '50MB 送信',
        badge2: 'ライブ確認',
      },
      {
        slug: '06-power-controls',
        kicker: '本格モバイル操作盤',
        title: 'RAWキー＆テンキー\n自在なショートカット',
        subtitle: 'vim・lazygit向けRAW入力と自動Enterテンキー、カスタム配列対応。',
        badge1: 'RAW入力',
        badge2: '自動Enter',
      },
      {
        slug: '07-private-themes',
        kicker: '買い切り · アカウント不要',
        title: 'QRコード1回で接続\nテーマも完全同期',
        subtitle: 'LAN・Tailscale・Cloudflare自動切替とKitty配色シンク。サブスクなし。',
        badge1: '買い切り型',
        badge2: '追跡ゼロ',
      },
    ],
    ui: {
      approvalAsk: 'テスト実行とリリースタグ作成を許可しますか？',
      approveYes: '許可する',
      approveNo: '拒否',
      dictationLine1: 'WebSocket再接続を',
      dictationLine2: '整理して経路切替の',
      dictationLine3: '単体テストを追加',
      sendToTerminal: '端末へ送信',
      onDeviceBadge: '端末内処理 · JA',
      fileEdit: '編集',
      previewPort: 'プレビュー :3000',
      themeSync: 'デスクトップKitty配色を同期',
      oneTimeNote: '買い切り · サブスクなし · アカウント不要 · 追跡ゼロ',
    },
  },
  ko: {
    fontStack: '"Apple SD Gothic Neo", "SF Pro Display", -apple-system, BlinkMacSystemFont, sans-serif',
    slides: [
      {
        slug: '01-hero-agent',
        kicker: '원격 KITTY 데스크톱 터미널',
        title: '내 데스크톱 Kitty,\n어디서나 바로 제어',
        subtitle: '실시간 빌드 확인부터 AI 코딩 에이전트 원탭 승인까지.',
        badge1: '실시간 스트림',
        badge2: '원탭 승인',
      },
      {
        slug: '02-slash-commands',
        kicker: 'AI 코딩 워크플로우',
        title: 'AI 코딩 에이전트\n전용 슬래시 명령',
        subtitle: '실행 중인 CLI를 자동 감지해 맞춤형 슬래시 명령어를 제안합니다.',
        badge1: '6개 에이전트',
        badge2: '자동 감지',
      },
      {
        slug: '03-sessions-grid',
        kicker: '멀티 세션 컨트롤',
        title: '열린 모든 세션을\n한눈에 모니터링',
        subtitle: '2열 그리드로 빌드·로그·에이전트를 확인하고 스와이프로 전환하세요.',
        badge1: 'LAN 3ms',
        badge2: '스와이프 전환',
      },
      {
        slug: '04-voice-dictation',
        kicker: '100% 온디바이스 음성 입력',
        title: '말로 프롬프트 입력,\n완전 오프라인',
        subtitle: '기기 내 오프라인 모델과 LED 도트 매트릭스 표시. 클라우드 전송 없음.',
        badge1: '온디바이스',
        badge2: '클라우드 0',
      },
      {
        slug: '05-files-preview',
        kicker: '파일 편집 & 로컬 미리보기',
        title: '코드 편집과\n로컬 웹 미리보기',
        subtitle: '터미널 경로를 탭해 코드·마크다운·이미지 확인 및 50MB 파일 전송.',
        badge1: '50MB 업로드',
        badge2: '라이브 미리보기',
      },
      {
        slug: '06-power-controls',
        kicker: '택타일 터미널 랙',
        title: '강력한 모바일\n터미널 컨트롤',
        subtitle: 'vim·lazygit용 RAW 키 모드, 자동 Enter 숫자 패드 및 맞춤 단축키.',
        badge1: 'RAW 키 모드',
        badge2: '자동 Enter',
      },
      {
        slug: '07-private-themes',
        kicker: '1회 구매 · 구독 및 계정 없음',
        title: 'QR 한 번으로 연결,\n테마까지 자동 동기화',
        subtitle: 'LAN·Tailscale·Cloudflare 자동 전환과 데스크톱 Kitty 색상 동기화.',
        badge1: '구독 없음',
        badge2: '추적 제로',
      },
    ],
    ui: {
      approvalAsk: '테스트 스위트 실행 및 릴리스 태그 생성을 허용할까요?',
      approveYes: '허용',
      approveNo: '거부',
      dictationLine1: 'WebSocket 재연결 로직을',
      dictationLine2: '리팩터링하고 경로 자동 전환',
      dictationLine3: '단위 테스트를 추가해 줘',
      sendToTerminal: '터미널로 전송',
      onDeviceBadge: '온디바이스 · KO',
      fileEdit: '편집',
      previewPort: '미리보기 :3000',
      themeSync: '데스크톱 Kitty 테마 동기화',
      oneTimeNote: '1회 구매 · 구독 없음 · 계정 불필요 · 추적 제로',
    },
  },
  'de-DE': {
    fontStack: '"SF Pro Display", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif',
    slides: [
      {
        slug: '01-hero-agent',
        kicker: 'REMOTE KITTY TERMINAL',
        title: 'Dein Desktop-Kitty.\nImmer dabei.',
        subtitle: 'Builds prüfen & KI-Coding-Agenten mit einem Tipp freigeben.',
        badge1: 'LIVE-STREAM',
        badge2: '1-TIPP-FREIGABE',
      },
      {
        slug: '02-slash-commands',
        kicker: 'KI-CODING-WORKFLOW',
        title: 'Gemacht für KI-\nCoding-Agenten',
        subtitle: 'Erkennt dein aktives CLI automatisch mit passenden Slash-Befehlen.',
        badge1: '6 AGENTEN',
        badge2: 'AUTO-ERKENNUNG',
      },
      {
        slug: '03-sessions-grid',
        kicker: 'MULTI-SESSION-ANSICHT',
        title: 'Alle Sitzungen\nauf einen Blick',
        subtitle: 'Builds, Logs & Agenten im 2-Spalten-Raster – per Wisch wechseln.',
        badge1: 'LAN 3ms',
        badge2: 'WISCH-WECHSEL',
      },
      {
        slug: '04-voice-dictation',
        kicker: '100 % ON-DEVICE-SPRACHE',
        title: 'Prompts diktieren.\nKomplett offline.',
        subtitle: 'Lokale Offline-Modelle mit LED-Dot-Matrix – kein Cloud-Upload.',
        badge1: 'ON-DEVICE',
        badge2: 'OHNE CLOUD',
      },
      {
        slug: '05-files-preview',
        kicker: 'DATEIEN & LOKALE WEBSITES',
        title: 'Dateien editieren &\nLocalhost prüfen',
        subtitle: 'Tippe auf Pfade für Code, Markdown, Bilder oder lokale Dev-Server.',
        badge1: '50 MB UPLOAD',
        badge2: 'LIVE-VORSCHAU',
      },
      {
        slug: '06-power-controls',
        kicker: 'TAKTILE TERMINAL-LEISTE',
        title: 'Volle Kontrolle\nauf dem Handy',
        subtitle: 'RAW-Modus für vim & lazygit, Auto-Enter-Numpad & eigene Tasten.',
        badge1: 'RAW-TASTEN',
        badge2: 'AUTO-ENTER',
      },
      {
        slug: '07-private-themes',
        kicker: 'EINMALKAUF · KEIN KONTO',
        title: 'Einmal scannen.\nFür immer deins.',
        subtitle: 'LAN, Tailscale & Cloudflare-Failover plus Live-Kitty-Farbsync.',
        badge1: 'KEIN ABO',
        badge2: 'KEIN TRACKING',
      },
    ],
    ui: {
      approvalAsk: 'Tests ausführen und Release-Tag erstellen?',
      approveYes: 'Erlauben',
      approveNo: 'Ablehnen',
      dictationLine1: 'Refaktoriere die WebSocket-',
      dictationLine2: 'Wiederverbindung und ergänze',
      dictationLine3: 'Failover-Unit-Tests',
      sendToTerminal: 'Ans Terminal senden',
      onDeviceBadge: 'ON-DEVICE · DE',
      fileEdit: 'Bearbeiten',
      previewPort: 'Vorschau :3000',
      themeSync: 'Kitty-Farbschema synchronisieren',
      oneTimeNote: 'Einmalkauf · Kein Abo · Kein Konto · Kein Tracking',
    },
  },
  'es-ES': {
    fontStack: '"SF Pro Display", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif',
    slides: [
      {
        slug: '01-hero-agent',
        kicker: 'TERMINAL KITTY REMOTO',
        title: 'Tu Kitty de escritorio.\nEn cualquier lugar.',
        subtitle: 'Controla compilaciones y agentes de código con un toque.',
        badge1: 'EN VIVO',
        badge2: 'APROBAR EN 1 TOQUE',
      },
      {
        slug: '02-slash-commands',
        kicker: 'FLUJO CON AGENTES IA',
        title: 'Diseñado para\nagentes de código',
        subtitle: 'Detecta tu CLI activo al instante con comandos slash a medida.',
        badge1: '6 AGENTES',
        badge2: 'AUTO-DETECCIÓN',
      },
      {
        slug: '03-sessions-grid',
        kicker: 'CONTROL MULTISESIÓN',
        title: 'Todas tus sesiones\nde un vistazo',
        subtitle: 'Supervisa compilaciones y logs en cuadrícula. Desliza para cambiar.',
        badge1: 'LAN 3ms',
        badge2: 'CAMBIO RÁPIDO',
      },
      {
        slug: '04-voice-dictation',
        kicker: 'VOZ 100% EN EL DISPOSITIVO',
        title: 'Dicta tus prompts.\nSin conexión.',
        subtitle: 'Modelos offline en el dispositivo con pantalla LED matricial.',
        badge1: 'EN DISPOSITIVO',
        badge2: 'CERO NUBE',
      },
      {
        slug: '05-files-preview',
        kicker: 'ARCHIVOS Y SITIOS LOCALES',
        title: 'Edita archivos y\nabre tu localhost',
        subtitle: 'Toca rutas para ver o editar código, imágenes o webs locales.',
        badge1: 'SUBIDA 50 MB',
        badge2: 'VISTA PREVIA',
      },
      {
        slug: '06-power-controls',
        kicker: 'CONSOLA TÁCTIL MÓVIL',
        title: 'Control total\nen tu bolsillo',
        subtitle: 'Modo RAW para vim y lazygit, teclado numérico Auto-Enter y atajos.',
        badge1: 'TECLAS RAW',
        badge2: 'AUTO-ENTER',
      },
      {
        slug: '07-private-themes',
        kicker: 'PAGO ÚNICO · SIN CUENTA',
        title: 'Escanea una vez.\nTuyo para siempre.',
        subtitle: 'LAN, Tailscale y Cloudflare automático con temas Kitty en vivo.',
        badge1: 'SIN SUSCRIPCIÓN',
        badge2: 'CERO RASTREO',
      },
    ],
    ui: {
      approvalAsk: '¿Permitir ejecutar tests y crear etiqueta?',
      approveYes: 'Permitir',
      approveNo: 'Denegar',
      dictationLine1: 'Refactoriza la reconexión de',
      dictationLine2: 'WebSocket y añade pruebas para',
      dictationLine3: 'el cambio de ruta',
      sendToTerminal: 'Enviar al terminal',
      onDeviceBadge: 'OFFLINE · ES',
      fileEdit: 'Editar',
      previewPort: 'Vista :3000',
      themeSync: 'Sincronizar tema Kitty',
      oneTimeNote: 'Pago único · Sin suscripción · Sin cuenta · Cero rastreo',
    },
  },
};

const PIXEL_CAT_SVG = `
<svg viewBox="0 0 21 13" fill="none" xmlns="http://www.w3.org/2000/svg">
  <path shape-rendering="crispEdges" stroke="currentColor" stroke-width="1"
    d="M4 0h1 M16 0h1 M3 1h3 M15 1h3 M3 2h1 M5 2h2 M14 2h2 M17 2h1
       M3 3h1 M6 3h9 M17 3h1 M3 4h2 M7 4h7 M16 4h2 M3 5h15 M3 6h15
       M0 7h2 M3 7h3 M8 7h5 M15 7h3 M19 7h2 M3 8h3 M8 8h5 M15 8h3
       M0 9h2 M3 9h7 M11 9h7 M19 9h2 M3 10h6 M10 10h1 M12 10h6
       M4 11h13 M6 12h9"/>
</svg>`;

const ICONS = {
  clip: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`,
  mic: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
  bolt: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  globe: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`,
  image: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
  file: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
  paste: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/></svg>`,
  folder: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  keyboard: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="6" y1="9" x2="6" y2="9"/><line x1="10" y1="9" x2="10" y2="9"/><line x1="14" y1="9" x2="14" y2="9"/><line x1="18" y1="9" x2="18" y2="9"/><line x1="7" y1="15" x2="17" y2="15"/></svg>`,
};

const SLIDE_ACCENTS = [
  { glow1: 'rgba(56, 189, 248, 0.34)', glow2: 'rgba(14, 165, 233, 0.16)', pill: '#38bdf8', pillBg: 'rgba(56, 189, 248, 0.14)' },
  { glow1: 'rgba(99, 102, 241, 0.34)', glow2: 'rgba(56, 189, 248, 0.18)', pill: '#7dd3fc', pillBg: 'rgba(56, 189, 248, 0.14)' },
  { glow1: 'rgba(34, 197, 94, 0.25)', glow2: 'rgba(56, 189, 248, 0.22)', pill: '#4ade80', pillBg: 'rgba(34, 197, 94, 0.14)' },
  { glow1: 'rgba(16, 185, 129, 0.30)', glow2: 'rgba(56, 189, 248, 0.24)', pill: '#38bdf8', pillBg: 'rgba(56, 189, 248, 0.14)' },
  { glow1: 'rgba(56, 189, 248, 0.28)', glow2: 'rgba(245, 158, 11, 0.18)', pill: '#fbbf24', pillBg: 'rgba(245, 158, 11, 0.14)' },
  { glow1: 'rgba(245, 158, 11, 0.28)', glow2: 'rgba(56, 189, 248, 0.16)', pill: '#fbbf24', pillBg: 'rgba(245, 158, 11, 0.14)' },
  { glow1: 'rgba(56, 189, 248, 0.32)', glow2: 'rgba(52, 211, 153, 0.20)', pill: '#34d399', pillBg: 'rgba(52, 211, 153, 0.14)' },
];

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderStatusBar(isIpad) {
  if (isIpad) {
    return `
      <div class="sb sb-ipad">
        <div class="sb-left">9:41 &nbsp;Tue Dec 29</div>
        <div class="sb-right">
          <span class="sb-wifi">Wi-Fi</span>
          <span class="sb-batt">100% <span class="batt-pill"><span class="batt-fill"></span></span></span>
        </div>
      </div>`;
  }
  return `
    <div class="sb">
      <div class="sb-time">9:41</div>
      <div class="dynamic-island"></div>
      <div class="sb-icons">
        <span class="sig"><i></i><i></i><i></i><i></i></span>
        <span class="sb-5g">5G</span>
        <span class="batt-pill"><span class="batt-fill"></span></span>
      </div>
    </div>`;
}

function renderSlideScreen(slideIndex, ui, isIpad) {
  switch (slideIndex) {
    case 0:
      return renderScreenHeroAgent(ui, isIpad);
    case 1:
      return renderScreenSlashCommands(ui, isIpad);
    case 2:
      return renderScreenSessionsGrid(ui, isIpad);
    case 3:
      return renderScreenVoiceDictation(ui, isIpad);
    case 4:
      return renderScreenFilesPreview(ui, isIpad);
    case 5:
      return renderScreenPowerControls(ui, isIpad);
    case 6:
    default:
      return renderScreenPrivateThemes(ui, isIpad);
  }
}

function renderScreenHeroAgent(ui, isIpad) {
  return `
    <div class="app-screen">
      <div class="term-header">
        <span class="nav-btn">‹</span>
        <div class="term-title-wrap">
          <div class="term-title-row">
            <span class="pane-tag">P181</span>
            <span class="term-title">claude-code · kitty-mobile</span>
            <span class="live-pill"><span class="led green"></span>LIVE</span>
          </div>
          <div class="term-path">~/projects/kitty-mobile &nbsp;·&nbsp; main</div>
        </div>
        <span class="icon-chip">⋯</span>
      </div>
      <div class="chip-row">
        <span class="chip active">Files</span>
        <span class="chip">Links</span>
        <span class="chip">Templates</span>
        <span class="chip">History</span>
        <span class="chip">Reader</span>
        <span class="chip">Scrollback</span>
      </div>
      <div class="term-body ${isIpad ? 'term-body-ipad' : ''}">
        <div class="t-line"><span class="c-cyan">claude-code</span> <span class="c-dim">~/projects/kitty-mobile (main)</span></div>
        <div class="t-line c-muted">Task: Optimize cold start &amp; ship App Store v0.23.1</div>
        <div class="t-gap"></div>
        <div class="t-line"><span class="c-green">●</span> <span class="c-bold">Read</span> <span class="c-cyan">mobile/App.tsx</span></div>
        <div class="t-line"><span class="c-green">●</span> <span class="c-bold">Edit</span> <span class="c-cyan">mobile/src/lib/prefsStore.ts</span> <span class="c-green">+48</span> <span class="c-red">-12</span></div>
        <div class="t-line"><span class="c-green">●</span> <span class="c-bold">Edit</span> <span class="c-cyan">mobile/store.config.json</span> <span class="c-green">+112</span> <span class="c-red">-24</span></div>
        <div class="t-gap"></div>
        <div class="t-line"><span class="c-cyan">●</span> <span class="c-bold">Run</span> <span class="c-amber">bun test scripts/*.test.mjs</span></div>
        <div class="t-line c-green">  ✓ scripts/prefs-store.test.mjs &nbsp;&nbsp;&nbsp;&nbsp;(14 tests · 11ms)</div>
        <div class="t-line c-green">  ✓ scripts/store-metadata.test.mjs &nbsp;(8 tests · 9ms)</div>
        <div class="t-line c-green">  ✓ scripts/approval-prompt.test.mjs (19 tests · 14ms)</div>
        <div class="t-line c-green">  ✓ scripts/device-routes.test.mjs &nbsp;&nbsp;(16 tests · 12ms)</div>
        <div class="t-gap"></div>
        <div class="t-line"><span class="c-green-bg"> PASS </span> <span class="c-bold">142 passed, 0 failed</span> <span class="c-dim">(0.48s)</span></div>
        <div class="t-gap"></div>
        <div class="t-line c-bold">Summary:</div>
        <div class="t-line">• Cold start reduced by <span class="c-cyan">41%</span> via fast local prefs hydration</div>
        <div class="t-line">• Added iOS Dark &amp; Tinted icons + 7-locale App Store ASO</div>
        <div class="t-line">• Synced <span class="c-cyan">kitty-bridge v0.23.1</span> route failover over LAN (3ms)</div>
        <div class="t-gap"></div>
        <div class="t-line c-dim">git diff --stat  <span class="c-muted">9 files changed,</span> <span class="c-green">318 insertions(+)</span></div>
        <div class="t-line c-dim">eas metadata:lint <span class="c-green">0 errors, 0 warnings</span></div>
        <div class="t-gap"></div>
        <div class="t-line"><span class="c-amber">?</span> Run final verification &amp; tag <span class="c-cyan">v0.23.1</span>? <span class="c-dim">[Y/n]</span><span class="cursor"></span></div>
      </div>

      <!-- Contextual 1-Tap Approval Bar -->
      <div class="approval-bar">
        <div class="approval-top">
          <span class="led amber"></span>
          <span class="approval-text">${escapeHtml(ui.approvalAsk)}</span>
        </div>
        <div class="approval-actions">
          <div class="btn-approve yes">✓ ${escapeHtml(ui.approveYes)}</div>
          <div class="btn-approve no">✕ ${escapeHtml(ui.approveNo)}</div>
        </div>
      </div>

      <!-- Shortcut + Prompt Bar -->
      <div class="shortcut-strip">
        <span class="skey primary">↵ Enter</span>
        <span class="skey accent">Esc</span>
        <span class="skey">Tab</span>
        <span class="skey accent">Ctrl+C</span>
        <span class="skey">↑</span>
        <span class="skey">↓</span>
        <span class="skey">123</span>
        <span class="skey">FN ▾</span>
      </div>
      <div class="composer">
        <span class="cbtn">/</span>
        <span class="cbtn">RAW</span>
        <span class="c-input">Prompt or command...</span>
        <span class="cbtn icon">${ICONS.clip}</span>
        <span class="cbtn icon">${ICONS.mic}</span>
        <span class="csend">↑</span>
      </div>
    </div>`;
}

function renderScreenSlashCommands(ui, isIpad) {
  const agents = [
    { name: 'Claude', active: true },
    { name: 'Codex', active: false },
    { name: 'Gemini', active: false },
    { name: 'Antigravity', active: false },
    { name: 'OpenCode', active: false },
    { name: 'Aider', active: false },
  ];
  const cmds = [
    { cmd: '/diff', cat: 'CODE', desc: 'Inspect staged & unstaged workspace changes' },
    { cmd: '/review', cat: 'CODE', desc: 'Audit current branch for bugs & edge cases' },
    { cmd: '/compact', cat: 'SESSION', desc: 'Summarize context window to free tokens' },
    { cmd: '/model', cat: 'MODE', desc: 'Switch active reasoning model mid-session' },
    { cmd: '/swarm', cat: 'AGENTS', desc: 'Coordinate parallel workers on shared board' },
    { cmd: '/test', cat: 'TOOLS', desc: 'Run project tests and report failures' },
    { cmd: '/plan', cat: 'MODE', desc: 'Draft step-by-step plan before editing code' },
    { cmd: '/clear', cat: 'SESSION', desc: 'Reset conversation history for a clean task' },
  ];
  return `
    <div class="app-screen">
      <div class="term-header">
        <span class="nav-btn">‹</span>
        <div class="term-title-wrap">
          <div class="term-title-row">
            <span class="pane-tag">P181</span>
            <span class="term-title">claude · kitty-mobile</span>
            <span class="live-pill"><span class="led green"></span>LIVE</span>
          </div>
          <div class="term-path">~/projects/kitty-mobile</div>
        </div>
        <span class="icon-chip">${ICONS.bolt}</span>
      </div>
      <div class="term-body term-compact">
        <div class="t-line"><span class="c-green">✓</span> <span class="c-bold">Updated</span> <span class="c-cyan">mobile/src/lib/slashCommands.ts</span></div>
        <div class="t-line c-dim">  Detected foreground agent: claude-code (pid 48219)</div>
        <div class="t-line"><span class="c-cyan">›</span> /<span class="cursor"></span></div>
      </div>

      <!-- Slash Commands Panel -->
      <div class="slash-panel">
        <div class="slash-head">
          <div class="slash-head-left">
            <span class="led cyan"></span>
            <span class="slash-label">DETECTED AGENT</span>
            <span class="auto-badge">AUTO</span>
          </div>
          <span class="slash-all">All 36 ▸</span>
        </div>
        <div class="agent-pills">
          ${agents.map((a) => `<span class="apill ${a.active ? 'active' : ''}">${a.name}</span>`).join('')}
        </div>
        <div class="slash-list ${isIpad ? 'slash-grid-ipad' : ''}">
          ${cmds
            .map(
              (c, idx) => `
            <div class="slash-item ${idx === 0 ? 'selected' : ''}">
              <div class="slash-item-top">
                <span class="slash-cmd">${c.cmd}</span>
                <span class="slash-cat">${c.cat}</span>
              </div>
              <div class="slash-desc">${c.desc}</div>
            </div>`
            )
            .join('')}
        </div>
      </div>

      <div class="composer">
        <span class="cbtn active">/</span>
        <span class="cbtn">RAW</span>
        <span class="c-input active">/diff<span class="cursor inline"></span></span>
        <span class="cbtn icon">${ICONS.clip}</span>
        <span class="cbtn icon">${ICONS.mic}</span>
        <span class="csend">↑</span>
      </div>
    </div>`;
}

function renderScreenSessionsGrid(ui, isIpad) {
  const cards = [
    { id: 'P181', proc: 'claude', status: 'ACTIVE', tone: 'green', title: 'claude-code · kitty-mobile', snippet: 'PASS 142 passed, 0 failed (0.48s)', path: '~/projects/kitty-mobile', pane: '1/2' },
    { id: 'P182', proc: 'codex', status: 'WAIT Y/N', tone: 'amber', title: 'codex · api-gateway', snippet: 'Apply migration 042_sessions.sql?', path: '~/work/api-gateway', pane: '2/2' },
    { id: 'P183', proc: 'node', status: 'LIVE :3000', tone: 'cyan', title: 'expo start · metro', snippet: 'iOS Fast Refresh 38ms (Terminal)', path: '~/projects/kitty-mobile/mobile', pane: '' },
    { id: 'P184', proc: 'cargo', status: 'RUNNING', tone: 'green', title: 'cargo test · tiny-asr', snippet: 'test decoder::streaming ... ok', path: '~/projects/tiny-asr', pane: '' },
    { id: 'P185', proc: 'docker', status: 'IDLE', tone: 'muted', title: 'docker compose logs', snippet: 'POST /v1/stream 200 OK · 14ms', path: '~/infra/dev-stack', pane: '' },
    { id: 'P186', proc: 'git', status: 'DRAFT', tone: 'cyan', title: 'git · release-0.23.1', snippet: 'Draft: git push origin v0.23.1', path: '~/projects/kitty-mobile', pane: '' },
    { id: 'P187', proc: 'nvim', status: 'EDITING', tone: 'cyan', title: 'nvim · store.config.json', snippet: '7 locales · 0 metadata warnings', path: '~/projects/kitty-mobile', pane: '' },
    { id: 'P188', proc: 'pytest', status: 'PASSED', tone: 'green', title: 'pytest · bridge-e2e', snippet: '28 passed in 1.92s · 0 skipped', path: '~/projects/kitty-mobile', pane: '' },
    { id: 'P189', proc: 'zsh', status: 'IDLE', tone: 'muted', title: 'kitty-bridge · status', snippet: 'LAN + Tailscale active · 2 clients', path: '~/.local/bin', pane: '' },
  ];
  const visibleCards = isIpad ? cards.slice(0, 9) : cards.slice(0, 8);
  return `
    <div class="app-screen">
      <div class="home-header">
        <div class="host-block">
          <div class="host-row">
            <span class="led green"></span>
            <span class="host-name">macbook-pro.local:7777</span>
            <span class="chev">▾</span>
          </div>
          <div class="route-meta">
            <span class="route-tag lan">LAN</span>
            <span class="route-ms">3ms</span>
            <span class="meter"><i></i><i></i><i></i><i></i><i class="off"></i></span>
          </div>
        </div>
        <div class="hdr-btns">
          <span class="hbtn">↻</span>
          <span class="hbtn">⚙</span>
        </div>
      </div>

      <div class="search-row">
        <div class="search-box">⌕ &nbsp;Search title, path, or process...</div>
        <span class="filter-btn">Filter</span>
        <span class="view-btn active">⊞</span>
        <span class="view-btn">☰</span>
      </div>

      <div class="tab-strip">
        <span class="os-tab active">● Window 1 <span class="tab-cnt">${visibleCards.length}</span></span>
        <span class="os-tab">Window 2 <span class="tab-cnt">3</span></span>
        <span class="os-add">+</span>
      </div>

      <div class="sessions-grid ${isIpad ? 'cols-3' : 'cols-2'}">
        ${visibleCards
          .map(
            (c) => `
          <div class="scard ${c.tone === 'amber' ? 'warn' : ''}">
            <div class="scard-top">
              <span class="proc-pill ${c.tone}"><span class="led ${c.tone}"></span>${c.proc}</span>
              <span class="scard-status ${c.tone}">${c.status}</span>
            </div>
            <div class="scard-title">${c.title}</div>
            <div class="scard-snip">${c.snippet}</div>
            <div class="scard-foot">
              <span class="scard-path">${c.path}</span>
              ${c.pane ? `<span class="pane-badge">${c.pane}</span>` : `<span class="pane-id">${c.id}</span>`}
            </div>
          </div>`
          )
          .join('')}
      </div>

      <div class="swipe-hint-bar">
        <span>◂</span>
        <span class="swipe-dots"><i></i><i class="active"></i><i></i><i></i></span>
        <span>Swipe bar to switch sessions</span>
        <span>▸</span>
      </div>
    </div>`;
}

function renderScreenVoiceDictation(ui, isIpad) {
  const waveHeights = [
    10, 14, 22, 30, 18, 26, 44, 58, 36, 50, 68, 82, 62, 48, 72, 92, 76, 54,
    64, 86, 98, 74, 58, 84, 66, 46, 72, 90, 68, 52, 60, 42, 34, 48, 28, 22,
    18, 26, 16, 12,
  ];
  return `
    <div class="app-screen dictation-screen">
      <div class="dict-top">
        <span class="dict-close">✕</span>
        <div class="dict-status">
          <span class="led green"></span>
          <span class="dict-timer">00:12</span>
        </div>
        <span class="dict-lang">${escapeHtml(ui.onDeviceBadge)}</span>
      </div>

      <div class="matrix-bezel">
        <div class="matrix-glass">
          <div class="matrix-grid-bg"></div>
          <div class="matrix-text ${isIpad ? 'matrix-ipad' : ''}">
            <span>${escapeHtml(ui.dictationLine1)}</span><br/>
            <span>${escapeHtml(ui.dictationLine2)}</span><br/>
            <span class="partial">${escapeHtml(ui.dictationLine3)}</span><span class="matrix-caret"></span>
          </div>
        </div>
      </div>

      <div class="wave-rack">
        <div class="wave-bars">
          ${waveHeights
            .map((h, i) => `<span class="wbar" style="height:${Math.round(h * (isIpad ? 0.85 : 0.72))}px;opacity:${(0.32 + (i / waveHeights.length) * 0.68).toFixed(2)}"></span>`)
            .join('')}
        </div>
        <div class="dict-sub">TinyASR Offline Engine · 0 bytes sent to cloud</div>
      </div>

      <div class="dict-cta">
        <div class="dict-send-btn">
          <span>↑</span>
          <span>${escapeHtml(ui.sendToTerminal)}</span>
        </div>
      </div>
    </div>`;
}

function renderScreenFilesPreview(ui, isIpad) {
  return `
    <div class="app-screen">
      <div class="term-header">
        <span class="nav-btn">‹</span>
        <div class="term-title-wrap">
          <div class="term-title-row">
            <span class="term-title">deviceRoutes.ts</span>
            <span class="preview-chip">${ICONS.globe} ${escapeHtml(ui.previewPort)}</span>
          </div>
          <div class="term-path">~/projects/kitty-mobile/mobile/src/lib</div>
        </div>
        <span class="edit-pill">${escapeHtml(ui.fileEdit)}</span>
      </div>

      <div class="file-workspace ${isIpad ? 'split' : ''}">
        ${
          isIpad
            ? `<div class="file-sidebar">
                <div class="fs-hdr">WORKSPACE FILES</div>
                <div class="fs-row">${ICONS.folder} mobile/src/lib</div>
                <div class="fs-row indent active">${ICONS.file} deviceRoutes.ts</div>
                <div class="fs-row indent">${ICONS.file} slashCommands.ts</div>
                <div class="fs-row indent">${ICONS.file} prefsStore.ts</div>
                <div class="fs-row indent">${ICONS.file} appTheme.ts</div>
                <div class="fs-row">${ICONS.folder} mobile/assets</div>
                <div class="fs-row indent">${ICONS.image} icon.png</div>
                <div class="fs-row">${ICONS.file} README.md</div>
              </div>`
            : `<div class="file-crumb">
                <span>mobile</span> <span>/</span> <span>src</span> <span>/</span> <span>lib</span> <span>/</span> <span class="c-cyan">deviceRoutes.ts</span>
              </div>`
        }
        <div class="code-viewer">
          <div class="code-line"><span class="ln">18</span><span class="kw">export function</span> <span class="fn">rankRoutes</span>(profile: <span class="ty">ServerProfile</span>) {</div>
          <div class="code-line"><span class="ln">19</span>  <span class="kw">const</span> lan = profile.localUrls ?? [];</div>
          <div class="code-line"><span class="ln">20</span>  <span class="kw">const</span> remote = profile.remoteUrls ?? [];</div>
          <div class="code-line hl"><span class="ln">21</span>  <span class="kw">return</span> [...lan, ...remote].<span class="fn">filter</span>(<span class="fn">isReachable</span>);</div>
          <div class="code-line"><span class="ln">22</span>}</div>
          <div class="code-line"><span class="ln">23</span></div>
          <div class="code-line"><span class="ln">24</span><span class="kw">export async function</span> <span class="fn">failoverRoute</span>(cfg) {</div>
          <div class="code-line"><span class="ln">25</span>  <span class="kw">for</span> (<span class="kw">const</span> url <span class="kw">of</span> <span class="fn">rankRoutes</span>(cfg)) {</div>
          <div class="code-line"><span class="ln">26</span>    <span class="kw">if</span> (<span class="kw">await</span> <span class="fn">probeHealth</span>(url, <span class="num">1200</span>)) <span class="kw">return</span> url;</div>
          <div class="code-line"><span class="ln">27</span>  }</div>
          <div class="code-line"><span class="ln">28</span>}</div>
        </div>
      </div>

      <!-- Floating Attachment & Inline Image Card -->
      <div class="attach-strip">
        <div class="attach-card">
          <div class="attach-thumb">
            <div class="mini-cat">${PIXEL_CAT_SVG}</div>
          </div>
          <div class="attach-info">
            <div class="attach-name">screenshot-ui-diff.png</div>
            <div class="attach-meta">1.4 MB · kitten icat &amp; path injection</div>
          </div>
          <span class="attach-badge">50 MB MAX</span>
        </div>
        <div class="attach-actions">
          <span class="abtn">${ICONS.image} Photo</span>
          <span class="abtn">${ICONS.file} File</span>
          <span class="abtn active">${ICONS.paste} Paste</span>
          <span class="abtn">${ICONS.globe} Localhost</span>
        </div>
      </div>
    </div>`;
}

function renderScreenPowerControls(ui, isIpad) {
  const numpad = ['7', '8', '9', '⌫', '4', '5', '6', '↑', '1', '2', '3', '↓', '0', '.', 'Tab', '↵'];
  return `
    <div class="app-screen">
      <div class="term-header">
        <span class="nav-btn">‹</span>
        <div class="term-title-wrap">
          <div class="term-title-row">
            <span class="pane-tag">P186</span>
            <span class="term-title">lazygit · kitty-mobile</span>
            <span class="raw-badge">RAW</span>
          </div>
          <div class="term-path">~/projects/kitty-mobile</div>
        </div>
        <span class="icon-chip">${ICONS.keyboard}</span>
      </div>

      <div class="tui-box">
        <div class="tui-pane active">
          <div class="tui-title">[2] Files — main ↑1</div>
          <div class="tui-row sel"><span class="c-green">M</span> mobile/store.config.json</div>
          <div class="tui-row"><span class="c-green">M</span> mobile/app.json</div>
          <div class="tui-row"><span class="c-cyan">A</span> mobile/assets/icon-dark.png</div>
          <div class="tui-row"><span class="c-cyan">A</span> mobile/assets/icon-tinted.png</div>
        </div>
        <div class="tui-pane">
          <div class="tui-title">Patch Preview</div>
          <div class="tui-row c-green">+ "dark": "./assets/icon-dark.png"</div>
          <div class="tui-row c-green">+ "tinted": "./assets/icon-tinted.png"</div>
          <div class="tui-row c-dim">  "usesNonExemptEncryption": false</div>
        </div>
      </div>

      <!-- Tactile Shortcut Bar -->
      <div class="shortcut-strip">
        <span class="skey accent">Esc</span>
        <span class="skey">Tab</span>
        <span class="skey accent">Ctrl+C</span>
        <span class="skey">Ctrl+D</span>
        <span class="skey">←</span>
        <span class="skey">→</span>
        <span class="skey primary">123</span>
      </div>

      <!-- Inline 4x4 Numpad with Auto-Enter -->
      <div class="numpad-rack">
        <div class="numpad-head">
          <span class="np-title">NUMPAD · TACTILE</span>
          <span class="np-auto"><span class="led green"></span>Auto ↵ ON</span>
        </div>
        <div class="numpad-grid">
          ${numpad
            .map(
              (k) => `<div class="nkey ${k === '↵' ? 'enter' : k === '⌫' ? 'del' : ''}">${k}</div>`
            )
            .join('')}
        </div>
      </div>
    </div>`;
}

function renderScreenPrivateThemes(ui, isIpad) {
  const themes = [
    { name: 'Rack Cyan', code: 'RACK-CY', bg: '#0e1116', accent: '#38bdf8', active: true },
    { name: 'Rack Amber', code: 'RACK-AM', bg: '#121110', accent: '#f59e0b', active: false },
    { name: 'Phosphor', code: 'RACK-PH', bg: '#0b100d', accent: '#34d399', active: false },
    { name: 'Rack Silver', code: 'RACK-AL', bg: '#e5e7eb', accent: '#ea580c', light: true, active: false },
  ];
  return `
    <div class="app-screen">
      <div class="term-header">
        <span class="nav-btn">‹</span>
        <div class="term-title-wrap">
          <div class="term-title-row">
            <span class="term-title">Servers &amp; Appearance</span>
          </div>
          <div class="term-path">Auto Route Failover · Encrypted Keychain</div>
        </div>
        <span class="icon-chip">+</span>
      </div>

      <div class="settings-section">
        <div class="sec-label">SAVED COMPUTERS (2)</div>
        <div class="srv-card active">
          <div class="srv-top">
            <div class="srv-name"><span class="led green"></span> MacBook Pro M4</div>
            <span class="srv-badge">IN USE · AUTO</span>
          </div>
          <div class="route-list">
            <div class="r-row active"><span class="route-tag lan">LAN</span> 192.168.1.24:7777 <span class="r-lat">3ms</span></div>
            <div class="r-row"><span class="route-tag ts">TAILSCALE</span> https://mbp.tail.ts.net <span class="r-lat">Standby</span></div>
            <div class="r-row"><span class="route-tag cf">CLOUDFLARE</span> https://kitty.dev.io <span class="r-lat">Standby</span></div>
          </div>
        </div>

        <div class="srv-card">
          <div class="srv-top">
            <div class="srv-name"><span class="led cyan"></span> Linux Workstation</div>
            <span class="srv-badge muted">HEADSCALE</span>
          </div>
          <div class="r-row"><span class="route-tag ts">WIREGUARD</span> 100.64.0.18:7777 <span class="r-lat">14ms</span></div>
        </div>
      </div>

      <div class="settings-section">
        <div class="sec-row">
          <span class="sec-label">${escapeHtml(ui.themeSync)}</span>
          <span class="toggle-on"><i></i></span>
        </div>
        <div class="theme-grid">
          ${themes
            .map(
              (th) => `
            <div class="tcard ${th.active ? 'active' : ''}" style="background:${th.bg};color:${th.light ? '#141920' : '#e6edf3'}">
              <div class="tcard-dot" style="background:${th.accent}"></div>
              <div class="tcard-name">${th.name}</div>
              <div class="tcard-code">${th.code}</div>
            </div>`
            )
            .join('')}
        </div>
      </div>

      <div class="trust-banner">
        <div class="trust-cat">${PIXEL_CAT_SVG}</div>
        <div class="trust-text">${escapeHtml(ui.oneTimeNote)}</div>
      </div>
    </div>`;
}

function buildSlideHtml({ locale, device, slideIndex }) {
  const loc = LOCALE_COPY[locale];
  const slide = loc.slides[slideIndex];
  const accent = SLIDE_ACCENTS[slideIndex];
  const isIpad = device.id === 'ipad';
  const titleLines = slide.title.split('\n').map(escapeHtml).join('<br/>');

  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${device.viewportW}px;
    height: ${device.viewportH}px;
    overflow: hidden;
    background: #060a11;
    color: #f8fafc;
    font-family: ${loc.fontStack};
    -webkit-font-smoothing: antialiased;
  }
  .canvas {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: ${isIpad ? '56px 56px 0' : '64px 38px 0'};
    background:
      radial-gradient(ellipse 85% 46% at 50% 0%, ${accent.glow1}, transparent 70%),
      radial-gradient(ellipse 75% 42% at 50% 96%, ${accent.glow2}, transparent 72%),
      linear-gradient(180deg, #0b1220 0%, #070b12 46%, #05080f 100%);
  }
  /* Subtle precision rack background grid */
  .canvas::before {
    content: "";
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(rgba(148, 163, 184, 0.045) 1px, transparent 1px),
      linear-gradient(90deg, rgba(148, 163, 184, 0.045) 1px, transparent 1px);
    background-size: 36px 36px;
    mask-image: linear-gradient(180deg, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.18) 55%, rgba(0,0,0,0.5) 100%);
    pointer-events: none;
  }

  .header {
    position: relative;
    z-index: 2;
    text-align: center;
    max-width: ${isIpad ? '860px' : '584px'};
    margin-bottom: ${isIpad ? '32px' : '30px'};
  }
  .kicker-row {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 7px 14px;
    border-radius: 999px;
    background: ${accent.pillBg};
    border: 1px solid rgba(125, 211, 252, 0.28);
    margin-bottom: 18px;
  }
  .kicker-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: ${accent.pill};
    box-shadow: 0 0 10px ${accent.pill};
  }
  .kicker {
    font-size: ${isIpad ? '15px' : '13px'};
    font-weight: 700;
    letter-spacing: 0.12em;
    color: ${accent.pill};
  }
  h1 {
    font-size: ${isIpad ? '66px' : '56px'};
    line-height: 1.07;
    font-weight: 800;
    letter-spacing: -0.025em;
    color: #ffffff;
    text-shadow: 0 6px 28px rgba(0, 0, 0, 0.45);
    margin-bottom: 16px;
  }
  .subtitle {
    font-size: ${isIpad ? '24px' : '21px'};
    line-height: 1.38;
    font-weight: 500;
    color: #b4c3d6;
    max-width: ${isIpad ? '760px' : '540px'};
    margin: 0 auto 18px;
  }
  .badges {
    display: inline-flex;
    gap: 10px;
  }
  .hpill {
    font-family: "SF Mono", Menlo, monospace;
    font-size: ${isIpad ? '13px' : '12px'};
    font-weight: 700;
    letter-spacing: 0.06em;
    padding: 6px 12px;
    border-radius: 8px;
    color: #e2ecf7;
    background: rgba(21, 28, 40, 0.86);
    border: 1px solid rgba(148, 163, 184, 0.22);
  }

  /* Hardware Device Frame */
  .device-wrap {
    position: relative;
    z-index: 2;
    flex: 1;
    width: 100%;
    display: flex;
    justify-content: center;
    align-items: flex-start;
  }
  .device {
    position: relative;
    width: ${isIpad ? '844px' : '528px'};
    height: ${isIpad ? '1000px' : '1064px'};
    border-radius: ${isIpad ? '44px 44px 0 0' : '64px 64px 0 0'};
    padding: ${isIpad ? '18px 18px 0' : '15px 15px 0'};
    background: linear-gradient(145deg, #4b5869 0%, #202733 28%, #141922 72%, #3b4757 100%);
    box-shadow:
      0 -12px 60px ${accent.glow1},
      0 30px 90px rgba(0, 0, 0, 0.85),
      inset 0 1.5px 1px rgba(255, 255, 255, 0.35);
  }
  .device-inner {
    width: 100%;
    height: 100%;
    border-radius: ${isIpad ? '30px 30px 0 0' : '51px 51px 0 0'};
    background: #0b0e14;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    border: 1px solid rgba(255, 255, 255, 0.08);
  }

  /* iOS / iPadOS Status Bar */
  .sb {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 26px 10px;
    background: #0e1116;
    font-size: 14px;
    font-weight: 700;
    color: #f1f5f9;
  }
  .sb-ipad { padding: 10px 22px 8px; font-size: 13px; }
  .sb-right { display: flex; align-items: center; gap: 10px; }
  .dynamic-island {
    width: 112px;
    height: 30px;
    border-radius: 999px;
    background: #000000;
    border: 1px solid rgba(255, 255, 255, 0.06);
  }
  .sb-icons { display: flex; align-items: center; gap: 6px; font-size: 12px; }
  .sig { display: inline-flex; align-items: flex-end; gap: 2px; height: 10px; }
  .sig i { width: 2.5px; background: #f1f5f9; border-radius: 1px; }
  .sig i:nth-child(1) { height: 4px; }
  .sig i:nth-child(2) { height: 6px; }
  .sig i:nth-child(3) { height: 8px; }
  .sig i:nth-child(4) { height: 10px; }
  .batt-pill {
    display: inline-block;
    width: 24px;
    height: 11px;
    border: 1.5px solid rgba(241, 245, 249, 0.65);
    border-radius: 3.5px;
    padding: 1.5px;
    vertical-align: middle;
  }
  .batt-fill {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 1.5px;
    background: #22c55e;
  }

  /* Shared App UI (Kitty Mobile Rack Cyan Palette) */
  .app-screen {
    flex: 1;
    display: flex;
    flex-direction: column;
    background: #0e1116;
    color: #e6edf3;
    padding: ${isIpad ? '10px 18px 22px' : '6px 14px 24px'};
    gap: ${isIpad ? '12px' : '10px'};
  }
  .home-indicator {
    width: ${isIpad ? '220px' : '148px'};
    height: 5px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.24);
    margin: 0 auto 10px;
  }
  .cbtn.icon { display: inline-flex; align-items: center; justify-content: center; padding: 7px 8px; }
  .preview-chip, .fs-row, .abtn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; }
  .fs-row { justify-content: flex-start; }
  .led {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .led.green { background: #22c55e; box-shadow: 0 0 8px #22c55e; }
  .led.amber { background: #f59e0b; box-shadow: 0 0 8px #f59e0b; }
  .led.cyan { background: #38bdf8; box-shadow: 0 0 8px #38bdf8; }
  .led.muted { background: #64748b; }

  .term-header {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    background: #151a21;
    border: 1px solid #26303d;
    border-radius: 12px;
  }
  .nav-btn, .icon-chip {
    width: 30px;
    height: 30px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    background: #1d242d;
    border: 1px solid #2b3440;
    color: #cbd5e1;
    font-size: 17px;
    font-weight: 700;
  }
  .term-title-wrap { flex: 1; min-width: 0; }
  .term-title-row { display: flex; align-items: center; gap: 7px; }
  .pane-tag {
    font-family: Menlo, monospace;
    font-size: 11px;
    font-weight: 700;
    color: #8894a2;
    background: #0a0d11;
    padding: 2px 6px;
    border-radius: 5px;
    border: 1px solid #222a34;
  }
  .term-title { font-size: 14px; font-weight: 700; color: #f1f5f9; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .term-path { font-family: Menlo, monospace; font-size: 11px; color: #8894a2; margin-top: 2px; }
  .live-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: Menlo, monospace;
    font-size: 10px;
    font-weight: 700;
    color: #4ade80;
    background: rgba(34, 197, 94, 0.14);
    border: 1px solid rgba(34, 197, 94, 0.35);
    padding: 2px 7px;
    border-radius: 999px;
  }
  .raw-badge {
    font-family: Menlo, monospace;
    font-size: 10px;
    font-weight: 800;
    color: #160e02;
    background: #f59e0b;
    padding: 2px 7px;
    border-radius: 5px;
  }
  .preview-chip {
    font-size: 11px;
    font-weight: 700;
    color: #38bdf8;
    background: rgba(56, 189, 248, 0.14);
    border: 1px solid rgba(56, 189, 248, 0.35);
    padding: 2px 8px;
    border-radius: 6px;
  }
  .edit-pill {
    font-size: 12px;
    font-weight: 700;
    color: #04121b;
    background: #38bdf8;
    padding: 6px 12px;
    border-radius: 8px;
  }

  .chip-row { display: flex; gap: 6px; overflow: hidden; }
  .chip {
    font-size: 12px;
    font-weight: 600;
    color: #94a3b8;
    background: #151a21;
    border: 1px solid #26303d;
    padding: 6px 10px;
    border-radius: 8px;
    white-space: nowrap;
  }
  .chip.active { color: #38bdf8; border-color: rgba(56, 189, 248, 0.45); background: rgba(56, 189, 248, 0.1); }

  .term-body {
    flex: 1;
    background: #090c11;
    border: 1px solid #222a34;
    border-radius: 12px;
    padding: 14px 14px;
    font-family: "SF Mono", Menlo, monospace;
    font-size: ${isIpad ? '14px' : '12.2px'};
    line-height: 1.62;
    color: #d7e2ee;
    overflow: hidden;
  }
  .term-compact { flex: 0 0 auto; padding: 12px 14px; }
  .t-gap { height: 8px; }
  .c-cyan { color: #38bdf8; }
  .c-green { color: #4ade80; }
  .c-amber { color: #fbbf24; }
  .c-red { color: #f87171; }
  .c-muted { color: #94a3b8; }
  .c-dim { color: #64748b; }
  .c-bold { font-weight: 700; color: #ffffff; }
  .c-green-bg { background: #16a34a; color: #ffffff; font-weight: 800; padding: 1px 6px; border-radius: 4px; font-size: 11px; }
  .cursor {
    display: inline-block;
    width: 7px;
    height: 14px;
    background: #38bdf8;
    vertical-align: -2px;
    margin-left: 3px;
  }
  .cursor.inline { height: 13px; width: 2px; }

  /* Approval Bar */
  .approval-bar {
    background: linear-gradient(180deg, #1b222e 0%, #151b24 100%);
    border: 1.5px solid rgba(56, 189, 248, 0.48);
    border-radius: 14px;
    padding: 12px;
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.45);
  }
  .approval-top { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  .approval-text { font-size: 13px; font-weight: 700; color: #f8fafc; }
  .approval-actions { display: flex; gap: 10px; }
  .btn-approve {
    flex: 1;
    text-align: center;
    padding: 10px 12px;
    border-radius: 10px;
    font-size: 13.5px;
    font-weight: 800;
  }
  .btn-approve.yes { background: #22c55e; color: #052e16; }
  .btn-approve.no { background: #232b36; color: #f87171; border: 1px solid rgba(248, 113, 113, 0.35); }

  /* Shortcut Strip & Composer */
  .shortcut-strip { display: flex; gap: 6px; }
  .skey {
    flex: 1;
    text-align: center;
    font-family: "SF Mono", Menlo, monospace;
    font-size: 11px;
    font-weight: 700;
    padding: 8px 4px;
    border-radius: 8px;
    background: #1a212b;
    border: 1px solid #2b3440;
    border-top-color: rgba(255, 255, 255, 0.14);
    color: #dbe4ef;
    white-space: nowrap;
  }
  .skey.primary { background: rgba(56, 189, 248, 0.16); color: #38bdf8; border-color: rgba(56, 189, 248, 0.4); }
  .skey.accent { color: #fbbf24; border-color: rgba(245, 158, 11, 0.35); }

  .composer {
    display: flex;
    align-items: center;
    gap: 6px;
    background: #151a21;
    border: 1px solid #2b3440;
    border-radius: 14px;
    padding: 7px 8px;
  }
  .cbtn {
    padding: 7px 9px;
    border-radius: 8px;
    background: #1d242d;
    border: 1px solid #2b3440;
    color: #cbd5e1;
    font-family: Menlo, monospace;
    font-size: 11.5px;
    font-weight: 700;
  }
  .cbtn.active { background: #38bdf8; color: #04121b; border-color: #38bdf8; }
  .c-input { flex: 1; font-size: 13px; color: #64748b; padding: 0 6px; }
  .c-input.active { color: #f8fafc; font-family: Menlo, monospace; }
  .csend {
    width: 32px;
    height: 32px;
    border-radius: 10px;
    background: #38bdf8;
    color: #04121b;
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 900;
    font-size: 16px;
  }

  /* Slide 2: Slash Commands Panel */
  .slash-panel {
    flex: 1;
    background: #141921;
    border: 1px solid #2a3442;
    border-radius: 14px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .slash-head { display: flex; justify-content: space-between; align-items: center; }
  .slash-head-left { display: flex; align-items: center; gap: 7px; }
  .slash-label { font-family: Menlo, monospace; font-size: 11px; font-weight: 800; letter-spacing: 0.08em; color: #94a3b8; }
  .auto-badge { font-family: Menlo, monospace; font-size: 10px; font-weight: 800; color: #38bdf8; background: rgba(56, 189, 248, 0.14); padding: 2px 6px; border-radius: 5px; }
  .slash-all { font-size: 12px; font-weight: 700; color: #38bdf8; }
  .agent-pills { display: flex; gap: 6px; flex-wrap: wrap; }
  .apill {
    font-size: 12px;
    font-weight: 700;
    padding: 5px 10px;
    border-radius: 999px;
    background: #1d242d;
    border: 1px solid #2b3440;
    color: #94a3b8;
  }
  .apill.active { background: #38bdf8; color: #04121b; border-color: #38bdf8; }
  .slash-list { display: flex; flex-direction: column; gap: 7px; flex: 1; }
  .slash-grid-ipad { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .slash-item {
    background: #0d1117;
    border: 1px solid #222a34;
    border-radius: 10px;
    padding: 10px 12px;
  }
  .slash-item.selected { border-color: #38bdf8; background: rgba(56, 189, 248, 0.08); }
  .slash-item-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 3px; }
  .slash-cmd { font-family: Menlo, monospace; font-size: 14px; font-weight: 800; color: #38bdf8; }
  .slash-cat { font-family: Menlo, monospace; font-size: 10px; font-weight: 700; color: #94a3b8; background: #1a212b; padding: 2px 6px; border-radius: 4px; }
  .slash-desc { font-size: 12.5px; color: #b8c4d4; }

  /* Slide 3: Sessions Grid */
  .home-header { display: flex; justify-content: space-between; align-items: center; padding: 6px 2px; }
  .host-row { display: flex; align-items: center; gap: 7px; }
  .host-name { font-family: Menlo, monospace; font-size: 15px; font-weight: 800; color: #f8fafc; }
  .chev { color: #8894a2; font-size: 12px; }
  .route-meta { display: flex; align-items: center; gap: 7px; margin-top: 4px; }
  .route-tag { font-family: Menlo, monospace; font-size: 10px; font-weight: 800; padding: 2px 6px; border-radius: 4px; }
  .route-tag.lan { background: rgba(34, 197, 94, 0.16); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.35); }
  .route-tag.ts { background: rgba(56, 189, 248, 0.16); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.35); }
  .route-tag.cf { background: rgba(245, 158, 11, 0.16); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.35); }
  .route-ms { font-family: Menlo, monospace; font-size: 11px; color: #94a3b8; }
  .meter { display: inline-flex; gap: 2px; }
  .meter i { width: 5px; height: 9px; border-radius: 1.5px; background: #22c55e; }
  .meter i.off { background: #27303b; }
  .hdr-btns { display: flex; gap: 7px; }
  .hbtn { width: 34px; height: 34px; display: flex; align-items: center; justify-content: center; border-radius: 9px; background: #151a21; border: 1px solid #2b3440; font-size: 16px; color: #cbd5e1; }

  .search-row { display: flex; gap: 7px; }
  .search-box { flex: 1; background: #151a21; border: 1px solid #26303d; border-radius: 10px; padding: 9px 12px; font-size: 12.5px; color: #64748b; }
  .filter-btn, .view-btn { padding: 9px 11px; border-radius: 10px; background: #151a21; border: 1px solid #26303d; font-size: 12px; font-weight: 700; color: #94a3b8; }
  .view-btn.active { color: #38bdf8; border-color: rgba(56, 189, 248, 0.45); background: rgba(56, 189, 248, 0.12); }

  .tab-strip { display: flex; align-items: center; gap: 8px; }
  .os-tab { padding: 6px 12px; border-radius: 8px; background: #151a21; border: 1px solid #26303d; font-size: 12px; font-weight: 700; color: #94a3b8; }
  .os-tab.active { background: #38bdf8; color: #04121b; border-color: #38bdf8; }
  .tab-cnt { font-family: Menlo, monospace; font-size: 11px; opacity: 0.78; margin-left: 4px; }
  .os-add { margin-left: auto; width: 30px; height: 30px; display: flex; align-items: center; justify-content: center; border-radius: 8px; background: #1d242d; border: 1px solid #2b3440; color: #38bdf8; font-weight: 800; }

  .sessions-grid { display: grid; gap: 10px; flex: 1; align-content: start; }
  .sessions-grid.cols-2 { grid-template-columns: 1fr 1fr; }
  .sessions-grid.cols-3 { grid-template-columns: 1fr 1fr 1fr; }
  .scard {
    background: #151a21;
    border: 1px solid #27313f;
    border-radius: 13px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .scard.warn { border-color: rgba(245, 158, 11, 0.55); background: linear-gradient(180deg, rgba(245, 158, 11, 0.08), #151a21); }
  .scard-top { display: flex; justify-content: space-between; align-items: center; }
  .proc-pill { display: inline-flex; align-items: center; gap: 5px; font-family: Menlo, monospace; font-size: 11px; font-weight: 700; color: #dbe4ef; }
  .scard-status { font-family: Menlo, monospace; font-size: 10px; font-weight: 800; padding: 2px 6px; border-radius: 5px; }
  .scard-status.green { color: #4ade80; background: rgba(34, 197, 94, 0.14); }
  .scard-status.amber { color: #fbbf24; background: rgba(245, 158, 11, 0.18); }
  .scard-status.cyan { color: #38bdf8; background: rgba(56, 189, 248, 0.14); }
  .scard-status.muted { color: #94a3b8; background: #1e2631; }
  .scard-title { font-size: 13.5px; font-weight: 800; color: #ffffff; }
  .scard-snip {
    font-family: Menlo, monospace;
    font-size: 11px;
    line-height: 1.45;
    color: #94a3b8;
    background: #0a0d12;
    border: 1px solid #1e2631;
    border-radius: 8px;
    padding: 8px;
  }
  .scard-foot { display: flex; justify-content: space-between; align-items: center; font-family: Menlo, monospace; font-size: 10.5px; color: #64748b; }
  .pane-badge { background: rgba(56, 189, 248, 0.15); color: #38bdf8; padding: 1px 6px; border-radius: 4px; font-weight: 700; }

  .swipe-hint-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 14px;
    border-radius: 12px;
    background: #151a21;
    border: 1px solid #26303d;
    font-size: 12px;
    font-weight: 600;
    color: #94a3b8;
  }
  .swipe-dots { display: inline-flex; gap: 5px; }
  .swipe-dots i { width: 6px; height: 6px; border-radius: 50%; background: #2d3748; }
  .swipe-dots i.active { width: 18px; border-radius: 999px; background: #38bdf8; }

  /* Slide 4: LED Dot-Matrix Voice Dictation (authentic MATRIX_HTML look) */
  .dictation-screen { background: #090b0f; padding: 14px 16px 20px; gap: 14px; }
  .dict-top { display: flex; align-items: center; justify-content: space-between; }
  .dict-close { width: 36px; height: 36px; display: flex; align-items: center; justify-content: center; border-radius: 10px; background: #1a212b; border: 1px solid #2b3440; font-size: 16px; color: #e2e8f0; }
  .dict-status { display: inline-flex; align-items: center; gap: 8px; font-family: Menlo, monospace; font-size: 15px; font-weight: 800; color: #f8fafc; }
  .dict-lang { font-family: Menlo, monospace; font-size: 11px; font-weight: 700; color: #38bdf8; background: rgba(56, 189, 248, 0.14); border: 1px solid rgba(56, 189, 248, 0.35); padding: 6px 10px; border-radius: 9px; }

  .matrix-bezel {
    flex: 1;
    background: #141a22;
    border: 1.5px solid #2b3544;
    border-radius: 18px;
    padding: 10px;
    box-shadow: inset 0 4px 20px rgba(0, 0, 0, 0.85);
    display: flex;
  }
  .matrix-glass {
    position: relative;
    flex: 1;
    background: #050a0f;
    border-radius: 12px;
    padding: ${isIpad ? '32px 28px' : '24px 20px'};
    overflow: hidden;
    border: 1px solid rgba(56, 189, 248, 0.18);
  }
  .matrix-grid-bg {
    position: absolute;
    inset: 0;
    background: #38bdf8;
    opacity: 0.08;
    -webkit-mask: radial-gradient(circle, #000 1px, transparent 1.5px) 0 0 / 3.5px 3.5px repeat;
    mask: radial-gradient(circle, #000 1px, transparent 1.5px) 0 0 / 3.5px 3.5px repeat;
  }
  .matrix-text {
    position: relative;
    font-family: "SF Mono", Menlo, monospace;
    font-size: 32px;
    line-height: 1.44;
    font-weight: 800;
    letter-spacing: 0.02em;
    color: #38bdf8;
    text-shadow: 0 0 18px rgba(56, 189, 248, 0.55);
    -webkit-mask: radial-gradient(circle, #000 1.25px, transparent 1.65px) 0 0 / 3.2px 3.2px repeat;
    mask: radial-gradient(circle, #000 1.25px, transparent 1.65px) 0 0 / 3.2px 3.2px repeat;
  }
  .matrix-ipad { font-size: 40px; }
  .matrix-text .partial { opacity: 0.75; }
  .matrix-caret {
    display: inline-block;
    width: 16px;
    height: 30px;
    background: #38bdf8;
    margin-left: 6px;
    vertical-align: -4px;
  }

  .wave-rack {
    background: #12171f;
    border: 1px solid #242e3b;
    border-radius: 14px;
    padding: 14px;
    text-align: center;
  }
  .wave-bars {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 76px;
    gap: 4px;
    margin-bottom: 10px;
  }
  .wbar { flex: 1; border-radius: 999px; background: linear-gradient(180deg, #7dd3fc 0%, #38bdf8 55%, #0284c7 100%); }
  .dict-sub { font-family: Menlo, monospace; font-size: 11px; color: #7f91a8; }

  .dict-send-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    background: #38bdf8;
    color: #04121b;
    font-size: 16px;
    font-weight: 800;
    padding: 16px;
    border-radius: 14px;
    box-shadow: 0 8px 24px rgba(56, 189, 248, 0.35);
  }

  /* Slide 5: Files & Preview */
  .file-workspace { flex: 1; display: flex; flex-direction: column; gap: 8px; }
  .file-workspace.split { flex-direction: row; gap: 12px; }
  .file-sidebar {
    width: 225px;
    background: #131820;
    border: 1px solid #252f3d;
    border-radius: 12px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .fs-hdr { font-family: Menlo, monospace; font-size: 10px; font-weight: 800; color: #64748b; letter-spacing: 0.08em; margin-bottom: 4px; }
  .fs-row { font-family: Menlo, monospace; font-size: 12px; color: #94a3b8; padding: 6px 8px; border-radius: 7px; }
  .fs-row.indent { padding-left: 20px; }
  .fs-row.active { background: rgba(56, 189, 248, 0.14); color: #38bdf8; font-weight: 700; }
  .file-crumb { font-family: Menlo, monospace; font-size: 11.5px; color: #8894a2; padding: 6px 10px; background: #141921; border: 1px solid #222a34; border-radius: 8px; }
  .code-viewer {
    flex: 1;
    background: #0a0d13;
    border: 1px solid #222a34;
    border-radius: 12px;
    padding: 14px 12px;
    font-family: "SF Mono", Menlo, monospace;
    font-size: ${isIpad ? '13.5px' : '12px'};
    line-height: 1.72;
    color: #dbe4ef;
  }
  .code-line { white-space: nowrap; overflow: hidden; padding: 1px 6px; border-radius: 5px; }
  .code-line.hl { background: rgba(56, 189, 248, 0.14); border-left: 2.5px solid #38bdf8; }
  .ln { display: inline-block; width: 26px; color: #475569; user-select: none; }
  .kw { color: #c084fc; }
  .fn { color: #38bdf8; }
  .ty { color: #fbbf24; }
  .num { color: #4ade80; }

  .attach-strip { display: flex; flex-direction: column; gap: 8px; }
  .attach-card {
    display: flex;
    align-items: center;
    gap: 12px;
    background: #151b24;
    border: 1px solid rgba(56, 189, 248, 0.35);
    border-radius: 12px;
    padding: 10px 12px;
  }
  .attach-thumb {
    width: 44px;
    height: 44px;
    border-radius: 10px;
    background: #08121f;
    border: 1px solid #27374b;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #38bdf8;
    padding: 7px;
  }
  .mini-cat, .trust-cat { width: 100%; height: 100%; color: #38bdf8; }
  .attach-info { flex: 1; }
  .attach-name { font-family: Menlo, monospace; font-size: 12.5px; font-weight: 700; color: #f8fafc; }
  .attach-meta { font-size: 11px; color: #94a3b8; margin-top: 2px; }
  .attach-badge { font-family: Menlo, monospace; font-size: 10px; font-weight: 800; color: #fbbf24; background: rgba(245, 158, 11, 0.14); padding: 4px 7px; border-radius: 6px; }
  .attach-actions { display: flex; gap: 6px; }
  .abtn { flex: 1; text-align: center; padding: 9px 6px; border-radius: 10px; background: #151a21; border: 1px solid #26303d; font-size: 12px; font-weight: 700; color: #cbd5e1; }
  .abtn.active { border-color: #38bdf8; color: #38bdf8; background: rgba(56, 189, 248, 0.12); }

  /* Slide 6: TUI + Numpad */
  .tui-box {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 8px;
    background: #090c11;
    border: 1px solid #222a34;
    border-radius: 12px;
    padding: 12px;
    font-family: "SF Mono", Menlo, monospace;
    font-size: 12px;
  }
  .tui-pane { border: 1px solid #293545; border-radius: 8px; padding: 10px; display: flex; flex-direction: column; gap: 5px; }
  .tui-pane.active { border-color: #38bdf8; }
  .tui-title { font-size: 11px; font-weight: 800; color: #38bdf8; margin-bottom: 2px; }
  .tui-row { padding: 3px 6px; border-radius: 4px; color: #cbd5e1; }
  .tui-row.sel { background: rgba(56, 189, 248, 0.18); color: #ffffff; font-weight: 700; }

  .numpad-rack {
    background: #141921;
    border: 1px solid #2b3440;
    border-radius: 14px;
    padding: 12px;
  }
  .numpad-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
  .np-title { font-family: Menlo, monospace; font-size: 11px; font-weight: 800; color: #8894a2; letter-spacing: 0.08em; }
  .np-auto { display: inline-flex; align-items: center; gap: 6px; font-family: Menlo, monospace; font-size: 11px; font-weight: 800; color: #4ade80; background: rgba(34, 197, 94, 0.14); padding: 4px 9px; border-radius: 999px; }
  .numpad-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
  .nkey {
    text-align: center;
    padding: ${isIpad ? '14px 0' : '12px 0'};
    border-radius: 10px;
    background: #1d242e;
    border: 1px solid #2e3846;
    border-top-color: rgba(255, 255, 255, 0.16);
    font-family: Menlo, monospace;
    font-size: 17px;
    font-weight: 800;
    color: #f1f5f9;
  }
  .nkey.enter { background: #38bdf8; color: #04121b; border-color: #38bdf8; }
  .nkey.del { color: #fbbf24; }

  /* Slide 7: Servers & Themes */
  .settings-section { display: flex; flex-direction: column; gap: 8px; }
  .sec-row { display: flex; align-items: center; justify-content: space-between; }
  .sec-label { font-family: Menlo, monospace; font-size: 11px; font-weight: 800; letter-spacing: 0.08em; color: #8894a2; }
  .toggle-on { width: 42px; height: 24px; border-radius: 999px; background: #38bdf8; padding: 3px; display: inline-flex; justify-content: flex-end; }
  .toggle-on i { width: 18px; height: 18px; border-radius: 50%; background: #ffffff; }
  .srv-card { background: #151a21; border: 1px solid #26303d; border-radius: 13px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
  .srv-card.active { border-color: rgba(56, 189, 248, 0.5); }
  .srv-top { display: flex; justify-content: space-between; align-items: center; }
  .srv-name { display: flex; align-items: center; gap: 7px; font-size: 14px; font-weight: 800; color: #ffffff; }
  .srv-badge { font-family: Menlo, monospace; font-size: 10px; font-weight: 800; color: #4ade80; background: rgba(34, 197, 94, 0.14); padding: 3px 7px; border-radius: 6px; }
  .srv-badge.muted { color: #38bdf8; background: rgba(56, 189, 248, 0.14); }
  .route-list { display: flex; flex-direction: column; gap: 6px; }
  .r-row { display: flex; align-items: center; gap: 8px; font-family: Menlo, monospace; font-size: 11.5px; color: #94a3b8; padding: 6px 8px; border-radius: 8px; background: #0c1016; }
  .r-row.active { color: #f8fafc; border: 1px solid rgba(34, 197, 94, 0.35); }
  .r-lat { margin-left: auto; font-size: 10.5px; color: #64748b; }

  .theme-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
  .tcard { border-radius: 11px; padding: 10px 8px; border: 1.5px solid #2b3440; text-align: center; }
  .tcard.active { border-color: #38bdf8; box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.25); }
  .tcard-dot { width: 16px; height: 16px; border-radius: 50%; margin: 0 auto 6px; }
  .tcard-name { font-size: 11px; font-weight: 800; }
  .tcard-code { font-family: Menlo, monospace; font-size: 9.5px; opacity: 0.65; margin-top: 2px; }

  .trust-banner {
    margin-top: auto;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    border-radius: 13px;
    background: linear-gradient(90deg, rgba(56, 189, 248, 0.14), rgba(52, 211, 153, 0.12));
    border: 1px solid rgba(56, 189, 248, 0.35);
  }
  .trust-cat { width: 34px; height: 22px; flex-shrink: 0; }
  .trust-text { font-size: 12.5px; font-weight: 800; color: #e2f3ff; }
</style>
</head>
<body>
  <div class="canvas">
    <div class="header">
      <div class="kicker-row">
        <span class="kicker-dot"></span>
        <span class="kicker">${escapeHtml(slide.kicker)}</span>
      </div>
      <h1>${titleLines}</h1>
      <p class="subtitle">${escapeHtml(slide.subtitle)}</p>
      <div class="badges">
        <span class="hpill">${escapeHtml(slide.badge1)}</span>
        <span class="hpill">${escapeHtml(slide.badge2)}</span>
      </div>
    </div>

    <div class="device-wrap">
      <div class="device">
        <div class="device-inner">
          ${renderStatusBar(isIpad)}
          ${renderSlideScreen(slideIndex, loc.ui, isIpad)}
          <div class="home-indicator"></div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function runChromeScreenshot(args, outPng, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const child = spawn(CHROME_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let settled = false;
    let killTimer = null;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      clearTimeout(killTimer);
      if (err) reject(err);
      else resolve();
    };

    const hardTimer = setTimeout(() => {
      child.kill('SIGKILL');
      if (fs.existsSync(outPng) && fs.statSync(outPng).size > 10000) {
        finish();
      } else {
        finish(new Error(`Chrome timed out writing ${outPng}`));
      }
    }, timeoutMs);

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      // Headless Chrome prints "<N> bytes written to file <path>" once the PNG is flushed.
      // Under macOS sandboxes XPC teardown can hang for 15s, so end cleanly right after write.
      if (!killTimer && text.includes('bytes written to file')) {
        killTimer = setTimeout(() => {
          child.kill('SIGTERM');
        }, 120);
      }
    });

    child.on('error', (err) => finish(err));
    child.on('close', (code) => {
      if (fs.existsSync(outPng) && fs.statSync(outPng).size > 10000) {
        finish();
      } else {
        finish(new Error(`Chrome exited (${code}) without writing ${outPng}:\n${stderr.slice(-600)}`));
      }
    });
  });
}

async function renderOne({ locale, device, slideIndex, tmpDir }) {
  const slide = LOCALE_COPY[locale].slides[slideIndex];
  const outDir = path.join(OUTPUT_ROOT, locale, device.dir);
  fs.mkdirSync(outDir, { recursive: true });

  const outPng = path.join(outDir, `${slide.slug}.png`);
  const htmlPath = path.join(tmpDir, `${locale}-${device.id}-${slide.slug}.html`);
  const profileDir = path.join(tmpDir, `profile-${locale}-${device.id}-${slideIndex}`);
  fs.writeFileSync(htmlPath, buildSlideHtml({ locale, device, slideIndex }), 'utf8');

  await runChromeScreenshot(
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--no-first-run',
      '--disable-crash-reporter',
      '--disable-breakpad',
      `--user-data-dir=${profileDir}`,
      `--window-size=${device.viewportW},${device.viewportH}`,
      `--force-device-scale-factor=${device.scale}`,
      '--hide-scrollbars',
      '--default-background-color=060a11',
      `--screenshot=${outPng}`,
      `file://${htmlPath}`,
    ],
    outPng
  );

  if (fs.existsSync(SRGB_PROFILE)) {
    await execFileAsync('sips', ['--embedProfile', SRGB_PROFILE, outPng]);
  }
  fs.rmSync(profileDir, { recursive: true, force: true });
  return outPng;
}

function parseArgs(argv) {
  let locales = [...ALL_LOCALES];
  let devices = Object.keys(DEVICES);
  let slides = [0, 1, 2, 3, 4, 5, 6];
  let concurrency = 4;

  for (const arg of argv) {
    if (arg.startsWith('--locales=')) {
      locales = arg.slice('--locales='.length).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--devices=')) {
      devices = arg.slice('--devices='.length).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--slides=')) {
      slides = arg.slice('--slides='.length).split(',').map((s) => Number.parseInt(s.trim(), 10)).filter((n) => n >= 0 && n < 7);
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Math.max(1, Number.parseInt(arg.slice('--concurrency='.length), 10) || 4);
    }
  }
  return { locales, devices, slides, concurrency };
}

async function main() {
  const { locales, devices, slides, concurrency } = parseArgs(process.argv.slice(2));
  for (const loc of locales) {
    if (!LOCALE_COPY[loc]) {
      console.error(`Unknown locale: ${loc}. Valid: ${ALL_LOCALES.join(', ')}`);
      process.exit(1);
    }
  }
  for (const dev of devices) {
    if (!DEVICES[dev]) {
      console.error(`Unknown device: ${dev}. Valid: ${Object.keys(DEVICES).join(', ')}`);
      process.exit(1);
    }
  }

  const jobs = [];
  for (const locale of locales) {
    for (const devKey of devices) {
      const device = DEVICES[devKey];
      for (const slideIndex of slides) {
        jobs.push({ locale, device, slideIndex });
      }
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitty-store-shots-'));
  console.log(`Rendering ${jobs.length} App Store screenshots (${locales.length} locales × ${devices.length} devices × 7 slides)...`);

  let done = 0;
  let cursor = 0;
  async function worker() {
    while (cursor < jobs.length) {
      const job = jobs[cursor++];
      const outPath = await renderOne({ ...job, tmpDir });
      done++;
      if (done % 7 === 0 || done === jobs.length) {
        console.log(`  [${done}/${jobs.length}] ${path.relative(MOBILE_DIR, outPath)}`);
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, () => worker()));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log(`Done! Screenshots saved under ${path.relative(process.cwd(), OUTPUT_ROOT)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
