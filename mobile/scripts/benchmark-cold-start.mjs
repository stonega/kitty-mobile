#!/usr/bin/env node
/**
 * Repeatable cold-start bundle & startup-graph benchmark for Kitty Mobile.
 *
 * Exports the Android (or iOS) bundle via `expo export` (both Hermes bytecode
 * `.hbc` and `--no-bytecode` minified JS), parses the HBC header, analyzes
 * Metro's module graph to separate cold-start eagerly-evaluated modules from
 * deferred/inline-required modules, summarizes bundled assets, and times JS
 * parse/define overhead in Node's `vm` engine.
 *
 * Usage:
 *   node scripts/benchmark-cold-start.mjs
 *   node scripts/benchmark-cold-start.mjs --json
 *   node scripts/benchmark-cold-start.mjs --platform ios
 *   node scripts/benchmark-cold-start.mjs --project-dir /path/to/mobile
 *   node scripts/benchmark-cold-start.mjs --keep-output /tmp/km-bench
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PROJECT_DIR = path.resolve(__dirname, '..');

// Hermes bytecode magic: 0x1f1903c103bc1fc6 (little-endian)
const HBC_MAGIC_HEX = 'c61fbc03c103191f';

const FONT_EXTS = new Set(['ttf', 'otf', 'woff', 'woff2']);
const EXTERNAL_ASSET_EXTS = new Set(['txt', 'html', 'htm', 'js', 'css', 'json', 'wasm', 'asset']);
const IMAGE_MEDIA_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'ico', 'mp3', 'wav', 'mp4', 'm4a']);
const CONTROL_KEYWORDS = new Set(['if', 'for', 'while', 'with', 'switch', 'catch']);
const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'throw', 'case', 'in', 'instanceof', 'typeof', 'void', 'delete',
  'new', 'yield', 'await', 'of', 'else', 'do',
]);
const REGEX_PRECEDING_PUNCT = new Set([
  '(', '[', '{', ',', ';', ':', '?', '=', '!', '&', '|', '^', '~',
  '+', '-', '*', '%', '<', '>', '=>', '&&', '||', '??', '==', '!=',
  '===', '!==', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
]);

function parseArgs(argv) {
  const opts = {
    platform: 'android',
    projectDir: DEFAULT_PROJECT_DIR,
    json: false,
    keepOutput: null,
    existingHbcDir: null,
    existingJsDir: null,
    vmRuns: 5,
    topCount: 15,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--platform' && argv[i + 1]) {
      opts.platform = argv[++i];
    } else if (arg === '--project-dir' && argv[i + 1]) {
      opts.projectDir = path.resolve(argv[++i]);
    } else if (arg === '--keep-output' && argv[i + 1]) {
      opts.keepOutput = path.resolve(argv[++i]);
    } else if (arg === '--existing-hbc-dir' && argv[i + 1]) {
      opts.existingHbcDir = path.resolve(argv[++i]);
    } else if (arg === '--existing-js-dir' && argv[i + 1]) {
      opts.existingJsDir = path.resolve(argv[++i]);
    } else if (arg === '--vm-runs' && argv[i + 1]) {
      opts.vmRuns = Math.max(1, Number(argv[++i]) || 5);
    } else if (arg === '--top' && argv[i + 1]) {
      opts.topCount = Math.max(1, Number(argv[++i]) || 15);
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: node scripts/benchmark-cold-start.mjs [options]',
          '',
          'Options:',
          '  --platform <android|ios>      Target platform (default: android)',
          '  --project-dir <dir>           Mobile app directory (default: mobile/)',
          '  --json                        Emit machine-readable JSON output',
          '  --keep-output <dir>           Keep expo export output in <dir>',
          '  --existing-hbc-dir <dir>      Reuse an existing bytecode expo export dir',
          '  --existing-js-dir <dir>       Reuse an existing --no-bytecode export dir',
          '  --vm-runs <n>                 VM parse/register iterations (default: 5)',
          '  --top <n>                     Number of largest eager modules to list (default: 15)',
        ].join('\n')
      );
      process.exit(0);
    }
  }
  return opts;
}

function runExpoExport(projectDir, platform, outputDir, noBytecode) {
  const args = ['expo', 'export', '--platform', platform, '--output-dir', outputDir];
  if (noBytecode) args.push('--no-bytecode');

  const runner = process.platform === 'win32' ? 'bunx.exe' : 'bunx';
  const started = performance.now();
  const res = spawnSync(runner, args, {
    cwd: projectDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const durationMs = performance.now() - started;

  if (res.status !== 0) {
    const details = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`expo export (${noBytecode ? 'js' : 'hbc'}) failed with exit ${res.status}:\n${details}`);
  }
  return { durationMs };
}

function readMetadata(exportDir, platform) {
  const metaPath = path.join(exportDir, 'metadata.json');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const entry = meta?.fileMetadata?.[platform];
  if (!entry || !entry.bundle) {
    throw new Error(`No fileMetadata.${platform}.bundle found in ${metaPath}`);
  }
  return entry;
}

export function parseHbcHeader(buffer) {
  if (buffer.length < 64) {
    throw new Error(`HBC file too small (${buffer.length} bytes)`);
  }
  const magicHex = buffer.subarray(0, 8).toString('hex');
  if (magicHex !== HBC_MAGIC_HEX) {
    throw new Error(`Unexpected HBC magic: ${magicHex} (expected ${HBC_MAGIC_HEX})`);
  }
  return {
    magic: magicHex,
    version: buffer.readUInt32LE(8),
    fileLength: buffer.readUInt32LE(32),
    globalCodeIndex: buffer.readUInt32LE(36),
    functionCount: buffer.readUInt32LE(40),
    stringKindCount: buffer.readUInt32LE(44),
    identifierCount: buffer.readUInt32LE(48),
    stringCount: buffer.readUInt32LE(52),
    overflowStringCount: buffer.readUInt32LE(56),
    stringStorageSize: buffer.readUInt32LE(60),
  };
}

function analyzeAssets(exportDir, assetsMeta) {
  const seen = new Set();
  const fonts = { count: 0, bytes: 0, files: [] };
  const external = { count: 0, bytes: 0, byExt: {} };
  const media = { count: 0, bytes: 0, byExt: {} };
  const other = { count: 0, bytes: 0, byExt: {} };

  for (const item of assetsMeta || []) {
    if (!item?.path || seen.has(item.path)) continue;
    seen.add(item.path);
    const fullPath = path.join(exportDir, item.path);
    if (!fs.existsSync(fullPath)) continue;
    const size = fs.statSync(fullPath).size;
    const ext = String(item.ext || path.extname(item.path).replace(/^\./, '')).toLowerCase();

    if (FONT_EXTS.has(ext)) {
      fonts.count++;
      fonts.bytes += size;
      fonts.files.push({ path: item.path, ext, bytes: size });
    } else if (EXTERNAL_ASSET_EXTS.has(ext)) {
      external.count++;
      external.bytes += size;
      external.byExt[ext] = (external.byExt[ext] || 0) + size;
    } else if (IMAGE_MEDIA_EXTS.has(ext)) {
      media.count++;
      media.bytes += size;
      media.byExt[ext] = (media.byExt[ext] || 0) + size;
    } else {
      other.count++;
      other.bytes += size;
      other.byExt[ext || 'unknown'] = (other.byExt[ext || 'unknown'] || 0) + size;
    }
  }

  return {
    totalCount: seen.size,
    totalBytes: fonts.bytes + external.bytes + media.bytes + other.bytes,
    fonts,
    external,
    media,
    other,
  };
}

function isIdentStart(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch) {
  const c = ch.charCodeAt(0);
  return isIdentStart(ch) || (c >= 48 && c <= 57);
}

/**
 * Tokenizes a minified JS module factory body into identifiers, numbers,
 * and punctuation tokens while accurately skipping strings, template literals,
 * comments, and regex literals.
 */
function tokenizeJs(src, startIndex) {
  const tokens = [];
  const len = src.length;
  let i = startIndex;
  let templateBraceStack = [];

  const prevAllowsRegex = () => {
    if (tokens.length === 0) return true;
    const prev = tokens[tokens.length - 1];
    if (prev.type === 'id') return REGEX_PRECEDING_KEYWORDS.has(prev.value);
    if (prev.type === 'punct') return REGEX_PRECEDING_PUNCT.has(prev.value);
    return false;
  };

  while (i < len) {
    const ch = src[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      i++;
      continue;
    }

    // Comments
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < len && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    // String literals
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      while (i < len) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      tokens.push({ type: 'lit', value: 'str' });
      continue;
    }

    // Template literals (track nested `${...}` expressions)
    if (ch === '`') {
      i++;
      while (i < len) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === '$' && src[i + 1] === '{') {
          templateBraceStack.push(0);
          tokens.push({ type: 'punct', value: '${' });
          i += 2;
          break;
        }
        if (src[i] === '`') {
          i++;
          tokens.push({ type: 'lit', value: 'tpl' });
          break;
        }
        i++;
      }
      continue;
    }

    // Regex literal vs division
    if (ch === '/' && prevAllowsRegex()) {
      i++;
      let inClass = false;
      while (i < len) {
        const rc = src[i];
        if (rc === '\\') {
          i += 2;
          continue;
        }
        if (rc === '[') inClass = true;
        else if (rc === ']') inClass = false;
        else if (rc === '/' && !inClass) {
          i++;
          while (i < len && isIdentPart(src[i])) i++;
          break;
        }
        i++;
      }
      tokens.push({ type: 'lit', value: 're' });
      continue;
    }

    // Identifiers / keywords
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < len && isIdentPart(src[i])) i++;
      tokens.push({ type: 'id', value: src.slice(start, i) });
      continue;
    }

    // Numbers
    if ((ch >= '0' && ch <= '9') || (ch === '.' && src[i + 1] >= '0' && src[i + 1] <= '9')) {
      const start = i;
      if (ch === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X' || src[i + 1] === 'b' || src[i + 1] === 'B' || src[i + 1] === 'o' || src[i + 1] === 'O')) {
        i += 2;
        while (i < len && isIdentPart(src[i])) i++;
      } else {
        i++;
        while (i < len && ((src[i] >= '0' && src[i] <= '9') || src[i] === '.' || src[i] === '_' || src[i] === 'n')) i++;
        if (src[i] === 'e' || src[i] === 'E') {
          i++;
          if (src[i] === '+' || src[i] === '-') i++;
          while (i < len && src[i] >= '0' && src[i] <= '9') i++;
        }
      }
      tokens.push({ type: 'num', value: src.slice(start, i) });
      continue;
    }

    // Closing brace that resumes a template literal
    if (ch === '}' && templateBraceStack.length > 0 && templateBraceStack[templateBraceStack.length - 1] === 0) {
      templateBraceStack.pop();
      tokens.push({ type: 'punct', value: '}' });
      i++;
      while (i < len) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === '$' && src[i + 1] === '{') {
          templateBraceStack.push(0);
          tokens.push({ type: 'punct', value: '${' });
          i += 2;
          break;
        }
        if (src[i] === '`') {
          i++;
          tokens.push({ type: 'lit', value: 'tpl' });
          break;
        }
        i++;
      }
      continue;
    }

    if (ch === '{' && templateBraceStack.length > 0) {
      templateBraceStack[templateBraceStack.length - 1]++;
    } else if (ch === '}' && templateBraceStack.length > 0) {
      templateBraceStack[templateBraceStack.length - 1]--;
    }

    // Multi-character punctuation
    const three = src.slice(i, i + 3);
    if (three === '===' || three === '!==' || three === '...') {
      tokens.push({ type: 'punct', value: three });
      i += 3;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (
      two === '=>' || two === '&&' || two === '||' || two === '??' ||
      two === '==' || two === '!=' || two === '<=' || two === '>=' ||
      two === '+=' || two === '-=' || two === '*=' || two === '/=' ||
      two === '%=' || two === '&=' || two === '|=' || two === '^=' ||
      two === '++' || two === '--' || two === '?.'
    ) {
      tokens.push({ type: 'punct', value: two });
      i += 2;
      continue;
    }

    tokens.push({ type: 'punct', value: ch });
    i++;
  }

  return tokens;
}

/**
 * Analyzes a single Metro module factory (`function(g,r,i,a,m,e,d){...}`) and
 * returns `{ eagerDeps: Set<number>, deferredDeps: Set<number> }`.
 *
 * Calls to `r(d[idx])`, `i(d[idx])`, `a(d[idx])`, or `r(<id>)` executed at
 * module top level (including inside synchronous blocks and IIFEs) are
 * recorded as `eagerDeps`. Calls inside non-IIFE nested functions, methods,
 * and arrow functions (both block-bodied and concise expression-bodied) are
 * recorded as `deferredDeps`.
 */
export function analyzeModuleDependencies(factorySrc, deps = []) {
  const headerMatch = factorySrc.match(
    /^function\s*\(\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*\)\s*\{/
  );

  const eagerDeps = new Set();
  const deferredDeps = new Set();
  if (!headerMatch) {
    return { eagerDeps, deferredDeps };
  }

  const requireNames = new Set([headerMatch[2], headerMatch[3], headerMatch[4]]);
  const depMapName = headerMatch[7];
  const bodyStart = headerMatch[0].length;
  // Strip the final closing `}` of the factory function.
  const bodyEnd = factorySrc.lastIndexOf('}');
  const tokens = tokenizeJs(factorySrc.slice(0, bodyEnd), bodyStart);

  // Precompute matching parens so we can detect `function(...) {`, method
  // headers `foo(...) {`, and parenthesized IIFEs `(function(){...})()`.
  const parenMatch = new Map();
  const parenStack = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'punct' && t.value === '(') {
      parenStack.push(i);
    } else if (t.type === 'punct' && t.value === ')') {
      const open = parenStack.pop();
      if (open !== undefined) {
        parenMatch.set(open, i);
        parenMatch.set(i, open);
      }
    }
  }

  // Scope stack for nested functions / concise arrows / plain blocks.
  // Root frame represents synchronous module evaluation.
  const scopeStack = [{ kind: 'root', eager: eagerDeps, deferred: deferredDeps }];
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;

  const isImmediateInvocationAfter = (idx) => {
    let j = idx;
    // Allow wrapping parens around the function expression, e.g. `(function(){})()`.
    while (j < tokens.length && tokens[j].type === 'punct' && tokens[j].value === ')') {
      j++;
    }
    const next = tokens[j];
    if (!next) return false;
    if (next.type === 'punct' && next.value === '(') return true;
    if (
      next.type === 'punct' && next.value === '.' &&
      tokens[j + 1]?.type === 'id' &&
      (tokens[j + 1].value === 'call' || tokens[j + 1].value === 'apply') &&
      tokens[j + 2]?.type === 'punct' && tokens[j + 2].value === '('
    ) {
      return true;
    }
    return false;
  };

  const currentScope = () => scopeStack[scopeStack.length - 1];

  const closeConciseArrowsIfNeeded = (tok) => {
    while (scopeStack.length > 1) {
      const top = currentScope();
      if (top.kind !== 'concise-arrow') break;
      const atBoundary =
        parenDepth < top.parenDepth ||
        bracketDepth < top.bracketDepth ||
        braceDepth < top.braceDepth ||
        (parenDepth === top.parenDepth &&
          bracketDepth === top.bracketDepth &&
          braceDepth === top.braceDepth &&
          tok.type === 'punct' &&
          (tok.value === ',' || tok.value === ';' || tok.value === ')' || tok.value === ']' || tok.value === '}'));
      if (!atBoundary) break;

      scopeStack.pop();
      const parent = currentScope();
      // Concise arrow wrapped in parens and immediately invoked: `(()=>r(d[0]))()`
      const iife = tok.type === 'punct' && tok.value === ')' && isImmediateInvocationAfter(top.endCheckIdx ?? -1);
      if (iife) {
        for (const id of top.eager) parent.eager.add(id);
        for (const id of top.deferred) parent.deferred.add(id);
      } else {
        for (const id of top.eager) parent.deferred.add(id);
        for (const id of top.deferred) parent.deferred.add(id);
      }
    }
  };

  const isFunctionOpeningBrace = (braceIdx) => {
    const prev = tokens[braceIdx - 1];
    if (!prev) return false;
    // Arrow function with block body: `=> {`
    if (prev.type === 'punct' && prev.value === '=>') return true;
    // Function or method: `(...) {`
    if (prev.type === 'punct' && prev.value === ')') {
      const openParen = parenMatch.get(braceIdx - 1);
      if (openParen === undefined) return false;
      const beforeParen = tokens[openParen - 1];
      if (!beforeParen) return false;
      if (beforeParen.type === 'id') {
        if (CONTROL_KEYWORDS.has(beforeParen.value)) return false;
        // `function(...) {` or `function name(...) {` or method `foo(...) {`
        return true;
      }
      // `function*(...) {`
      if (beforeParen.type === 'punct' && beforeParen.value === '*') return true;
      // Computed method `[sym](...) {`
      if (beforeParen.type === 'punct' && beforeParen.value === ']') return true;
    }
    return false;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];

    // Check concise arrow termination before processing boundary token
    if (scopeStack[scopeStack.length - 1].kind === 'concise-arrow') {
      scopeStack[scopeStack.length - 1].endCheckIdx = i;
      closeConciseArrowsIfNeeded(tok);
    }

    // Track delimiters & scopes
    if (tok.type === 'punct') {
      if (tok.value === '(') {
        parenDepth++;
        continue;
      }
      if (tok.value === ')') {
        parenDepth--;
        continue;
      }
      if (tok.value === '[') {
        bracketDepth++;
        continue;
      }
      if (tok.value === ']') {
        bracketDepth--;
        continue;
      }
      if (tok.value === '=>') {
        const next = tokens[i + 1];
        if (!(next?.type === 'punct' && next.value === '{')) {
          scopeStack.push({
            kind: 'concise-arrow',
            parenDepth,
            bracketDepth,
            braceDepth,
            eager: new Set(),
            deferred: new Set(),
          });
        }
        continue;
      }
      if (tok.value === '{' || tok.value === '${') {
        const fnBody = tok.value === '{' && isFunctionOpeningBrace(i);
        braceDepth++;
        if (fnBody) {
          scopeStack.push({
            kind: 'fn-block',
            braceDepth,
            eager: new Set(),
            deferred: new Set(),
          });
        }
        continue;
      }
      if (tok.value === '}') {
        const top = currentScope();
        if (top.kind === 'fn-block' && top.braceDepth === braceDepth) {
          scopeStack.pop();
          const parent = currentScope();
          const iife = isImmediateInvocationAfter(i + 1);
          if (iife) {
            for (const id of top.eager) parent.eager.add(id);
            for (const id of top.deferred) parent.deferred.add(id);
          } else {
            for (const id of top.eager) parent.deferred.add(id);
            for (const id of top.deferred) parent.deferred.add(id);
          }
        }
        braceDepth--;
        continue;
      }
    }

    // Detect require calls: `r(d[idx])`, `i(d[idx])`, `a(d[idx])`, or `r(<id>)`
    if (
      tok.type === 'id' &&
      requireNames.has(tok.value) &&
      tokens[i + 1]?.type === 'punct' &&
      tokens[i + 1].value === '('
    ) {
      // Ignore property accesses like `obj.r(...)`
      const prev = tokens[i - 1];
      if (prev?.type === 'punct' && (prev.value === '.' || prev.value === '?.')) {
        continue;
      }

      // Pattern 1: r(d[idx])
      if (
        tokens[i + 2]?.type === 'id' &&
        tokens[i + 2].value === depMapName &&
        tokens[i + 3]?.type === 'punct' &&
        tokens[i + 3].value === '[' &&
        tokens[i + 4]?.type === 'num' &&
        tokens[i + 5]?.type === 'punct' &&
        tokens[i + 5].value === ']' &&
        tokens[i + 6]?.type === 'punct' &&
        tokens[i + 6].value === ')'
      ) {
        const depIdx = Number(tokens[i + 4].value);
        const targetId = deps[depIdx];
        if (typeof targetId === 'number') {
          currentScope().eager.add(targetId);
        }
        continue;
      }

      // Pattern 2: r(<numericId>)
      if (
        tokens[i + 2]?.type === 'num' &&
        tokens[i + 3]?.type === 'punct' &&
        tokens[i + 3].value === ')'
      ) {
        const targetId = Number(tokens[i + 2].value);
        if (Number.isInteger(targetId)) {
          currentScope().eager.add(targetId);
        }
      }
    }
  }

  // Drain any trailing concise arrow scopes at EOF
  while (scopeStack.length > 1) {
    const top = scopeStack.pop();
    const parent = currentScope();
    for (const id of top.eager) parent.deferred.add(id);
    for (const id of top.deferred) parent.deferred.add(id);
  }

  // Remove any dep already eager from deferred set
  for (const id of eagerDeps) deferredDeps.delete(id);

  return { eagerDeps, deferredDeps };
}

function guessModuleHint(src) {
  const headerMatch = src.match(
    /^function\s*\(\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*\)\s*\{/
  );
  const modParam = headerMatch?.[5] || 'm';
  const expParam = headerMatch?.[6] || 'e';
  const head = src.slice(headerMatch ? headerMatch[0].length : 0, 512);

  // Detect JSON-like module exports (e.g. icon glyph maps)
  const jsonPrefix = new RegExp(`^${modParam.replace('$', '\\$')}\\.exports\\s*=\\s*\\{`);
  if (jsonPrefix.test(head)) {
    const keys = [];
    const keyRe = /(?:"([^"]{1,24})"|([A-Za-z_$][A-Za-z0-9_$]{1,24}))\s*:/g;
    let km;
    while ((km = keyRe.exec(head.slice(0, 200))) && keys.length < 3) {
      keys.push(km[1] || km[2]);
    }
    if (keys.length > 0) return `json: {${keys.join(', ')}, ...}`;
  }

  // Match assignments or Object.defineProperty calls on the `exports` parameter
  const escapedExp = expParam.replace('$', '\\$');
  const exportMatches = [];
  const exportRe = new RegExp(`\\b${escapedExp}\\.([A-Za-z_$][A-Za-z0-9_$]{1,})\\s*=`, 'g');
  const defPropRe = new RegExp(
    `Object\\.defineProperty\\(\\s*${escapedExp}\\s*,\\s*['"]([A-Za-z_$][A-Za-z0-9_$]{1,})['"]`,
    'g'
  );
  let m;
  for (const slice of [head, src.length > 512 ? src.slice(-512) : '']) {
    if (!slice) continue;
    for (const re of [exportRe, defPropRe]) {
      re.lastIndex = 0;
      while ((m = re.exec(slice)) && exportMatches.length < 3) {
        if (m[1] !== '__esModule' && m[1] !== 'default' && !exportMatches.includes(m[1])) {
          exportMatches.push(m[1]);
        }
      }
    }
  }
  if (exportMatches.length > 0) return `exports: ${exportMatches.join(', ')}`;

  const displayName = head.match(/displayName\s*=\s*["']([^"']{2,40})["']/);
  if (displayName) return `component: ${displayName[1]}`;

  return head.slice(0, 64).replace(/\s+/g, ' ');
}

function extractMetroModules(jsCode) {
  const modules = new Map();
  const entries = [];
  const ctx = vm.createContext({
    console,
    __d(factory, id, deps) {
      modules.set(id, {
        id,
        src: factory.toString(),
        deps: Array.isArray(deps) ? deps : [],
      });
    },
    __r(id) {
      entries.push(id);
    },
  });
  ctx.globalThis = ctx;
  ctx.global = ctx;
  ctx.self = ctx;
  ctx.window = ctx;

  const script = new vm.Script(jsCode, { filename: 'android-bundle.js' });
  script.runInContext(ctx);
  return { modules, entries };
}

function benchmarkVmStartup(jsCode, eagerSubgraphCode, runs) {
  const parseCompileMs = [];
  const registerMs = [];
  const eagerParseCompileMs = [];

  for (let r = 0; r < runs; r++) {
    const ctx = vm.createContext({
      console,
      __d() {},
      __r() {},
    });
    ctx.globalThis = ctx;
    ctx.global = ctx;
    ctx.self = ctx;
    ctx.window = ctx;

    const t0 = performance.now();
    const script = new vm.Script(jsCode, { filename: `bench-full-${r}.js` });
    const t1 = performance.now();
    script.runInContext(ctx);
    const t2 = performance.now();

    parseCompileMs.push(t1 - t0);
    registerMs.push(t2 - t1);

    const e0 = performance.now();
    const eagerScript = new vm.Script(eagerSubgraphCode, { filename: `bench-eager-${r}.js` });
    eagerScript.runInContext(ctx);
    const e1 = performance.now();
    eagerParseCompileMs.push(e1 - e0);
  }

  const median = (arr) => {
    const sorted = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };

  return {
    runs,
    fullParseCompileMedianMs: Number(median(parseCompileMs).toFixed(2)),
    fullRegisterMedianMs: Number(median(registerMs).toFixed(2)),
    fullTotalMedianMs: Number((median(parseCompileMs) + median(registerMs)).toFixed(2)),
    eagerSubgraphParseRegisterMedianMs: Number(median(eagerParseCompileMs).toFixed(2)),
  };
}

function analyzeJsBundle(jsCode, topCount, vmRuns) {
  const totalBytes = Buffer.byteLength(jsCode, 'utf8');
  const { modules, entries } = extractMetroModules(jsCode);

  let totalModuleBytes = 0;
  const analyzed = new Map();
  for (const [id, mod] of modules) {
    const bytes = Buffer.byteLength(mod.src, 'utf8');
    totalModuleBytes += bytes;
    const { eagerDeps, deferredDeps } = analyzeModuleDependencies(mod.src, mod.deps);
    analyzed.set(id, { id, bytes, src: mod.src, deps: mod.deps, eagerDeps, deferredDeps });
  }

  // Walk cold-start eager graph from every top-level `__r(entryId)`.
  const eagerIds = new Set();
  const queue = [...entries];
  for (const id of queue) {
    if (analyzed.has(id)) eagerIds.add(id);
  }
  while (queue.length > 0) {
    const id = queue.shift();
    const mod = analyzed.get(id);
    if (!mod) continue;
    for (const depId of mod.eagerDeps) {
      if (!eagerIds.has(depId) && analyzed.has(depId)) {
        eagerIds.add(depId);
        queue.push(depId);
      }
    }
  }

  let eagerBytes = 0;
  const eagerList = [];
  const eagerParts = [];
  for (const id of eagerIds) {
    const mod = analyzed.get(id);
    eagerBytes += mod.bytes;
    eagerList.push({
      id,
      bytes: mod.bytes,
      eagerDeps: mod.eagerDeps.size,
      deferredDeps: mod.deferredDeps.size,
      hint: guessModuleHint(mod.src),
    });
    eagerParts.push(`__d(${mod.src},${id},${JSON.stringify(mod.deps)});`);
  }
  eagerList.sort((a, b) => b.bytes - a.bytes);

  const deferredCount = modules.size - eagerIds.size;
  const deferredBytes = totalModuleBytes - eagerBytes;
  const preludeBytes = Math.max(0, totalBytes - totalModuleBytes);

  const vmTiming = benchmarkVmStartup(jsCode, eagerParts.join('\n'), vmRuns);

  return {
    totalBytes,
    preludeBytes,
    totalModules: modules.size,
    totalModuleBytes,
    entries,
    eagerModules: eagerIds.size,
    eagerBytes,
    eagerPctModules: modules.size > 0 ? Number(((eagerIds.size / modules.size) * 100).toFixed(1)) : 0,
    eagerPctBytes: totalModuleBytes > 0 ? Number(((eagerBytes / totalModuleBytes) * 100).toFixed(1)) : 0,
    deferredModules: deferredCount,
    deferredBytes,
    topEagerModules: eagerList.slice(0, topCount),
    vmTiming,
  };
}

function fmtMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtKB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function fmtBytes(bytes) {
  return `${bytes.toLocaleString('en-US')} B (${fmtMB(bytes)})`;
}

function printReport(report) {
  const { hbc, js, assets, exportTiming } = report;
  console.log('');
  console.log(`=== Kitty Mobile Cold-Start Benchmark (${report.platform}) ===`);
  console.log(`Project: ${report.projectDir}`);
  console.log('');
  console.log('1. Hermes Bytecode (.hbc)');
  console.log(`   Total .hbc size:         ${fmtBytes(hbc.totalBytes)}`);
  console.log(`   HBC version:             v${hbc.header.version}`);
  console.log(`   Functions / Strings:     ${hbc.header.functionCount.toLocaleString('en-US')} funcs / ${hbc.header.stringCount.toLocaleString('en-US')} strings`);
  const strPct = ((hbc.header.stringStorageSize / hbc.totalBytes) * 100).toFixed(1);
  console.log(`   String storage size:     ${fmtBytes(hbc.header.stringStorageSize)} (${strPct}% of .hbc)`);
  console.log('');
  console.log('2. Minified JS & Cold-Start Eager Module Graph');
  console.log(`   Total minified JS size:  ${fmtBytes(js.totalBytes)}`);
  console.log(`   Total modules:           ${js.totalModules.toLocaleString('en-US')} (${fmtBytes(js.totalModuleBytes)})`);
  console.log(`   Entrypoints (__r):       [${js.entries.join(', ')}]`);
  console.log(`   Eager cold-start mods:   ${js.eagerModules.toLocaleString('en-US')} / ${js.totalModules.toLocaleString('en-US')} (${js.eagerPctModules}%)`);
  console.log(`   Eager cold-start bytes:  ${fmtBytes(js.eagerBytes)} (${js.eagerPctBytes}% of module JS)`);
  console.log(`   Deferred / lazy mods:    ${js.deferredModules.toLocaleString('en-US')} (${fmtBytes(js.deferredBytes)})`);
  console.log('');
  console.log('3. Bundled Assets');
  console.log(`   Font assets (.ttf/.otf): ${assets.fonts.count} files, ${fmtBytes(assets.fonts.bytes)}`);
  console.log(`   Generated external:      ${assets.external.count} files, ${fmtBytes(assets.external.bytes)}`);
  console.log(`   Images / media:          ${assets.media.count} files, ${fmtBytes(assets.media.bytes)}`);
  console.log(`   Total bundled assets:    ${assets.totalCount} files, ${fmtBytes(assets.totalBytes)}`);
  console.log('');
  console.log(`4. Startup JS Parse/Register Timing (Node vm, median of ${js.vmTiming.runs} runs)`);
  console.log(`   Full bundle parse+comp:  ${js.vmTiming.fullParseCompileMedianMs} ms`);
  console.log(`   Full bundle __d reg:     ${js.vmTiming.fullRegisterMedianMs} ms`);
  console.log(`   Full bundle total:       ${js.vmTiming.fullTotalMedianMs} ms`);
  console.log(`   Eager subgraph parse+__d:${js.vmTiming.eagerSubgraphParseRegisterMedianMs} ms`);
  if (exportTiming.hbcMs !== null || exportTiming.jsMs !== null) {
    console.log('');
    console.log('5. Export Duration');
    if (exportTiming.hbcMs !== null) console.log(`   expo export (hbc):       ${(exportTiming.hbcMs / 1000).toFixed(1)} s`);
    if (exportTiming.jsMs !== null) console.log(`   expo export (js):        ${(exportTiming.jsMs / 1000).toFixed(1)} s`);
  }
  console.log('');
  console.log(`Top ${js.topEagerModules.length} Largest Eagerly-Evaluated Modules:`);
  for (const mod of js.topEagerModules) {
    console.log(
      `   #${String(mod.id).padEnd(4)} ${fmtKB(mod.bytes).padStart(10)}  (eager:${mod.eagerDeps}, lazy:${mod.deferredDeps})  ${mod.hint}`
    );
  }
  console.log('');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const needsTemp = !opts.existingHbcDir || !opts.existingJsDir;
  const tempRoot = opts.keepOutput
    ? (fs.mkdirSync(opts.keepOutput, { recursive: true }), opts.keepOutput)
    : needsTemp
      ? fs.mkdtempSync(path.join(os.tmpdir(), 'km-cold-start-bench-'))
      : null;

  const hbcDir = opts.existingHbcDir || path.join(tempRoot, 'hbc');
  const jsDir = opts.existingJsDir || path.join(tempRoot, 'js');

  const exportTiming = { hbcMs: null, jsMs: null };

  try {
    if (!opts.existingHbcDir) {
      if (!opts.json) process.stderr.write(`Exporting ${opts.platform} HBC bundle...\n`);
      exportTiming.hbcMs = runExpoExport(opts.projectDir, opts.platform, hbcDir, false).durationMs;
    }
    if (!opts.existingJsDir) {
      if (!opts.json) process.stderr.write(`Exporting ${opts.platform} minified JS bundle...\n`);
      exportTiming.jsMs = runExpoExport(opts.projectDir, opts.platform, jsDir, true).durationMs;
    }

    const hbcMeta = readMetadata(hbcDir, opts.platform);
    const hbcPath = path.join(hbcDir, hbcMeta.bundle);
    const hbcBuf = fs.readFileSync(hbcPath);
    const hbcHeader = parseHbcHeader(hbcBuf);

    const jsMeta = readMetadata(jsDir, opts.platform);
    const jsPath = path.join(jsDir, jsMeta.bundle);
    const jsCode = fs.readFileSync(jsPath, 'utf8');

    const jsReport = analyzeJsBundle(jsCode, opts.topCount, opts.vmRuns);
    const assetsReport = analyzeAssets(hbcDir, hbcMeta.assets);

    const report = {
      timestamp: new Date().toISOString(),
      platform: opts.platform,
      projectDir: opts.projectDir,
      hbc: {
        bundlePath: hbcMeta.bundle,
        totalBytes: hbcBuf.length,
        totalMB: Number((hbcBuf.length / (1024 * 1024)).toFixed(2)),
        header: hbcHeader,
      },
      js: jsReport,
      assets: assetsReport,
      exportTiming,
    };

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printReport(report);
    }
  } finally {
    if (tempRoot && !opts.keepOutput) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
