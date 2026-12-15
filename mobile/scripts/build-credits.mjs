import fs from 'node:fs';
import path from 'node:path';

// These devDependencies are embedded in the offline file viewer.
const viewer = ['dompurify', 'highlight.js', 'katex', 'marked', 'mermaid', 'smol-toml', 'sql.js', 'yaml'];

function projectUrl({ name, repository }) {
  const repo = repository?.url ?? repository ?? '';
  const slug = repo.replace(/^(?:github:|(?:git\+)?(?:https?|git):\/\/github\.com\/)/, '').replace(/\.git$/, '');
  return /^[\w.-]+\/[\w.-]+$/.test(slug)
    ? 'https://github.com/' + slug
    : 'https://www.npmjs.com/package/' + name;
}

export function buildCredits(root) {
  const read = file => fs.readFileSync(path.join(root, file), 'utf8').trim();
  const { dependencies } = JSON.parse(read('package.json'));
  // TerminalScreen also imports expo-keep-awake, installed by Expo.
  const packages = new Set([...Object.keys(dependencies), 'expo-keep-awake', ...viewer]);
  const credits = Array.from(packages, name => {
    const dir = 'node_modules/' + name;
    const pkg = JSON.parse(read(dir + '/package.json'));
    const files = fs.readdirSync(path.join(root, dir))
      .filter(f => /^(licen[cs]e|notice|copying)([.-].*)?$/i.test(f))
      .sort();
    // @expo/ui omits the shared Expo license from its npm package.
    const notices = files.map(file => read(dir + '/' + file));
    if (!notices.length && name === '@expo/ui') notices.push(read('node_modules/expo/LICENSE'));
    if (!notices.length) throw new Error('Missing open source notice for ' + name);
    return {
      name, version: pkg.version, license: pkg.license, url: projectUrl(pkg),
      notice: notices.join('\n\n'),
    };
  });

  // Native libraries, optional speech models and vendored icons have no top-level npm entry.
  const speech = 'modules/kitty-dictation/licenses/';
  const tiny = read(speech + 'TinyASR-NOTICE.txt');
  const source = tiny.match(/https:\/\/github\.com\/dkaraush\/tinyasr\/tree\/([a-f0-9]{40})/);
  if (!source) throw new Error('Missing TinyASR revision in TinyASR-NOTICE.txt');
  credits.push(
    {
      name: 'TinyASR', version: source[1].slice(0, 8), license: 'GPL-3.0-or-later',
      url: source[0], notice: tiny + '\n\n' + read(speech + 'TinyASR-GPL-3.0.txt'),
    },
    {
      name: 'Silero VAD', version: '', license: 'MIT', url: 'https://github.com/snakers4/silero-vad',
      notice: read('licenses/Silero-VAD-LICENSE.txt'),
    },
    {
      name: 'Ionicons', version: '', license: 'MIT', url: 'https://github.com/ionic-team/ionicons',
      notice: read('licenses/Ionicons-LICENSE.txt'),
    },
    {
      name: 'react-native-vector-icons', version: '', license: 'MIT',
      url: 'https://github.com/oblador/react-native-vector-icons',
      notice: read('node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/LICENSE'),
    },
    {
      name: 'OkHttp', version: '4.12.0', license: 'Apache-2.0', url: 'https://github.com/square/okhttp',
      notice: 'Copyright 2019 Square, Inc.\n\n' + read('licenses/OkHttp-LICENSE.txt'),
    },
  );
  return credits.sort((a, b) => a.name.localeCompare(b.name, 'en'));
}
