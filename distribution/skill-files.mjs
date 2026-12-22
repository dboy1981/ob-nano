// Public Open Agent Skills inventory shared across MCP Resources and both plugin packages.
import fs from 'node:fs';
import path from 'node:path';

export function publicSkills(repoRoot) {
  const catalogPath = path.join(repoRoot, 'skills', 'catalog.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const files = ['skills/catalog.json', ...catalog.map(entry => `skills/${entry.dir}/SKILL.md`)];
  for (const rel of files) {
    const full = path.join(repoRoot, rel);
    if (!fs.existsSync(full)) throw Error(`Missing public skill file: ${rel}`);
  }
  return { catalog, files };
}
