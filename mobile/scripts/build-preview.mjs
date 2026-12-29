// Compile the offline document viewer on install. Heavy optional scripts are
// written as static raw assets so they stay out of the Hermes JS bundle and are
// loaded on demand only when opening a document preview.
import { buildSync } from 'esbuild';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildCredits } from './build-credits.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const tsOutput = root + 'src/lib/preview/generated/';
const assetOutput = root + 'assets/generated/';
fs.mkdirSync(tsOutput, { recursive: true });
fs.mkdirSync(assetOutput, { recursive: true });

function writeTs(name, value) {
  const data = typeof value === 'string' ? value.replace(/<\/script/gi, '<\\/script') : value;
  const source = 'export const ' + name + ' = ' + JSON.stringify(data) + ';\n';
  const path = tsOutput + name + '.ts';
  if (!fs.existsSync(path) || fs.readFileSync(path, 'utf8') !== source) fs.writeFileSync(path, source);
}

function writeAsset(name, value) {
  const data = value.replace(/<\/script/gi, '<\\/script');
  const path = assetOutput + name + '.txt';
  if (!fs.existsSync(path) || fs.readFileSync(path, 'utf8') !== data) fs.writeFileSync(path, data, 'utf8');
  // Remove legacy generated TS module if present from an older install.
  const legacyTs = tsOutput + name + '.ts';
  if (fs.existsSync(legacyTs)) fs.unlinkSync(legacyTs);
}

const viewer = buildSync({
  absWorkingDir: root,
  entryPoints: ['scripts/preview/reader.js'],
  platform: 'browser',
  bundle: true,
  minify: true,
  write: false,
  target: 'es2020',
  format: 'iife',
});
writeAsset('reader', viewer.outputFiles[0].text);
// Keep both Settings pages available before pairing, even without a network.
writeTs('privacyPolicy', fs.readFileSync(root + 'PRIVACY.md', 'utf8').trim());
writeTs('openSourceCredits', buildCredits(root));
writeAsset('style', fs.readFileSync(root + 'scripts/preview/reader.css', 'utf8'));
writeAsset('diagrams', fs.readFileSync(root + 'node_modules/mermaid/dist/mermaid.min.js', 'utf8'));
writeAsset('sqlite', fs.readFileSync(root + 'node_modules/sql.js/dist/sql-asm.js', 'utf8'));
