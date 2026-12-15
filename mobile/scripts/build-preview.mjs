// Compile the offline document viewer on install. Heavy optional scripts are
// separate so opening a log doesn't send the diagram or SQL engines to WebView.
import { buildSync } from 'esbuild';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildCredits } from './build-credits.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = root + 'src/lib/preview/generated/';
fs.mkdirSync(output, { recursive: true });
function write(name, value) {
  const data = typeof value === 'string' ? value.replace(/<\/script/gi, '<\\/script') : value;
  const source = 'export const ' + name + ' = ' + JSON.stringify(data) + ';\n';
  const path = output + name + '.ts';
  if (!fs.existsSync(path) || fs.readFileSync(path, 'utf8') !== source) fs.writeFileSync(path, source);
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
write('reader', viewer.outputFiles[0].text);
// Keep both Settings pages available before pairing, even without a network.
write('privacyPolicy', fs.readFileSync(root + 'PRIVACY.md', 'utf8').trim());
write('openSourceCredits', buildCredits(root));
write('style', fs.readFileSync(root + 'scripts/preview/reader.css', 'utf8'));
write('diagrams', fs.readFileSync(root + 'node_modules/mermaid/dist/mermaid.min.js', 'utf8'));
write('sqlite', fs.readFileSync(root + 'node_modules/sql.js/dist/sql-asm.js', 'utf8'));
