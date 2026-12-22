// Build the ultra-thin DeepSeek Harness plugin zip from OB-Nano's canonical cross-platform core.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { publicSkills } from './skill-files.mjs';
import { publicSystemWiki } from './system-wiki-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const name = 'dsh-plugin-ob-nano';
const dist = path.join(root, 'dist');
const archive = `${name}-${pkg.version}.zip`;
fs.mkdirSync(dist, { recursive: true });
const stage = fs.mkdtempSync(path.join(dist, '.deepseek-'));
const bundle = path.join(stage, name);

function copy(source, target = source) {
  const from = path.join(root, source);
  if (!fs.lstatSync(from).isFile()) throw Error(`Expected a regular file: ${source}`);
  const to = path.join(bundle, target);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function copyJsDir(dir) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (entry.name.startsWith('.') || /^(docs?|node_modules)$/i.test(entry.name)) continue;
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) copyJsDir(rel);
    else if (entry.isFile() && /\.(js|mjs|cjs)$/.test(entry.name)) copy(rel);
  }
}

try {
  copyJsDir('bin');
  copyJsDir('src');
  for (const sf of publicSkills(root).files) copy(sf);
  for (const wf of publicSystemWiki(root).files) copy(wf);
  copy('LICENSE');
  copy('plugins/deepseek/index.js');
  for (const file of ['cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'README.md']) {
    copy(`plugins/deepseek/${file}`, file);
  }
  copy('plugins/cindy/assets/icon.png', 'icon.png');

  const manifest = {
    name,
    version: pkg.version,
    license: pkg.license,
    repository: pkg.repository,
    private: true,
    description: pkg.description,
    type: 'module',
    engines: pkg.engines,
    main: './plugins/deepseek/index.js',
    icon: './icon.png',
    exports: {
      '.': './plugins/deepseek/index.js',
      './package.json': './package.json',
      './locale/*.json': './locale/*.json',
      './icon': './icon.png'
    },
    files: ['bin', 'src', 'skills', 'system-wiki', 'plugins', 'locale', 'cordis.patch.yml', 'icon.png', 'README.md', 'LICENSE'],
    dsh: { bundle: { patch: './cordis.patch.yml' } }
  };
  fs.writeFileSync(path.join(bundle, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  execFileSync('zip', ['-q', '-r', archive, name], { cwd: stage });
  fs.renameSync(path.join(stage, archive), path.join(dist, archive));
  console.log(`DeepSeek Harness bundle: dist/${archive}`);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
