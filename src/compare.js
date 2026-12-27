import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, closeSync, fchmodSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { randomBytes } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { terminateProcessTree } from './process-tree.js';

const DEFAULT_AGENT_TIMEOUT = 15 * 60 * 1000;
const DEFAULT_STEP_TIMEOUT = 5 * 60 * 1000;
const MAX_TIMEOUT = 2_147_483_647;
const MAX_DIFF_CHARS = 250_000;
const MAX_LOG_BYTES = 16 * 1024;

function git(args, cwd) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trimEnd();
  } catch (error) {
    const detail = error.stderr?.toString().trim();
    throw new Error(detail || error.message || 'git command failed');
  }
}

const CONFIG_KEYS = new Set(['$schema', 'schemaVersion', 'repo', 'base', 'task', 'taskFile', 'setup', 'strictSetup', 'checks', 'out', 'agentTimeout', 'stepTimeout', 'includeLogs']);

export function loadCompareConfig(path) {
  const configPath = resolve(path);
  let config;
  try { config = JSON.parse(readFileSync(configPath, 'utf8')); }
  catch (error) { throw new Error(`cannot read compare config ${path}: ${error.message}`); }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('compare config must be a JSON object');
  const unknown = Object.keys(config).filter(key => !CONFIG_KEYS.has(key));
  if (unknown.length) throw new Error(`unknown compare config field${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}`);
  if (config.schemaVersion !== 1) throw new Error('compare config needs "schemaVersion": 1');
  if (config.$schema != null && typeof config.$schema !== 'string') throw new Error('compare config field "$schema" must be a string');
  if ((config.task == null) === (config.taskFile == null)) throw new Error('compare config needs exactly one of "task" or "taskFile"');
  for (const key of ['repo', 'base', 'task', 'taskFile', 'out']) {
    if (config[key] != null && typeof config[key] !== 'string') throw new Error(`compare config field "${key}" must be a string`);
  }
  for (const key of ['repo', 'base', 'taskFile', 'out']) {
    if (config[key] != null && !config[key].trim()) throw new Error(`compare config field "${key}" cannot be empty`);
  }
  for (const key of ['setup', 'checks']) {
    if (config[key] != null && (!Array.isArray(config[key]) || config[key].some(command => typeof command !== 'string' || !command.trim()))) {
      throw new Error(`compare config field "${key}" must be an array of non-empty command strings`);
    }
  }
  for (const key of ['agentTimeout', 'stepTimeout']) {
    if (config[key] != null) {
      if (typeof config[key] !== 'number') throw new Error(`compare config field "${key}" must be a number of milliseconds`);
      requiredTimeout(config[key], `config ${key}`, 1);
    }
  }
  if (config.includeLogs != null && typeof config.includeLogs !== 'boolean') throw new Error('compare config field "includeLogs" must be a boolean');
  if (config.strictSetup !== undefined && typeof config.strictSetup !== 'boolean') throw new Error('compare config field strictSetup must be a boolean');
  const configDir = dirname(configPath);
  return {
    ...config,
    ...(config.repo ? { repo: resolve(configDir, config.repo) } : {}),
    ...(config.taskFile ? { taskFile: resolve(configDir, config.taskFile) } : {}),
    ...(config.out ? { out: resolve(configDir, config.out) } : {}),
  };
}

function requiredTimeout(value, name, fallback) {
  if (value == null) return fallback;
  const timeout = Number(value);
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT) {
    throw new Error(`${name} must be a positive number of milliseconds no greater than ${MAX_TIMEOUT}`);
  }
  return timeout;
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function parseAgent(spec, index) {
  if (typeof spec !== 'string' || !spec.trim()) throw new Error(`agent ${index + 1} is empty`);
  const split = spec.indexOf('=');
  // Only a compact, shell-free prefix is an explicit display name. Commands
  // without a name commonly contain `=` themselves (`node -e "..."`, an env
  // assignment, or a comparison expression); splitting those at their first
  // equals sign silently drops the executable and makes the command fail.
  const candidate = split > 0 ? spec.slice(0, split).trim() : '';
  const hasName = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(candidate);
  const name = hasName ? candidate : '';
  const command = (hasName ? spec.slice(split + 1) : spec).trim();
  if (!command) throw new Error(`agent ${index + 1} needs a command`);
  const executable = command.match(/^([^\s]+)/)?.[1] || 'agent';
  return { name: name || basename(executable.replace(/^['"]/, '')) || `agent-${index + 1}`, command };
}

function expandCommand(template, { task, taskFile, repo }) {
  return template
    .replaceAll('{task}', shellQuote(task))
    .replaceAll('{task_file}', shellQuote(taskFile))
    .replaceAll('{repo}', shellQuote(repo));
}

function emptyCapture() {
  return { chunks: [], storedBytes: 0, totalBytes: 0, truncated: false };
}

function captureChunk(capture, chunk) {
  capture.totalBytes += chunk.length;
  const remaining = MAX_LOG_BYTES - capture.storedBytes;
  if (remaining > 0) {
    const kept = chunk.subarray(0, remaining);
    capture.chunks.push(kept);
    capture.storedBytes += kept.length;
  }
  if (capture.totalBytes > MAX_LOG_BYTES) capture.truncated = true;
}

function capturedLogs(captures) {
  return Object.fromEntries(Object.entries(captures).map(([stream, capture]) => [stream, {
    text: Buffer.concat(capture.chunks).toString('utf8'),
    truncated: capture.truncated,
  }]));
}

function runShell(command, cwd, env, timeoutMs, { includeLogs = false } = {}) {
  const start = performance.now();
  const captures = includeLogs ? { stdout: emptyCapture(), stderr: emptyCapture() } : null;
  let child;
  try {
    child = spawn('sh', ['-c', command], {
      cwd,
      env,
      stdio: includeLogs ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
      detached: process.platform !== 'win32',
    });
  } catch (error) {
    return Promise.resolve({ exitCode: null, signal: null, timedOut: false, error: error.message, durationMs: Math.round(performance.now() - start), ...(captures ? { logs: capturedLogs(captures) } : {}) });
  }

  return new Promise(resolveResult => {
    let settled = false;
    let timedOut = false;
    let interrupted = false;
    let timeoutTimer;
    let forceTimer;
    let exitCleanup;
    const onInterrupt = () => { interrupted = true; terminateProcessTree(child, 'SIGINT'); };
    const onTerminate = () => { interrupted = true; terminateProcessTree(child, 'SIGTERM'); };
    const finish = (exitCode, signal, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(forceTimer);
      process.removeListener('SIGINT', onInterrupt);
      process.removeListener('SIGTERM', onTerminate);
      resolveResult({ exitCode, signal, timedOut, interrupted, ...(error ? { error } : {}), durationMs: Math.round(performance.now() - start), ...(captures ? { logs: capturedLogs(captures) } : {}) });
    };

    if (captures) {
      child.stdout.on('data', chunk => { process.stdout.write(chunk); captureChunk(captures.stdout, chunk); });
      child.stderr.on('data', chunk => { process.stderr.write(chunk); captureChunk(captures.stderr, chunk); });
    }
    // `close` waits for inherited stdout/stderr handles too. A command that
    // starts a background child without redirecting those handles would
    // otherwise look alive until the child exits (or the timeout fires), so
    // clean the process group as soon as the shell itself exits.
    child.once('exit', () => { exitCleanup = terminateProcessTree(child, 'SIGKILL'); });
    process.on('SIGINT', onInterrupt);
    process.on('SIGTERM', onTerminate);
    child.once('error', error => finish(null, null, error.message));
    child.once('close', async (code, signal) => {
      clearTimeout(timeoutTimer);
      await exitCleanup;
      await terminateProcessTree(child, 'SIGKILL');
      finish(code, signal, null);
    });
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminateProcessTree(child, 'SIGTERM');
      forceTimer = setTimeout(() => terminateProcessTree(child, 'SIGKILL'), 3000);
      forceTimer.unref?.();
    }, timeoutMs);
  });
}

function commandEnv({ name, repo, taskFile, baseCommit }) {
  return {
    ...process.env,
    DUEL_AGENT_NAME: name,
    DUEL_REPO: repo,
    DUEL_TASK_FILE: taskFile,
    DUEL_BASE_COMMIT: baseCommit,
  };
}

function isSuccessful(result) {
  return result.exitCode === 0 && !result.timedOut && !result.error;
}

function stepStatus(step) {
  if (isSuccessful(step)) return 'passed';
  if (step.timedOut) return 'timed out';
  if (step.signal) return `signal ${step.signal}`;
  if (step.error) return `could not start: ${step.error}`;
  return `exit ${step.exitCode ?? 'error'}`;
}

// Don't remove a worktree while its command is still running, even when the
// other side rejects. Keep results in agent order, not completion order.
async function waitForPhase(tasks) {
  const outcomes = await Promise.allSettled(tasks);
  const failure = outcomes.find(outcome => outcome.status === 'rejected');
  if (failure) throw failure.reason;
  return outcomes.map(outcome => outcome.value);
}

async function runSteps(commands, contexts, { timeoutMs, includeLogs, strictSetup = false }) {
  async function runStep(command, context) {
    const result = await runShell(command, context.repo, context.env, timeoutMs, { includeLogs });
    if (result.interrupted) throw new Error('comparison interrupted');
    return { command, ...result };
  }

  // Checks and ordinary setup run independently per side, recording every step.
  if (!strictSetup) {
    return waitForPhase(contexts.map(async context => {
      const results = [];
      for (const command of commands) results.push(await runStep(command, context));
      return results;
    }));
  }

  // Strict setup gates each pair of steps, not just the start of the agents.
  const results = contexts.map(() => []);
  for (const [index, command] of commands.entries()) {
    const steps = await waitForPhase(contexts.map(context => runStep(command, context)));
    const failures = [];
    for (const [side, step] of steps.entries()) {
      if (!isSuccessful(step)) failures.push(`${contexts[side].name}: ${stepStatus(step)}`);
      results[side].push(step);
    }
    if (failures.length) {
      throw new Error(`setup step ${index + 1} failed (${failures.join('; ')}); agents and checks were not run. No new report was written.`);
    }
  }
  return results;
}

function readGitTextLimited(args, cwd, maxChars) {
  return new Promise((resolveResult, rejectResult) => {
    let child;
    try {
      child = spawn('git', args, {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      rejectResult(error);
      return;
    }

    const decoder = new StringDecoder('utf8');
    const chunks = [];
    const errors = [];
    let storedChars = 0;
    let totalChars = 0;
    let errorBytes = 0;
    let settled = false;
    const keep = text => {
      totalChars += text.length;
      const remaining = maxChars - storedChars;
      if (remaining > 0) {
        const kept = text.slice(0, remaining);
        chunks.push(kept);
        storedChars += kept.length;
      }
    };
    child.stdout.on('data', chunk => keep(decoder.write(chunk)));
    child.stderr.on('data', chunk => {
      const remaining = 8192 - errorBytes;
      if (remaining <= 0) return;
      const kept = chunk.subarray(0, remaining);
      errors.push(kept);
      errorBytes += kept.length;
    });
    child.once('error', error => {
      if (settled) return;
      settled = true;
      rejectResult(error);
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      keep(decoder.end());
      if (code !== 0) {
        const detail = Buffer.concat(errors).toString('utf8').trim();
        rejectResult(new Error(detail || `git diff failed${signal ? ` (${signal})` : ''}`));
        return;
      }
      resolveResult({ text: chunks.join(''), truncated: totalChars > storedChars });
    });
  });
}

async function readDiff(repo, baseCommit) {
  // Windows runners occasionally reject `git add -N` with a transient index
  // lock (antivirus, search indexer); one short retry keeps reports reliable.
  try {
    git(['add', '-N', '--', '.'], repo);
  } catch (first) {
    await new Promise(resolve => setTimeout(resolve, 300));
    try {
      git(['add', '-N', '--', '.'], repo);
    } catch {
      throw first;
    }
  }
  const changedFiles = git(['diff', '--no-ext-diff', '--no-color', '--name-only', baseCommit, '--'], repo)
    .split('\n').filter(Boolean);
  const { text: fullDiff, truncated } = await readGitTextLimited(
    ['diff', '--no-ext-diff', '--no-color', baseCommit, '--'],
    repo,
    MAX_DIFF_CHARS,
  );
  const diff = truncated
    ? `${fullDiff}\n\n… diff truncated at ${MAX_DIFF_CHARS} characters …`
    : fullDiff;
  return { changedFiles, diff, diffTruncated: truncated };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function duration(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

function reportPaths(out) {
  let htmlPath = resolve(out);
  const extension = extname(htmlPath).toLowerCase();
  if (extension && extension !== '.html') throw new Error('--out must be an .html path; the JSON sidecar is created automatically');
  if (!extension) htmlPath += '.html';
  return { htmlPath, jsonPath: htmlPath.slice(0, -5) + '.json' };
}

function writePrivateFile(path, content) {
  const temporaryPath = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`);
  let descriptor;
  try {
    descriptor = openSync(temporaryPath, 'wx', 0o600);
    writeFileSync(descriptor, content);
    if (process.platform !== 'win32') fchmodSync(descriptor, 0o600);
    closeSync(descriptor);
    descriptor = undefined;
    // Rename replaces a destination symlink itself instead of following it.
    // Windows does not consistently replace an existing file with rename;
    // unlinking the directory entry is the safe fallback there. A symlink is
    // also unlinked as a directory entry, so its target remains untouched.
    try {
      renameSync(temporaryPath, path);
    } catch (error) {
      if (process.platform !== 'win32' || !['EEXIST', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
      try { unlinkSync(path); }
      catch (removeError) {
        if (removeError.code !== 'ENOENT') throw error;
      }
      renameSync(temporaryPath, path);
    }
  } catch (error) {
    if (descriptor !== undefined) {
      try { closeSync(descriptor); } catch {}
    }
    try { unlinkSync(temporaryPath); }
    catch (cleanupError) { if (cleanupError.code !== 'ENOENT') error.cleanupError = cleanupError; }
    throw error;
  }
}

function renderHtml(report) {
  const agents = report.agents.map(agent => {
    const status = agent.passed ? 'PASS' : 'NEEDS WORK';
    const badge = agent.passed ? 'pass' : 'fail';
    const logBlock = (label, logs) => {
      if (!logs) return '';
      const streams = ['stdout', 'stderr'].map(stream => {
        const item = logs[stream];
        if (!item?.text && !item?.truncated) return '';
        return `<h3>${stream}${item.truncated ? ' (truncated)' : ''}</h3><pre>${escapeHtml(item.text || '(no output captured)')}</pre>`;
      }).join('');
      return `<details><summary>${escapeHtml(label)}</summary>${streams || '<p class="muted">No output captured.</p>'}</details>`;
    };
    const steps = [
      ...agent.setup.map((step, index) => ({ label: `setup ${index + 1}: ${step.command}`, ...step })),
      ...agent.checks.map((step, index) => ({ label: `check ${index + 1}: ${step.command}`, ...step })),
    ].map(step => {
      const status = escapeHtml(stepStatus(step));
      return `<li><code>${escapeHtml(step.label)}</code><span class="${isSuccessful(step) ? 'pass' : 'fail'}">${status}</span> <small>${duration(step.durationMs)}</small>${logBlock('Command output', step.logs)}</li>`;
    }).join('');
    const files = agent.changedFiles.length
      ? `<details><summary>${agent.changedFiles.length} changed file${agent.changedFiles.length === 1 ? '' : 's'}</summary><pre>${escapeHtml(agent.changedFiles.join('\n'))}</pre></details>`
      : '<p class="muted">No tracked or untracked changes detected.</p>';
    const diff = agent.diff
      ? `<details><summary>Patch${agent.diffTruncated ? ' (truncated)' : ''}</summary><pre>${escapeHtml(agent.diff)}</pre></details>`
      : '';
    const agentLog = logBlock('Agent output', agent.agentLogs);
    return `<article class="agent">
      <header><h2>${escapeHtml(agent.name)}</h2><span class="badge ${badge}">${status}</span></header>
      <p>${escapeHtml(agent.summary)} · agent runtime ${duration(agent.agentDurationMs)} · total ${duration(agent.durationMs)} · exit ${agent.exitCode ?? 'error'}</p>
      <ul class="steps">${steps}</ul>${agentLog}${files}${diff}
    </article>`;
  }).join('');
  const warnings = report.warnings.length
    ? `<section class="warnings"><h2>Notes</h2><ul>${report.warnings.map(warning => `<li>${escapeHtml(warning)}</li>`).join('')}</ul></section>`
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>duel compare · ${escapeHtml(report.repo)}</title>
<style>
:root{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif}body{margin:0;background:#10151d;color:#e7edf5}main{max-width:1200px;margin:0 auto;padding:36px 20px}h1{font-size:2rem;margin-bottom:4px}h2{margin:0}.muted,small{color:#9aa9ba}.meta,.agent,.warnings{border:1px solid #34404e;border-radius:12px;padding:18px;margin:18px 0;background:#171f29}.agent-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}.agent{min-width:0}.meta p{margin:5px 0}header{display:flex;align-items:center;justify-content:space-between;gap:12px}.badge{border-radius:20px;padding:3px 10px;font-weight:700}.pass{color:#71e0a1}.fail{color:#ff9b9b}.badge.pass{background:#183b2a}.badge.fail{background:#482427}.steps{padding-left:20px}.steps li{margin:8px 0}.steps li span{margin-left:10px}code,pre{font-family:ui-monospace,SFMono-Regular,monospace}code{overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:520px;overflow:auto;background:#0d1218;padding:14px;border-radius:8px}details{margin-top:12px}summary{cursor:pointer;color:#a8c9ff}footer{margin-top:28px;color:#9aa9ba;font-size:.9rem}@media(max-width:760px){.agent-grid{grid-template-columns:1fr}}
</style></head><body><main>
<h1>⚔ duel compare</h1><p>Same task · same commit · independent worktrees</p>
<section class="meta"><p><strong>Repository:</strong> ${escapeHtml(report.repo)}</p><p><strong>Base:</strong> <code>${escapeHtml(report.base.commit)}</code> (${escapeHtml(report.base.requested)})</p><p><strong>Created:</strong> ${escapeHtml(report.createdAt)}</p><p><strong>Outcome:</strong> ${escapeHtml(report.conclusion)}</p></section>
<section class="meta"><h2>Task</h2><pre>${escapeHtml(report.task)}</pre><h2>Checks</h2><ul>${report.checkCommands.map(command => `<li><code>${escapeHtml(command)}</code></li>`).join('')}</ul></section>
${warnings}<section class="agent-grid">${agents}</section>
<footer>This local report includes the task, setup/check commands, and code patches. Review it for private details before sharing. Agent, setup, and check commands run as your user; Git worktrees are not a security sandbox.</footer>
</main></body></html>\n`;
}

function conclude(agents) {
  const passed = agents.filter(agent => agent.passed);
  if (passed.length === 2) return { winner: null, text: 'Both agents passed every configured check. Review their patches side by side.' };
  if (passed.length === 1) return { winner: passed[0].name, text: `${passed[0].name} passed every configured check; the other agent did not.` };
  return { winner: null, text: 'Neither agent passed every configured check.' };
}

export async function compareAgents({
  repo = process.cwd(),
  base = 'HEAD',
  task,
  taskFile,
  agents: agentSpecs = [],
  setup: setupCommands = [],
  strictSetup = false,
  checks: checkCommands = [],
  out = 'duel-compare.html',
  agentTimeout,
  stepTimeout,
  includeLogs = false,
  dryRun = false,
} = {}) {
  if (typeof repo !== 'string' || !repo.trim()) throw new Error('repo must be a non-empty path');
  if (typeof base !== 'string' || !base.trim()) throw new Error('base must be a non-empty Git ref');
  if (typeof out !== 'string' || !out.trim()) throw new Error('out must be a non-empty HTML report path');
  const { htmlPath, jsonPath } = reportPaths(out);
  if ((task == null) === (taskFile == null)) throw new Error('provide exactly one of --task or --task-file');
  if (task != null && typeof task !== 'string') throw new Error('task must be text');
  if (taskFile != null && (typeof taskFile !== 'string' || !taskFile.trim())) throw new Error('task-file must be a non-empty path');
  if (!Array.isArray(agentSpecs) || agentSpecs.length !== 2) throw new Error('duel compare needs exactly two --agent commands');
  if (!Array.isArray(setupCommands) || !Array.isArray(checkCommands)) throw new Error('setup and checks must be arrays of command strings');
  const repoPath = resolve(repo);
  let taskText;
  try { taskText = taskFile == null ? task : readFileSync(resolve(taskFile), 'utf8'); }
  catch (error) { throw new Error(`cannot read task file ${taskFile}: ${error.message}`); }
  if (!taskText.trim()) throw new Error('task is empty');
  if (!checkCommands.length) throw new Error('add at least one --check so the comparison has an objective result');
  if (typeof strictSetup !== 'boolean') throw new Error('strictSetup must be a boolean');
  if (typeof includeLogs !== 'boolean') throw new Error('includeLogs must be a boolean');
  if (typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean');
  if ([...setupCommands, ...checkCommands].some(command => typeof command !== 'string' || !command.trim())) {
    throw new Error('setup and check commands cannot be empty');
  }
  const agentTimeoutMs = requiredTimeout(agentTimeout, '--agent-timeout', DEFAULT_AGENT_TIMEOUT);
  const stepTimeoutMs = requiredTimeout(stepTimeout, '--step-timeout', DEFAULT_STEP_TIMEOUT);
  const agents = agentSpecs.map(parseAgent);
  if (agents[0].name === agents[1].name) agents[1].name = `${agents[1].name}#2`;

  const baseCommit = git(['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`], repoPath);
  const dirty = git(['status', '--porcelain'], repoPath).length > 0;
  const warnings = dirty ? [`The source repository has uncommitted changes. Worktrees start at ${baseCommit}; those changes are excluded.`] : [];
  if (includeLogs) warnings.push('Process output was included by request. Review captured logs for secrets before sharing this report.');
  if (dryRun) {
    return {
      plan: {
        repoPath,
        base,
        baseCommit,
        task: taskText,
        agents,
        setupCommands,
        strictSetup,
        checkCommands,
        includeLogs,
        warnings,
      },
      htmlPath,
      jsonPath,
    };
  }
  mkdirSync(dirname(htmlPath), { recursive: true });
  const tempRoot = mkdtempSync(join(tmpdir(), 'duel-compare-'));
  const taskPath = join(tempRoot, 'task.md');
  const worktrees = [];
  let runResults = [];
  const cleanupWarnings = [];

  try {
    if (process.platform !== 'win32') chmodSync(tempRoot, 0o700);
    writeFileSync(taskPath, taskText, { mode: 0o600 });
    for (let index = 0; index < agents.length; index++) {
      const worktree = join(tempRoot, `agent-${index + 1}`);
      git(['worktree', 'add', '--detach', worktree, baseCommit], repoPath);
      worktrees.push(worktree);
    }

    const contexts = agents.map((agent, index) => {
      const worktree = worktrees[index];
      const env = commandEnv({ name: agent.name, repo: worktree, taskFile: taskPath, baseCommit });
      return { name: agent.name, repo: worktree, env };
    });
    const stepOptions = { timeoutMs: stepTimeoutMs, includeLogs };
    const setupResults = await runSteps(setupCommands, contexts, { ...stepOptions, strictSetup });

    // Keep phases in lockstep: one agent must not begin while the other is
    // still installing dependencies, and checks start after both agents stop.
    const agentResults = await waitForPhase(agents.map(async (agent, index) => {
      const context = contexts[index];
      const command = expandCommand(agent.command, { task: taskText, taskFile: taskPath, repo: context.repo });
      const result = await runShell(command, context.repo, context.env, agentTimeoutMs, { includeLogs });
      if (result.interrupted) throw new Error('comparison interrupted');
      return result;
    }));
    const checkResults = await runSteps(checkCommands, contexts, stepOptions);

    runResults = await Promise.all(agents.map(async (agent, index) => {
      const setup = setupResults[index];
      const agentResult = agentResults[index];
      const checks = checkResults[index];
      // Report the exact tree that the configured checks observed. Checks such
      // as formatters or code generators may themselves update files.
      const changes = await readDiff(contexts[index].repo, baseCommit);
      const passed = isSuccessful(agentResult)
        && setup.every(isSuccessful)
        && checks.every(isSuccessful);
      let summary = passed ? 'Passed every setup, agent, and check step.' : 'Did not pass every setup, agent, and check step.';
      if (agentResult.timedOut) summary = 'Agent command timed out.';
      else if (agentResult.error) summary = `Agent command could not start: ${agentResult.error}`;
      else if (agentResult.signal) summary = `Agent command was terminated by ${agentResult.signal}.`;
      else if (agentResult.exitCode !== 0) summary = `Agent command exited with ${agentResult.exitCode ?? 'an error'}.`;
      else if (setup.some(result => !isSuccessful(result))) summary = 'At least one setup command failed.';
      else if (checks.some(result => !isSuccessful(result))) summary = 'At least one check failed.';
      return {
        name: agent.name,
        passed,
        summary,
        exitCode: agentResult.exitCode,
        signal: agentResult.signal,
        timedOut: agentResult.timedOut,
        durationMs: setup.reduce((sum, step) => sum + step.durationMs, 0)
          + agentResult.durationMs
          + checks.reduce((sum, step) => sum + step.durationMs, 0),
        agentDurationMs: agentResult.durationMs,
        ...(agentResult.logs ? { agentLogs: agentResult.logs } : {}),
        setup,
        checks,
        ...changes,
      };
    }));
  } finally {
    for (const worktree of [...worktrees].reverse()) {
      try { git(['worktree', 'remove', '--force', worktree], repoPath); }
      catch (error) { cleanupWarnings.push(`Could not remove temporary worktree ${basename(worktree)}: ${error.message}`); }
    }
    try { rmSync(tempRoot, { recursive: true, force: true }); }
    catch (error) { cleanupWarnings.push(`Could not remove the temporary comparison directory: ${error.message}`); }
  }

  warnings.push(...cleanupWarnings);
  const conclusion = conclude(runResults);
  const report = {
    schema: 'duel.compare/1',
    createdAt: new Date().toISOString(),
    repo: basename(repoPath),
    base: { requested: base, commit: baseCommit },
    task: taskText,
    setupCommands,
    checkCommands,
    includeLogs,
    warnings,
    winner: conclusion.winner,
    conclusion: conclusion.text,
    agents: runResults,
  };
  writePrivateFile(htmlPath, renderHtml(report));
  writePrivateFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  return { report, htmlPath, jsonPath };
}
