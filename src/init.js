import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep, join } from 'node:path';

function gitRoot(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trimEnd();
  } catch (error) {
    const detail = error.stderr?.toString().trim();
    throw new Error(`duel init must run inside a Git working tree${detail ? `: ${detail}` : ''}`);
  }
}

function removeCreatedFiles(files) {
  for (const file of files.reverse()) {
    try {
      if (readFileSync(file.path, 'utf8') === file.content) unlinkSync(file.path);
    } catch {}
  }
}

export function initializeCompareTask(cwd = process.cwd()) {
  const repoRoot = resolve(gitRoot(cwd));
  const taskDirectory = join(repoRoot, '.duel', 'tasks');
  const files = [
    {
      path: join(taskDirectory, 'fix.md'),
      content: readFileSync(new URL('../examples/compare/fix.md', import.meta.url), 'utf8'),
    },
    {
      path: join(taskDirectory, 'compare.json'),
      content: readFileSync(new URL('../examples/compare/compare.json', import.meta.url), 'utf8'),
    },
  ];
  const existing = files.filter(file => existsSync(file.path));
  if (existing.length) {
    throw new Error(`duel init will not overwrite existing file${existing.length === 1 ? '' : 's'}: ${existing.map(file => relative(repoRoot, file.path).split(sep).join('/')).join(', ')}`);
  }

  mkdirSync(taskDirectory, { recursive: true });
  const created = [];
  try {
    for (const file of files) {
      writeFileSync(file.path, file.content, { flag: 'wx', mode: 0o644 });
      created.push(file);
    }
  } catch (error) {
    removeCreatedFiles(created);
    throw new Error(`duel init could not create starter files: ${error.message}`);
  }

  return {
    repoRoot,
    files: files.map(file => relative(repoRoot, file.path).split(sep).join('/')),
  };
}
