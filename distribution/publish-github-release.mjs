// Manual GitHub Release publisher for OB-Nano (both Cindy and DeepSeek archives + SHA256SUMS).
// Usage: node --no-warnings distribution/publish-github-release.mjs [--bump patch|minor|major] [--no-bump] [--notes "..."] [--skip-build] [--prerelease] [--dry-run]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateCindyPlugin } from './cindy-manifest-check.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function resolveGhBinary(env = process.env) {
  return env.GH_BIN?.trim() || 'gh';
}

export function parsePublishArgs(argv = []) {
  const flag = name => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
  };
  return {
    bump: flag('--bump'),
    noBump: argv.includes('--no-bump'),
    notes: flag('--notes'),
    skipBuild: argv.includes('--skip-build'),
    prerelease: argv.includes('--prerelease'),
    dryRun: argv.includes('--dry-run'),
    repoOverride: flag('--repo')
  };
}

export function prepareReleasePlan(repoRoot, opts = {}) {
  const pluginDir = path.join(repoRoot, 'plugins/cindy');
  const check = validateCindyPlugin(pluginDir);
  if (!check.ok) throw Error('Cindy 插件校验失败：\n- ' + check.errors.join('\n- '));
  const ghost = JSON.parse(fs.readFileSync(path.join(pluginDir, 'ghost.json'), 'utf8'));
  const repo = opts.repoOverride || ghost.githubRelease;
  if (!repo) throw Error('ghost.json 未配置 githubRelease');
  const tag = `v${ghost.version}`;
  const assetName = `${ghost.id}-${ghost.version}.cindy`;
  const archivePath = path.join(pluginDir, assetName);
  const deepseekName = `dsh-plugin-ob-nano-${ghost.version}.zip`;
  const deepseekPath = path.join(repoRoot, 'dist', deepseekName);
  if (!fs.existsSync(archivePath)) throw Error(`缺少产物：${archivePath}`);
  if (!fs.existsSync(deepseekPath)) throw Error(`缺少产物：${deepseekPath}`);
  return {
    repo,
    version: ghost.version,
    tag,
    assetName,
    archivePath,
    deepseekName,
    deepseekPath,
    checksumPath: path.join(repoRoot, 'dist', 'SHA256SUMS'),
    notes: (opts.notes || ghost.releaseNotes || `Release ${tag}`).trim(),
    prerelease: Boolean(opts.prerelease)
  };
}

export function publishGithubRelease({ repoRoot = REPO_ROOT, argv = [], runExec = execFileSync, ghBin = resolveGhBinary() } = {}) {
  const opts = parsePublishArgs(argv);
  if (!opts.skipBuild) {
    const buildArgs = ['--no-warnings', path.join(repoRoot, 'distribution/build-cindy-plugin.mjs')];
    if (opts.bump) buildArgs.push('--bump', opts.bump);
    if (opts.noBump) buildArgs.push('--no-bump');
    if (opts.notes) buildArgs.push('--notes', opts.notes);
    const env = { ...process.env };
    if (opts.repoOverride) env.OB_NANO_GITHUB_RELEASE = opts.repoOverride;
    runExec(process.execPath, buildArgs, { cwd: repoRoot, stdio: 'inherit', env });
    runExec(process.execPath, [path.join(repoRoot, 'distribution/build-deepseek-plugin.mjs')], { cwd: repoRoot, stdio: 'inherit' });
  }
  const plan = prepareReleasePlan(repoRoot, opts);
  runExec(ghBin, ['auth', 'status'], { cwd: repoRoot, stdio: 'pipe', encoding: 'utf8' });

  let exists = false;
  try {
    runExec(ghBin, ['release', 'view', plan.tag, '-R', plan.repo, '--json', 'tagName'], { cwd: repoRoot, stdio: 'pipe', encoding: 'utf8' });
    exists = true;
  } catch {}
  if (exists) throw Error(`GitHub Release ${plan.tag} 已存在，请先升级版本号`);

  const args = [
    'release', 'create', plan.tag, plan.archivePath, plan.deepseekPath, plan.checksumPath,
    '-R', plan.repo, '--title', plan.tag, '--notes', plan.notes,
    ...(plan.prerelease ? ['--prerelease'] : [])
  ];
  if (opts.dryRun) return { published: false, dryRun: true, plan, args };

  const sums = [plan.archivePath, plan.deepseekPath].map(file =>
    `${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}  ${path.basename(file)}`
  );
  fs.writeFileSync(plan.checksumPath, sums.join('\n') + '\n');
  const out = runExec(ghBin, args, { cwd: repoRoot, encoding: 'utf8' });
  return { published: true, dryRun: false, plan, url: String(out || '').trim() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const res = publishGithubRelease({ argv: process.argv.slice(2) });
    console.log(res.dryRun ? `[dry-run] ${res.plan.tag} -> ${res.plan.repo}` : `Published: ${res.url}`);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
